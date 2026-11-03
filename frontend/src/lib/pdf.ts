/**
 * Import aus einem PDF im Browser (docs/ap/AP-15-import-pdf.md, docs/SPEC.md „Import aus
 * einem PDF“).
 *
 * PDF.js wird erst in `openPdf` geladen, nie beim Start der Anwendung. Der Rest der
 * Anwendung kennt nur die kleine Schnittstelle `PdfDocument`.
 */

import type { Matrix } from "./crop";

/** Ein PDF über dieser Größe lehnt die Seite ab (200 MiB, 1 MiB = 1024² Byte). */
export const MAX_PDF_BYTES = 200 * 1024 * 1024;
/** Breite, auf die jede Seite gerendert wird. */
export const RENDER_WIDTH = 1920;
const JPEG_QUALITY = 0.9;
/** Ein Absatz beginnt, wo der Zeilenabstand das 1,5-Fache des mittleren Abstands übersteigt. */
const PARAGRAPH_FACTOR = 1.5;

export type PdfFailure = "password" | "too-large" | "unreadable";

export class PdfError extends Error {
  readonly reason: PdfFailure;

  constructor(reason: PdfFailure) {
    super(reason);
    this.name = "PdfError";
    this.reason = reason;
  }
}

/** Rechteck in PDF-Einheiten: `[x0, y0, x1, y1]` mit `x0 < x1` und `y0 < y1`, `y` wächst nach oben. */
export type PdfRect = [number, number, number, number];

/** Die Illustration einer Seite („Nur die Bilder zeigen“): ihr Rechteck und die Breite des eingebetteten Bilds. */
export interface Illustration {
  /** Auf die Seite begrenzt. */
  rect: PdfRect;
  /** Breite des eingebetteten Bilds in Pixeln. */
  pixelWidth: number;
}

/** Das, was die Importseite von einem geöffneten PDF braucht. Seiten zählen ab 1. */
export interface PdfDocument {
  readonly pageCount: number;
  /**
   * Die Seite als JPEG. Ohne `clip` ganz, 1920 Pixel breit. Mit `clip` nur dessen Rechteck, so
   * breit wie das eingebettete Bild, höchstens 1920 Pixel.
   */
  render(pageNumber: number, clip?: Illustration): Promise<Blob>;
  /** Die Illustration der Seite; `null`, wenn sie keine hat. */
  illustration(pageNumber: number): Promise<Illustration | null>;
  /** Der aufbereitete Text der Seite; `""`, wenn sie keinen hat. */
  text(pageNumber: number): Promise<string>;
  /** Ein Titelvorschlag aus Seite 1, den Metadaten oder dem Dateinamen; wirft nie. */
  suggestTitle(): Promise<string | null>;
  destroy(): Promise<void>;
}

// ---------- Textaufbereitung ----------
//
// Dieselben Regeln wie in der Texterkennung (docs/SPEC.md, Regeln 2 bis 5). Die SPEC ist die
// gemeinsame Quelle; der Server setzt sie in Python um, der Code wird nicht geteilt.

/** Ein Textstück, soweit die Aufbereitung es braucht (Teil von PDF.js' `TextItem`). */
export interface TextPiece {
  str: string;
  /** PDF.js: `[a, b, c, d, x, y]`; `y` wächst nach oben. */
  transform: number[];
  hasEOL: boolean;
}

interface Line {
  text: string;
  y: number;
}

/** Zeilen aus den Textstücken: Eine Zeile endet bei `hasEOL`. Leere Zeilen entfallen. */
export function toLines(pieces: TextPiece[]): Line[] {
  const lines: Line[] = [];
  let text = "";
  let y: number | null = null;
  for (const piece of pieces) {
    y ??= piece.transform[5];
    text += piece.str;
    if (piece.hasEOL) {
      lines.push({ text, y });
      text = "";
      y = null;
    }
  }
  if (y !== null) {
    lines.push({ text, y });
  }
  return lines
    .map((line) => ({ text: line.text.trim(), y: line.y }))
    .filter((line) => line.text !== "");
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Teilt die Zeilen in Absätze: Wo der senkrechte Abstand zweier Zeilen größer ist als das
 * 1,5-Fache des mittleren Zeilenabstands der Seite (Median), beginnt ein neuer Absatz.
 */
export function toParagraphs(lines: Line[]): string[][] {
  if (lines.length === 0) {
    return [];
  }
  const gaps = lines.slice(1).map((line, index) => Math.abs(lines[index].y - line.y));
  // Zeilen auf gleicher Höhe (Spalten, Tabellen) sagen nichts über den Zeilenabstand.
  const spacing = median(gaps.filter((gap) => gap > 0));
  const paragraphs: string[][] = [[lines[0].text]];
  lines.slice(1).forEach((line, index) => {
    if (gaps[index] > PARAGRAPH_FACTOR * spacing) {
      paragraphs.push([line.text]);
    } else {
      paragraphs[paragraphs.length - 1].push(line.text);
    }
  });
  return paragraphs;
}

/** Regel 2 für zwei Stücke: mit Leerzeichen verbinden, bei Trennstrich ohne. */
export function joinPair(first: string, second: string): string {
  if (!first.endsWith("-")) {
    return `${first} ${second}`;
  }
  return /^\p{Ll}/u.test(second) ? first.slice(0, -1) + second : first + second;
}

/** Regel 2: Zeilen eines Absatzes zu einem Text. */
export function joinLines(lines: string[]): string {
  return lines.reduce(joinPair);
}

/** Regel 3: Absätze, die nur aus Ziffern bestehen (Seitenzahlen), entfallen. */
export function dropPageNumbers(paragraphs: string[]): string[] {
  return paragraphs.filter((paragraph) => !/^\d+$/.test(paragraph));
}

const SENTENCE_END = new Set([".", "!", "?", "…", ":", "“", "”", '"', "«", "»"]);

/**
 * Regel 4: Endet ein Absatz nicht auf ein Satzende und beginnt der nächste mit einem
 * Kleinbuchstaben, werden beide nach Regel 2 verbunden.
 */
export function mergeSplitParagraphs(paragraphs: string[]): string[] {
  const merged: string[] = [];
  for (const paragraph of paragraphs) {
    const previous = merged.at(-1);
    if (
      previous !== undefined &&
      !SENTENCE_END.has(previous.at(-1) ?? "") &&
      /^\p{Ll}/u.test(paragraph)
    ) {
      merged[merged.length - 1] = joinPair(previous, paragraph);
    } else {
      merged.push(paragraph);
    }
  }
  return merged;
}

/** Regel 5: Genau ein Zeilenumbruch trennt die Absätze; ohne Text ist das Ergebnis `""`. */
export function formatParagraphs(paragraphs: string[]): string {
  return paragraphs.join("\n");
}

/** Vom Textstück zum Vorlesetext: Zeilen, Absätze, dann die Regeln 2 bis 5. */
export function extractText(pieces: TextPiece[]): string {
  const paragraphs = toParagraphs(toLines(pieces)).map(joinLines);
  return formatParagraphs(mergeSplitParagraphs(dropPageNumbers(paragraphs)));
}

// ---------- Titelvorschlag ----------
//
// Reihenfolge und Regeln stehen in docs/SPEC.md, „Import aus einem PDF“, Punkt „Titelvorschlag“.

const TITLE_MAX = 80;
/** Ein Textstück gehört zum Titel, wenn es mindestens so groß ist wie dieser Anteil der größten Schrift. */
const TITLE_SIZE_SHARE = 0.9;
const NOT_A_TITLE = /^(untitled|unbenannt|ohne titel)$/i;
const DOCUMENT_EXTENSION = /\.(pdf|doc|docx|odt|rtf|txt|pages|indd|ppt|pptx)$/i;

/** Die Regeln für alle drei Quellen: Leerraum zusammenfassen, mindestens zwei Buchstaben, höchstens 80 Zeichen. */
export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const title = raw.replace(/\s+/g, " ").trim();
  const letters = title.match(/\p{L}/gu)?.length ?? 0;
  return letters >= 2 && title.length <= TITLE_MAX ? title : null;
}

/** Quelle 1: Die Textstücke mit der größten Schrift auf Seite 1, in ihrer Reihenfolge verbunden. */
export function titleFromPieces(pieces: TextPiece[]): string | null {
  const sized = pieces
    .filter((piece) => piece.str.trim() !== "")
    .map((piece) => ({ str: piece.str, size: Math.hypot(piece.transform[2], piece.transform[3]) }))
    .filter((piece) => Number.isFinite(piece.size) && piece.size > 0);
  if (sized.length === 0) {
    return null;
  }
  const largest = Math.max(...sized.map((piece) => piece.size));
  return cleanTitle(
    sized
      .filter((piece) => piece.size >= TITLE_SIZE_SHARE * largest)
      .map((piece) => piece.str)
      .join(" "),
  );
}

/** Quelle 2: `info.Title`, sonst `dc:title`; ein unbrauchbarer Titel zählt nicht. */
export function titleFromMetadata(infoTitle: unknown, dcTitle: unknown): string | null {
  for (const candidate of [infoTitle, dcTitle]) {
    const title = cleanTitle(candidate);
    if (
      title !== null &&
      !DOCUMENT_EXTENSION.test(title) &&
      !title.startsWith("Microsoft ") &&
      !NOT_A_TITLE.test(title)
    ) {
      return title;
    }
  }
  return null;
}

/** Quelle 3: Der Dateiname ohne `.pdf`; Unterstriche, ohne Leerzeichen auch Bindestriche, werden Leerzeichen. */
export function titleFromFilename(filename: string): string | null {
  let name = filename.replace(/\.pdf$/i, "").replaceAll("_", " ");
  if (!/\s/.test(name)) {
    name = name.replaceAll("-", " ");
  }
  return cleanTitle(name);
}

// ---------- Illustration ----------
//
// Regeln in docs/SPEC.md, „Import aus einem PDF“, Punkt „Nur die Bilder zeigen“. Die Funktion
// kennt PDF.js nicht: Sie bekommt die Operatorliste und die Nummern der Operatoren (`OPS`).

/** Ab diesem Anteil der Seitenfläche zählt ein Bild; darunter liegen Logos und Verzierungen. */
const ILLUSTRATION_MIN_SHARE = 0.05;

/** Die Nummern der Operatoren, die `findIllustration` unterscheidet (PDF.js: `OPS`). */
export interface ImageOperators {
  save: number;
  restore: number;
  transform: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Erst `inner`, dann `outer`; wie `Util.transform` in PDF.js und `ctx.transform` im Canvas. */
function multiply(outer: Matrix, inner: Matrix): Matrix {
  return [
    outer[0] * inner[0] + outer[2] * inner[1],
    outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3],
    outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
    outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
  ];
}

function isMatrix(value: unknown): value is Matrix {
  return Array.isArray(value) && value.length === 6 && value.every((n) => Number.isFinite(n));
}

/** Breite des Bilds in Pixeln aus den Argumenten des Operators; `null`, wenn sie fehlt. */
function imageWidth(args: unknown, inline: boolean): number | null {
  if (!Array.isArray(args)) {
    return null;
  }
  // paintImageXObject: [objId, width, height]; paintInlineImageXObject: [{ width, height, … }].
  const width: unknown = inline ? (args[0] as { width?: unknown } | null)?.width : args[1];
  return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : null;
}

/**
 * Bestimmt die Illustration einer Seite aus ihrer Operatorliste (`fnArray`, `argsArray`) und
 * dem Rechteck der Seite (`view`).
 *
 * Es zählen `paintImageXObject` und `paintInlineImageXObject`, keine Bildmasken. Ein Bild füllt
 * das Einheitsquadrat unter der aktuellen Transformation, die `save`, `restore`, `transform`
 * und Form-XObjects verfolgen. Sein Rechteck wird auf die Seite begrenzt; es zählt ab 5 % der
 * Seitenfläche, und das größte gewinnt (bei Gleichstand das erste).
 */
export function findIllustration(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  ops: ImageOperators,
  view: ArrayLike<number>,
): Illustration | null {
  const pageLeft = Math.min(view[0], view[2]);
  const pageRight = Math.max(view[0], view[2]);
  const pageBottom = Math.min(view[1], view[3]);
  const pageTop = Math.max(view[1], view[3]);
  const minArea = ILLUSTRATION_MIN_SHARE * (pageRight - pageLeft) * (pageTop - pageBottom);
  if (!(minArea > 0)) {
    return null;
  }

  let ctm = IDENTITY;
  const saved: Matrix[] = [];
  let best: Illustration | null = null;
  let bestArea = 0;
  for (let index = 0; index < fnArray.length; index += 1) {
    const op = fnArray[index];
    const args = argsArray[index];
    if (op === ops.save) {
      saved.push(ctm);
    } else if (op === ops.paintFormXObjectBegin) {
      saved.push(ctm);
      const matrix = Array.isArray(args) ? args[0] : null;
      if (isMatrix(matrix)) {
        ctm = multiply(ctm, matrix);
      }
    } else if (op === ops.restore || op === ops.paintFormXObjectEnd) {
      ctm = saved.pop() ?? ctm;
    } else if (op === ops.transform) {
      if (isMatrix(args)) {
        ctm = multiply(ctm, args);
      }
    } else if (op === ops.paintImageXObject || op === ops.paintInlineImageXObject) {
      const pixelWidth = imageWidth(args, op === ops.paintInlineImageXObject);
      if (pixelWidth === null) {
        continue;
      }
      const [a, b, c, d, e, f] = ctm;
      const xs = [e, a + e, c + e, a + c + e];
      const ys = [f, b + f, d + f, b + d + f];
      const left = Math.max(Math.min(...xs), pageLeft);
      const right = Math.min(Math.max(...xs), pageRight);
      const bottom = Math.max(Math.min(...ys), pageBottom);
      const top = Math.min(Math.max(...ys), pageTop);
      const area = (right - left) * (top - bottom);
      // Ein Bild außerhalb der Seite hat nach dem Begrenzen keine Fläche; NaN fällt ebenfalls heraus.
      if (!(right > left && top > bottom) || area < minArea || area <= bestArea) {
        continue;
      }
      best = { rect: [left, bottom, right, top], pixelWidth };
      bestArea = area;
    }
  }
  return best;
}

// ---------- PDF.js ----------

function isTextPiece(item: unknown): item is TextPiece {
  return typeof item === "object" && item !== null && "str" in item && "transform" in item;
}

/**
 * Bezugsquelle für die Decoder von PDF.js. Scans von Bibliotheken sind oft in JPEG 2000 und
 * JBIG2 gespeichert; ohne Decoder bleiben solche Seiten weiß. PDF.js fragt sie über
 * `BinaryDataFactory` an, geliefert werden nur diese Dateien aus dem eigenen Build. Schriften
 * und CMaps lädt read2me nicht; PDF.js weicht dann auf Systemschriften aus.
 */
export function decoderSource(urls: Readonly<Record<string, string>>) {
  return class DecoderSource {
    async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
      if (kind !== "wasmUrl" || !Object.hasOwn(urls, filename)) {
        throw new Error(`${kind}: ${filename} wird nicht geladen`);
      }
      const response = await fetch(urls[filename]);
      if (!response.ok) {
        throw new Error(`${filename}: ${response.status}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    }
  };
}

/**
 * Öffnet ein PDF. Wirft `PdfError` bei einem Passwort, bei mehr als 200 MiB und bei
 * allem, was PDF.js nicht lesen kann.
 */
export async function openPdf(file: File): Promise<PdfDocument> {
  if (file.size > MAX_PDF_BYTES) {
    throw new PdfError("too-large");
  }
  let task;
  let pdf;
  let ops;
  try {
    // Erst hier, nie beim Start: PDF.js und sein Worker sind eigene Teile des Builds und
    // kommen vom eigenen Server.
    const [pdfjs, worker, openjpeg, jbig2] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      import("pdfjs-dist/wasm/openjpeg.wasm?url"),
      import("pdfjs-dist/wasm/jbig2.wasm?url"),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    ops = pdfjs.OPS;
    // Keine Adressen für Schriften oder CMaps: PDF.js holt nichts von fremden Servern.
    // `isEvalSupported` verlangt die SPEC. Aktuelle Versionen von PDF.js kennen die Option
    // nicht mehr, weil sie kein `eval` mehr benutzen; sie ignorieren sie, ihre Typen nicht.
    const options = {
      data: new Uint8Array(await file.arrayBuffer()),
      isEvalSupported: false,
      BinaryDataFactory: decoderSource({
        "openjpeg.wasm": openjpeg.default,
        "jbig2.wasm": jbig2.default,
      }),
    };
    task = pdfjs.getDocument(options);
    pdf = await task.promise;
  } catch (cause) {
    const password = cause instanceof Error && cause.name === "PasswordException";
    throw new PdfError(password ? "password" : "unreadable");
  }
  if (pdf.numPages < 1) {
    await task.destroy();
    throw new PdfError("unreadable");
  }

  return {
    pageCount: pdf.numPages,

    async render(pageNumber, clip) {
      const page = await pdf.getPage(pageNumber);
      try {
        const natural = page.getViewport({ scale: 1 });
        let viewport = page.getViewport({ scale: RENDER_WIDTH / natural.width });
        let width = RENDER_WIDTH;
        let height = Math.max(1, Math.round(viewport.height));
        if (clip !== undefined) {
          // Der Ausschnitt in Pixeln der Seite bei Maßstab 1; die Drehung der Seite steckt in
          // `natural`. Das Canvas ist nur so groß wie der Ausschnitt, die Seite wird gegen
          // seine linke obere Ecke verschoben.
          const [x0, y0] = natural.convertToViewportPoint(clip.rect[0], clip.rect[1]);
          const [x1, y1] = natural.convertToViewportPoint(clip.rect[2], clip.rect[3]);
          width = Math.min(Math.max(1, Math.round(clip.pixelWidth)), RENDER_WIDTH);
          const scale = width / Math.abs(x1 - x0);
          viewport = page.getViewport({
            scale,
            offsetX: -Math.min(x0, x1) * scale,
            offsetY: -Math.min(y0, y1) * scale,
          });
          height = Math.max(1, Math.round(Math.abs(y1 - y0) * scale));
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (context === null) {
          throw new Error("kein Canvas");
        }
        // JPEG kennt keine Transparenz; ohne Weiß würde sie schwarz.
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
        );
        // Den Speicher gleich freigeben: Ein langes PDF soll das Telefon nicht überfordern.
        canvas.width = 0;
        canvas.height = 0;
        if (blob === null) {
          throw new Error("kein Bild");
        }
        return blob;
      } finally {
        page.cleanup();
      }
    },

    async illustration(pageNumber) {
      const page = await pdf.getPage(pageNumber);
      try {
        const { fnArray, argsArray } = await page.getOperatorList();
        return findIllustration(fnArray, argsArray, ops, page.view);
      } finally {
        page.cleanup();
      }
    },

    async text(pageNumber) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        return extractText(content.items.flatMap((item) => (isTextPiece(item) ? [item] : [])));
      } finally {
        page.cleanup();
      }
    },

    async suggestTitle() {
      const sources: (() => Promise<string | null>)[] = [
        async () => {
          const page = await pdf.getPage(1);
          try {
            const content = await page.getTextContent();
            return titleFromPieces(content.items.flatMap((item) => (isTextPiece(item) ? [item] : [])));
          } finally {
            page.cleanup();
          }
        },
        async () => {
          const { info, metadata } = await pdf.getMetadata();
          return titleFromMetadata(
            (info as { Title?: unknown } | null)?.Title,
            metadata?.get("dc:title"),
          );
        },
        async () => titleFromFilename(file.name),
      ];
      for (const source of sources) {
        try {
          const title = await source();
          if (title !== null) {
            return title;
          }
        } catch {
          // Eine Quelle, die sich nicht lesen lässt, zählt als Quelle ohne Titel.
        }
      }
      return null;
    },

    destroy: () => task.destroy(),
  };
}
