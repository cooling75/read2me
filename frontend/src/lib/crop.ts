/**
 * Zuschnitt und Drehung im Browser (docs/ap/AP-3-import-frontend.md).
 *
 * Eine Bearbeitung besteht aus einer Drehung in 90-Grad-Schritten im Uhrzeigersinn und
 * einem Zuschnitt. Der Zuschnitt gilt für das bereits gedrehte Bild und steht in Anteilen
 * (0 bis 1) von dessen Breite und Höhe. So bedeutet er für die kleine Vorschau und das
 * Foto in voller Auflösung dasselbe.
 */

export type Rotation = 0 | 90 | 180 | 270;

/** Ein Rechteck in Anteilen des gedrehten Bildes. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Edit {
  rotation: Rotation;
  crop: Rect;
}

/** Die vier Ecken des Zuschnitts oder das Verschieben des ganzen Rechtecks. */
export type Handle = "move" | "nw" | "ne" | "sw" | "se";

export interface Size {
  width: number;
  height: number;
}

/** `[a, b, c, d, e, f]` für `CanvasRenderingContext2D.setTransform`. */
export type Matrix = [number, number, number, number, number, number];

export const FULL_CROP: Rect = { x: 0, y: 0, width: 1, height: 1 };

/** Kleinster Zuschnitt je Seite, als Anteil. */
export const MIN_CROP = 0.1;

/**
 * Das fertige Bild ist höchstens so breit wie die größte Auflösung, die der Server erzeugt
 * (docs/SPEC.md, Dateilayout). Mehr Pixel kämen dort nie an und kosten nur Upload-Zeit.
 */
export const UPLOAD_LIMIT: Size = { width: 1920, height: Infinity };

/** Kantenlänge der Arbeitskopie, mit der Kacheln und Zuschnitt-Ansicht arbeiten. */
export const THUMB_LIMIT: Size = { width: 720, height: 720 };

const JPEG_QUALITY = 0.9;

export function unedited(): Edit {
  return { rotation: 0, crop: { ...FULL_CROP } };
}

/** Dreht um 90 Grad im Uhrzeigersinn; der Zuschnitt dreht mit. */
export function rotateClockwise({ rotation, crop }: Edit): Edit {
  return {
    rotation: ((rotation + 90) % 360) as Rotation,
    crop: { x: 1 - crop.y - crop.height, y: crop.x, width: crop.height, height: crop.width },
  };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** Verschiebt eine Ecke oder das ganze Rechteck um `dx`, `dy` (Anteile); bleibt im Bild. */
export function adjustCrop(
  crop: Rect,
  handle: Handle,
  dx: number,
  dy: number,
  min = MIN_CROP,
): Rect {
  if (handle === "move") {
    return {
      ...crop,
      x: clamp(crop.x + dx, 0, 1 - crop.width),
      y: clamp(crop.y + dy, 0, 1 - crop.height),
    };
  }
  let left = crop.x;
  let top = crop.y;
  let right = crop.x + crop.width;
  let bottom = crop.y + crop.height;
  if (handle.endsWith("w")) {
    left = clamp(left + dx, 0, right - min);
  } else {
    right = clamp(right + dx, left + min, 1);
  }
  if (handle.startsWith("n")) {
    top = clamp(top + dy, 0, bottom - min);
  } else {
    bottom = clamp(bottom + dy, top + min, 1);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function rotatedSize(width: number, height: number, rotation: Rotation): Size {
  return rotation % 180 === 0 ? { width, height } : { width: height, height: width };
}

/** Größe des fertigen Bildes: der Zuschnitt, verkleinert auf `limit`, nie vergrößert. */
export function outputSize(
  width: number,
  height: number,
  edit: Edit,
  limit: Size = UPLOAD_LIMIT,
): Size {
  const rotated = rotatedSize(width, height, edit.rotation);
  const cropWidth = rotated.width * edit.crop.width;
  const cropHeight = rotated.height * edit.crop.height;
  const scale = Math.min(1, limit.width / cropWidth, limit.height / cropHeight);
  return {
    width: Math.max(1, Math.round(cropWidth * scale)),
    height: Math.max(1, Math.round(cropHeight * scale)),
  };
}

/**
 * Die Matrix, die ein Bild der Größe `width` mal `height` gedreht, zugeschnitten und auf
 * `output` skaliert in ein Canvas dieser Größe legt.
 */
export function editTransform(
  width: number,
  height: number,
  edit: Edit,
  output: Size,
): Matrix {
  // Quellpunkt (u, v) -> Punkt im gedrehten Bild: x = a*u + c*v + e, y = b*u + d*v + f.
  const rotations: Record<Rotation, Matrix> = {
    0: [1, 0, 0, 1, 0, 0],
    90: [0, 1, -1, 0, height, 0],
    180: [-1, 0, 0, -1, width, height],
    270: [0, -1, 1, 0, 0, width],
  };
  const [a, b, c, d, e, f] = rotations[edit.rotation];
  const rotated = rotatedSize(width, height, edit.rotation);
  const left = rotated.width * edit.crop.x;
  const top = rotated.height * edit.crop.y;
  const scaleX = output.width / (rotated.width * edit.crop.width);
  const scaleY = output.height / (rotated.height * edit.crop.height);
  return [a * scaleX, b * scaleY, c * scaleX, d * scaleY, (e - left) * scaleX, (f - top) * scaleY];
}

/** Zeichnet `source` mit der Bearbeitung in ein neues Canvas. */
export function renderEdited(
  source: CanvasImageSource,
  width: number,
  height: number,
  edit: Edit,
  limit: Size = UPLOAD_LIMIT,
): HTMLCanvasElement {
  const size = outputSize(width, height, edit, limit);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("Canvas nicht verfügbar");
  }
  // JPEG kennt keine Transparenz; durchsichtige Stellen würden sonst schwarz.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, size.width, size.height);
  context.imageSmoothingQuality = "high";
  context.setTransform(...editTransform(width, height, edit, size));
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

export interface LoadedImage {
  source: CanvasImageSource;
  /** Maße nach Anwendung der EXIF-Drehung, wie der Browser das Bild zeigt. */
  width: number;
  height: number;
  release(): void;
}

/**
 * Lädt ein Foto über ein `<img>`: Browser wenden die EXIF-Drehung dort und beim Zeichnen
 * von selbst an, auf allen gängigen Telefonen. Das Canvas enthält danach keine EXIF-Daten.
 */
export async function loadImage(file: Blob): Promise<LoadedImage> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  const release = (): void => {
    // Ohne das hält vor allem Safari die entschlüsselten Pixel lange fest.
    image.src = "";
    URL.revokeObjectURL(url);
  };
  image.src = url;
  try {
    await image.decode();
    if (image.naturalWidth === 0 || image.naturalHeight === 0) {
      throw new Error("Bild nicht lesbar");
    }
  } catch (error) {
    release();
    throw error;
  }
  return { source: image, width: image.naturalWidth, height: image.naturalHeight, release };
}

export interface Thumbnail {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

/** Eine kleine, unbearbeitete Kopie für Kacheln und Zuschnitt-Ansicht. */
export async function makeThumbnail(file: Blob): Promise<Thumbnail> {
  const image = await loadImage(file);
  try {
    const canvas = renderEdited(image.source, image.width, image.height, unedited(), THUMB_LIMIT);
    return { canvas, width: canvas.width, height: canvas.height };
  } finally {
    image.release();
  }
}

function toJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob === null ? reject(new Error("Bild nicht lesbar")) : resolve(blob)),
      "image/jpeg",
      JPEG_QUALITY,
    );
  });
}

/** Das fertige Bild, das hochgeladen wird: gedreht, zugeschnitten, als JPEG. */
export async function renderUpload(file: Blob, edit: Edit): Promise<Blob> {
  const image = await loadImage(file);
  try {
    const canvas = renderEdited(image.source, image.width, image.height, edit);
    try {
      return await toJpeg(canvas);
    } finally {
      // Gibt den Speicher des Canvas frei, bevor das nächste Foto drankommt.
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    image.release();
  }
}
