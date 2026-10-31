/** Eine Zeile, die am Anfang oder Ende von mindestens drei Seiten gleich wiederkehrt. */
export interface Header {
  key: string;
  /** Die Zeile von ihrem ersten Vorkommen, ohne Leerraum an den Enden. */
  line: string;
  /** Auf so vielen verschiedenen Seiten steht sie am Anfang oder Ende. */
  pages: number;
}

const MIN_PAGES = 3;
const MAX_KEY_LENGTH = 60;
const EDGE_NOISE = /^[0-9\s\-–—·|.]+|[0-9\s\-–—·|.]+$/g;

/** Der Schlüssel einer Zeile, oder `null`, wenn sie keine Kopfzeile sein kann. */
export function lineKey(line: string): string | null {
  const key = line.replace(EDGE_NOISE, "").replace(/\s+/g, " ").toLowerCase();
  return key === "" || key.length > MAX_KEY_LENGTH ? null : key;
}

/** Index der ersten und der letzten nicht leeren Zeile; leer, wenn es keine gibt. */
function edgeIndexes(lines: string[]): number[] {
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) {
    return [];
  }
  let last = lines.length - 1;
  while (lines[last].trim() === "") {
    last -= 1;
  }
  return first === last ? [first] : [first, last];
}

/** Sucht Zeilen, die auf mindestens drei Seiten oben oder unten stehen. */
export function findHeaders(texts: (string | null)[]): Header[] {
  const found = new Map<string, Header>();
  for (const text of texts) {
    if (text === null) {
      continue;
    }
    const lines = text.split("\n");
    const keysOfPage = new Set<string>();
    for (const index of edgeIndexes(lines)) {
      const key = lineKey(lines[index]);
      if (key === null || keysOfPage.has(key)) {
        continue;
      }
      keysOfPage.add(key);
      const header = found.get(key);
      if (header === undefined) {
        found.set(key, { key, line: lines[index].trim(), pages: 1 });
      } else {
        header.pages += 1;
      }
    }
  }
  // `sort` ist stabil: Bei Gleichstand bleibt die Reihenfolge des ersten Vorkommens.
  return [...found.values()]
    .filter((header) => header.pages >= MIN_PAGES)
    .sort((a, b) => b.pages - a.pages);
}

/** Steht am Anfang oder Ende des Texts eine Zeile mit einem dieser Schlüssel? */
export function hasHeaders(text: string, keys: string[]): boolean {
  const lines = text.split("\n");
  return edgeIndexes(lines).some((index) => {
    const key = lineKey(lines[index]);
    return key !== null && keys.includes(key);
  });
}

/**
 * Entfernt erste und letzte Zeile, solange sie zu einem der Schlüssel passt.
 * Alle übrigen Zeilen bleiben unverändert; leere Zeilen am Anfang und Ende fallen weg.
 * Bleibt nichts übrig, ist das Ergebnis `null`.
 */
export function removeHeaders(text: string, keys: string[]): string | null {
  const lines = text.split("\n");
  const matches = (line: string): boolean => {
    const key = lineKey(line);
    return key !== null && keys.includes(key);
  };
  let start = 0;
  let end = lines.length;
  for (;;) {
    while (start < end && lines[start].trim() === "") {
      start += 1;
    }
    if (start < end && matches(lines[start])) {
      start += 1;
    } else {
      break;
    }
  }
  for (;;) {
    while (end > start && lines[end - 1].trim() === "") {
      end -= 1;
    }
    if (end > start && matches(lines[end - 1])) {
      end -= 1;
    } else {
      break;
    }
  }
  return start === end ? null : lines.slice(start, end).join("\n");
}
