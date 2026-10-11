/** Lädt alle Bilder eines Buchs vor dem Start (docs/SPEC.md: `/media`, Bildauslieferung). */

import type { Page } from "./api";

export const WIDTHS = [480, 1080, 1920] as const;

const CONCURRENCY = 3;
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

/** Die kleinste Auflösung, die die Bildschirmbreite in Gerätepixeln abdeckt. */
export function pickWidth(
  cssWidth: number = window.innerWidth,
  pixelRatio: number = window.devicePixelRatio || 1,
): number {
  const needed = cssWidth * pixelRatio;
  return WIDTHS.find((width) => width >= needed) ?? WIDTHS[WIDTHS.length - 1];
}

export async function fetchImage(url: string, token: string): Promise<string> {
  let failure: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
    try {
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return URL.createObjectURL(await response.blob());
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/**
 * Liefert je Seite eine Blob-URL, in der Reihenfolge von `pages`. `onProgress` bekommt die
 * Zahl der fertigen Bilder. Schlägt ein Bild endgültig fehl, werden die schon geladenen
 * Blob-URLs freigegeben und der Fehler weitergereicht.
 */
export async function preloadBook(
  pages: Page[],
  token: string,
  width: number,
  onProgress: (done: number, total: number) => void,
): Promise<string[]> {
  const urls: (string | undefined)[] = new Array<string | undefined>(pages.length);
  let next = 0;
  let done = 0;
  let failed = false;
  onProgress(0, pages.length);

  const worker = async () => {
    while (!failed && next < pages.length) {
      const position = next++;
      const { book_id, index } = pages[position];
      const url = `/media/books/${encodeURIComponent(book_id)}/${index}_${width}.webp`;
      urls[position] = await fetchImage(url, token);
      done += 1;
      onProgress(done, pages.length);
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pages.length) }, worker));
  } catch (error) {
    failed = true;
    revokeAll(urls);
    throw error;
  }
  return urls as string[];
}

export function revokeAll(urls: (string | undefined)[]): void {
  for (const url of urls) {
    if (url !== undefined) {
      URL.revokeObjectURL(url);
    }
  }
}
