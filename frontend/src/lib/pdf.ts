/**
 * Import aus einem PDF im Browser (docs/ap/AP-15-import-pdf.md, docs/SPEC.md „Import aus
 * einem PDF“).
 *
 * PDF.js wird erst in `openPdf` geladen, nie beim Start der Anwendung. Der Rest der
 * Anwendung kennt nur die kleine Schnittstelle `PdfDocument`.
 */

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

/** Das, was die Importseite von einem geöffneten PDF braucht. Seiten zählen ab 1. */
export interface PdfDocument {
  readonly pageCount: number;
  /** Die Seite als JPEG, 1920 Pixel breit. */
  render(pageNumber: number): Promise<Blob>;
  /** Der aufbereitete Text der Seite; `""`, wenn sie keinen hat. */
  text(pageNumber: number): Promise<string>;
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

    async render(pageNumber) {
      const page = await pdf.getPage(pageNumber);
      try {
        const natural = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: RENDER_WIDTH / natural.width });
        const canvas = document.createElement("canvas");
        canvas.width = RENDER_WIDTH;
        canvas.height = Math.max(1, Math.round(viewport.height));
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

    async text(pageNumber) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        return extractText(content.items.flatMap((item) => (isTextPiece(item) ? [item] : [])));
      } finally {
        page.cleanup();
      }
    },

    destroy: () => task.destroy(),
  };
}
