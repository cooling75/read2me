/**
 * Die Version des Images und die Prüfung auf eine neuere (docs/SPEC.md, „Version“).
 *
 * Die einzige Anfrage der Seiten an einen fremden Server. Sie gehört der Startseite des Owners,
 * und der Server ist nicht beteiligt. Die Funktionen hier kennen kein DOM: `fetch`, Speicher
 * und Zeit kommen von außen.
 */

export const LATEST_RELEASE_API = "https://api.github.com/repos/cooling75/read2me/releases/latest";
const RELEASE_PAGE = "https://github.com/cooling75/read2me/releases/tag/";

export const UPDATE_KEY = "read2me.update";
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const TAG = /^v(\d+\.\d+\.\d+)$/;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface CheckEnv {
  fetch: Fetch;
  /** `null`, wenn `localStorage` nicht nutzbar ist. */
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  /** Millisekunden seit 1970, wie `Date.now()`. */
  now: number;
}

/** Die eigene Version; `dev`, wenn das Frontend ohne Version gebaut wurde. */
export function ownVersion(): string {
  const value: unknown = import.meta.env.VITE_READ2ME_VERSION;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "dev";
}

function parts(version: string): number[] | null {
  const match = VERSION.exec(version);
  return match === null ? null : match.slice(1).map(Number);
}

/** Ob der Text genau die Form `X.Y.Z` hat. */
export function isReleaseVersion(version: string): boolean {
  return parts(version) !== null;
}

/** Ob `other` neuer ist als `own`, Zahl für Zahl verglichen. Eine Nicht-Version ist nie neuer. */
export function isNewer(other: string, own: string): boolean {
  const a = parts(other);
  const b = parts(own);
  if (a === null || b === null) {
    return false;
  }
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) {
      return a[i] > b[i];
    }
  }
  return false;
}

/** Ob sich die Hauptversion, die erste Zahl, von `own` zu `other` erhöht. */
export function isNewerMajor(other: string, own: string): boolean {
  const a = parts(other);
  const b = parts(own);
  return a !== null && b !== null && a[0] > b[0];
}

/** Die Seite des Releases bei GitHub; nur für eine Version der Form `X.Y.Z`. */
export function releaseUrl(version: string): string {
  return `${RELEASE_PAGE}v${version}`;
}

/** Gemerkt wird, wann zuletzt gefragt wurde und welche Version dabei herauskam (oder keine). */
interface Entry {
  at: number;
  found: string | null;
}

function parseEntry(raw: string | null, now: number): Entry | null {
  try {
    const value: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof value !== "object" || value === null) {
      return null;
    }
    const { at, found } = value as Partial<Record<keyof Entry, unknown>>;
    // Eine Zeit in der Zukunft stammt von einer verstellten Uhr und würde die Prüfung sperren.
    if (typeof at !== "number" || !Number.isFinite(at) || at > now) {
      return null;
    }
    if (found === null || (typeof found === "string" && isReleaseVersion(found))) {
      return { at, found };
    }
  } catch {
    // Nicht lesbar: so behandeln, als gäbe es keinen Eintrag.
  }
  return null;
}

function writeEntry(storage: NonNullable<CheckEnv["storage"]>, entry: Entry): boolean {
  try {
    storage.setItem(UPDATE_KEY, JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}

async function fetchLatest(doFetch: Fetch): Promise<string | null> {
  try {
    const response = await doFetch(LATEST_RELEASE_API, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!response.ok) {
      return null;
    }
    const body: unknown = await response.json();
    const tag = (body as { tag_name?: unknown } | null)?.tag_name;
    const match = typeof tag === "string" ? TAG.exec(tag) : null;
    return match === null ? null : match[1];
  } catch {
    return null;
  }
}

/**
 * Liefert die Version des neuesten Releases, wenn sie neuer ist als `own`, sonst `null`.
 *
 * Fragt nie bei `dev`, nie ohne nutzbaren Speicher und höchstens einmal in 24 Stunden. Auch ein
 * Fehler zählt als Abfrage. Wirft nie.
 */
export async function checkForUpdate(own: string, env: CheckEnv): Promise<string | null> {
  const { storage, now } = env;
  if (!isReleaseVersion(own) || storage === null) {
    return null;
  }
  let raw: string | null;
  try {
    raw = storage.getItem(UPDATE_KEY);
  } catch {
    return null;
  }
  const last = parseEntry(raw, now);
  if (last !== null && now - last.at < CHECK_INTERVAL_MS) {
    return last.found !== null && isNewer(last.found, own) ? last.found : null;
  }
  // Die Abfrage zuerst vermerken: Geht das nicht, fragt die Seite nicht, und ein Abbruch oder
  // ein zweiter Tab fragt nicht noch einmal.
  if (!writeEntry(storage, { at: now, found: null })) {
    return null;
  }
  const found = await fetchLatest(env.fetch);
  if (found === null) {
    return null;
  }
  writeEntry(storage, { at: now, found });
  return isNewer(found, own) ? found : null;
}
