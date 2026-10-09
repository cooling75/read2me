/**
 * Import über einen Link im Browser (docs/ap/AP-14-import-link.md, docs/SPEC.md „Import über
 * einen Link“).
 *
 * Link erkennen, Manifest nach IIIF Presentation API 2 oder 3 lesen, Bildadressen bilden.
 * Alles bis auf `loadManifest` und `loadImage` sind reine Funktionen ohne DOM. Der Server von
 * read2me kommt hier nirgends vor.
 */

/** Ein übernommenes Bild ist höchstens so groß (15 MiB, 1 MiB = 1024² Byte). */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
/** Ab dieser Breite laut Manifest fragt read2me das Bild verkleinert an. */
export const IMAGE_WIDTH = 1920;
const TITLE_MAX = 200;
const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const IMAGE_API_3_CONTEXT = "http://iiif.io/api/image/3/context.json";
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Die erkannten Bibliotheken mit der Startseite, bei der man das Buch sucht. */
export const LIBRARIES = [
  { name: "Bayerische Staatsbibliothek", home: "https://www.digitale-sammlungen.de/de/" },
  { name: "UB Heidelberg", home: "https://digi.ub.uni-heidelberg.de/" },
  { name: "Internet Archive", home: "https://archive.org/details/texts" },
] as const;

/** Jeder Abruf: ohne Cookies und ohne Angabe, woher er kommt. */
const FETCH_OPTIONS = { credentials: "omit", referrerPolicy: "no-referrer" } as const;

// ---------- Link erkennen ----------

export interface LibraryBook {
  /** Name aus `LIBRARIES`. */
  library: string;
  id: string;
  manifestUrl: string;
}

/**
 * Erkennt den Link aus der Ansicht einer Bibliothek (oder die Adresse des Manifests selbst).
 * `null`, wenn der Link zu keiner bekannten Quelle gehört.
 */
export function parseLibraryLink(input: string): LibraryBook | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }
  // Der Pfad beginnt mit „/“; das erste, leere Stück entfällt.
  const parts = url.pathname.split("/").slice(1);
  const found = (library: string, id: string | undefined, manifestUrl: (id: string) => string) =>
    id !== undefined && ID.test(id) ? { library, id, manifestUrl: manifestUrl(id) } : null;

  switch (url.hostname) {
    case "www.digitale-sammlungen.de":
      return parts[0] !== undefined && ["de", "en"].includes(parts[0]) && parts[1] === "view"
        ? found(LIBRARIES[0].name, parts[2], bsbManifest)
        : null;
    case "api.digitale-sammlungen.de":
      return parts.length === 5 &&
        parts[0] === "iiif" &&
        parts[1] === "presentation" &&
        parts[2] === "v2" &&
        parts[4] === "manifest"
        ? found(LIBRARIES[0].name, parts[3], bsbManifest)
        : null;
    case "digi.ub.uni-heidelberg.de":
      if (parts.length === 4 && parts[0] === "diglit" && parts[1] === "iiif") {
        return parts[3] === "manifest.json"
          ? found(LIBRARIES[1].name, parts[2], heidelbergManifest)
          : null;
      }
      return parts[0] === "diglit" ? found(LIBRARIES[1].name, parts[1], heidelbergManifest) : null;
    case "archive.org":
      return parts[0] === "details" ? found(LIBRARIES[2].name, parts[1], archiveManifest) : null;
    case "iiif.archive.org":
      return parts.length === 4 &&
        parts[0] === "iiif" &&
        parts[1] === "3" &&
        parts[3] === "manifest.json"
        ? found(LIBRARIES[2].name, parts[2], archiveManifest)
        : null;
    default:
      return null;
  }
}

function bsbManifest(id: string): string {
  return `https://api.digitale-sammlungen.de/iiif/presentation/v2/${id}/manifest`;
}

function heidelbergManifest(id: string): string {
  return `https://digi.ub.uni-heidelberg.de/diglit/iiif/${id}/manifest.json`;
}

function archiveManifest(id: string): string {
  return `https://iiif.archive.org/iiif/3/${id}/manifest.json`;
}

// ---------- Manifest lesen ----------

export interface IiifPage {
  /** Adresse des Bildes; leer, wenn das Canvas kein Bild nennt. */
  url: string;
  /** Breite laut Manifest, falls bekannt. */
  width: number | null;
}

export interface Manifest {
  /** Reiner Text, auf 200 Zeichen gekürzt; leer, wenn das Manifest keinen nennt. */
  title: string;
  /** Rechte (`rights` oder `license`) als Text; leer, wenn keine genannt sind. */
  rights: string;
  /** Hinweis (`requiredStatement` oder `attribution`) als Text. */
  notice: string;
  /** In der Reihenfolge des Werks. */
  pages: IiifPage[];
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return value === undefined || value === null ? [] : [value];
}

interface Candidate {
  language: string | null;
  text: string;
}

/** Alle Texte eines sprachabhängigen Werts: Zeichenkette, `@value`-Objekte, Sprachtabelle. */
function candidates(value: unknown): Candidate[] {
  if (typeof value === "string") {
    return [{ language: null, text: value }];
  }
  if (Array.isArray(value)) {
    return value.flatMap(candidates);
  }
  if (!isRecord(value)) {
    return [];
  }
  if ("@value" in value) {
    const language = value["@language"];
    return typeof value["@value"] === "string"
      ? [{ language: typeof language === "string" ? language : null, text: value["@value"] }]
      : [];
  }
  return Object.entries(value).flatMap(([language, inner]) =>
    candidates(inner).map((candidate) => ({ language, text: candidate.text })),
  );
}

/** Deutsch, sonst Englisch, sonst der erste Wert. Bleibt Text: Nichts wird als HTML gelesen. */
function pickText(value: unknown): string {
  const all = candidates(value)
    .map((candidate) => ({ ...candidate, text: candidate.text.trim() }))
    .filter((candidate) => candidate.text !== "");
  const speaking = (code: string) =>
    all.find((candidate) => {
      const language = candidate.language?.toLowerCase();
      return language === code || language?.startsWith(`${code}-`) === true;
    });
  return (speaking("de") ?? speaking("en") ?? all[0])?.text ?? "";
}

/** Ein Titel für das Titelfeld: ein Leerraum zwischen den Wörtern, höchstens 200 Zeichen. */
function shortTitle(text: string): string {
  return [...text.replace(/\s+/g, " ")].slice(0, TITLE_MAX).join("").trim();
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function idOf(value: unknown): string {
  if (!isRecord(value)) {
    return "";
  }
  const id = value.id ?? value["@id"];
  return typeof id === "string" ? id : "";
}

/** Das erste Bild eines Canvas, in der Form von Version 3 oder Version 2. */
function firstImage(canvas: Json): Json | null {
  let body: unknown;
  if (Array.isArray(canvas.items)) {
    const page = canvas.items.find(isRecord);
    const annotation = asList(page?.items).find(isRecord);
    body = asList(annotation?.body)[0];
    if (isRecord(body) && body.type === "Choice") {
      body = asList(body.items)[0];
    }
  } else {
    const annotation = asList(canvas.images).find(isRecord);
    body = annotation?.resource;
    if (isRecord(body) && isRecord(body.default)) {
      body = body.default;
    }
  }
  return isRecord(body) ? body : null;
}

function isImageApi3(service: Json): boolean {
  if (service.type === "ImageService3") {
    return true;
  }
  return asList(service["@context"]).includes(IMAGE_API_3_CONTEXT);
}

function toPage(canvas: unknown): IiifPage {
  const none: IiifPage = { url: "", width: null };
  if (!isRecord(canvas)) {
    return none;
  }
  const image = firstImage(canvas);
  if (image === null) {
    return none;
  }
  const width = numberOrNull(image.width) ?? numberOrNull(canvas.width);
  const service = asList(image.service ?? image.services).find(
    (entry): entry is Json => isRecord(entry) && idOf(entry) !== "",
  );
  if (service === undefined) {
    return { url: idOf(image), width };
  }
  const base = idOf(service).replace(/\/+$/, "");
  if (width !== null && width > IMAGE_WIDTH) {
    return { url: `${base}/full/${IMAGE_WIDTH},/0/default.jpg`, width };
  }
  return { url: `${base}/full/${isImageApi3(service) ? "max" : "full"}/0/default.jpg`, width };
}

/**
 * Übersetzt ein Manifest nach Presentation API 2 (`sequences[0].canvases`) oder 3 (`items`).
 * Wirft, wenn es weder das eine noch das andere ist oder keine Seiten hat.
 */
export function parseManifest(data: unknown): Manifest {
  if (!isRecord(data)) {
    throw new Error("kein Manifest");
  }
  let canvases: unknown[];
  if (Array.isArray(data.items)) {
    canvases = data.items;
  } else {
    const sequence = asList(data.sequences).find(isRecord);
    canvases = asList(sequence?.canvases);
  }
  if (canvases.length === 0) {
    throw new Error("keine Seiten");
  }
  const statement = isRecord(data.requiredStatement) ? data.requiredStatement.value : undefined;
  return {
    title: shortTitle(pickText(data.label)),
    rights: pickText(data.rights) || pickText(data.license),
    notice: pickText(statement) || pickText(data.attribution),
    pages: canvases.map(toPage),
  };
}

/**
 * „In Copyright“ nach rightsstatements.org, auch in den Varianten wie `InC-EDU` oder
 * `InC-OW-EU`. Solche Werke sind nach Angabe der Bibliothek urheberrechtlich geschützt.
 */
const IN_COPYRIGHT = /^https?:\/\/rightsstatements\.org\/(?:vocab|page)\/InC(?:-[A-Z]+)*\//i;

export function isInCopyright(rights: string): boolean {
  return IN_COPYRIGHT.test(rights.trim());
}

// ---------- Abrufen ----------

function assertHttps(address: string): URL {
  const url = new URL(address);
  if (url.protocol !== "https:") {
    throw new Error("nur https");
  }
  return url;
}

function assertAnswer(response: Response): void {
  // Eine Weiterleitung auf `http` darf nicht als Antwort durchgehen.
  if (!response.ok || (response.url !== "" && !response.url.startsWith("https:"))) {
    throw new Error("keine Antwort");
  }
}

export async function loadManifest(manifestUrl: string): Promise<Manifest> {
  assertHttps(manifestUrl);
  const response = await fetch(manifestUrl, FETCH_OPTIONS);
  assertAnswer(response);
  return parseManifest(await response.json());
}

export interface LoadedImage {
  blob: Blob;
  /** Dateiendung zum Typ, ohne Punkt. */
  extension: string;
}

/** Lädt ein Bild: nur `https`, höchstens 15 MiB, nur JPEG, PNG oder WebP. */
export async function loadImage(address: string): Promise<LoadedImage> {
  assertHttps(address);
  const response = await fetch(address, FETCH_OPTIONS);
  assertAnswer(response);
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const extension = IMAGE_TYPES[type];
  if (extension === undefined) {
    throw new Error("kein Bild");
  }
  const announced = Number(response.headers.get("content-length"));
  if (announced > MAX_IMAGE_BYTES) {
    throw new Error("zu groß");
  }
  const body = await response.blob();
  if (body.size > MAX_IMAGE_BYTES) {
    throw new Error("zu groß");
  }
  return { blob: new Blob([body], { type }), extension };
}
