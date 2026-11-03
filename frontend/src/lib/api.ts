/** Aufrufe der HTTP-API (docs/SPEC.md). Das Owner-Cookie setzt und sendet der Browser. */

export class ApiError extends Error {
  readonly status: number;
  /** Die Meldung des Servers, wo ein Aufruf sie ausliest (`importBooks` bei 422); sonst leer. */
  readonly detail: string;

  constructor(status: number, detail = "") {
    super(`HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

export interface Book {
  id: string;
  title: string;
  page_count: number;
  created_at: string;
}

export interface Page {
  id: string;
  book_id: string;
  index: number;
  width: number;
  height: number;
  text: string | null;
  question: string | null;
}

export interface BookWithPages extends Book {
  pages: Page[];
}

export interface CreatedSession {
  session_id: string;
  reader_url: string;
  invite_url: string;
}

export interface ImportResult {
  books: Book[];
  removed: number;
}

async function request(
  method: string,
  path: string,
  body?: unknown,
  extra: RequestInit = {},
): Promise<Response> {
  const init: RequestInit = { ...extra, method };
  if (body instanceof FormData) {
    // Content-Type samt Trennzeichen setzt der Browser selbst.
    init.body = body;
  } else if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(path, init);
  if (!response.ok) {
    throw new ApiError(response.status);
  }
  return response;
}

export async function login(token: string): Promise<void> {
  await request("POST", "/api/login", { token });
}

export async function logout(): Promise<void> {
  await request("POST", "/api/logout");
}

/** Wirft `ApiError` mit Status 404, solange der Owner nicht angemeldet ist. */
export async function listBooks(): Promise<Book[]> {
  const response = await request("GET", "/api/books");
  return (await response.json()) as Book[];
}

export async function getBook(bookId: string): Promise<BookWithPages> {
  const response = await request("GET", `/api/books/${encodeURIComponent(bookId)}`);
  return (await response.json()) as BookWithPages;
}

export async function createBook(title: string): Promise<Book> {
  const response = await request("POST", "/api/books", { title });
  return (await response.json()) as Book;
}

/**
 * Hängt die Bilder in der gegebenen Reihenfolge an das Buch an. Der Dateiname ist fest:
 * Der Name der Originaldatei geht nicht an den Server.
 */
export async function uploadPages(bookId: string, images: Blob[]): Promise<BookWithPages> {
  const form = new FormData();
  for (const image of images) {
    form.append("files", image, "page.jpg");
  }
  const response = await request("POST", `/api/books/${encodeURIComponent(bookId)}/pages`, form);
  return (await response.json()) as BookWithPages;
}

/** `keepalive` lässt die Anfrage auch dann zu Ende laufen, wenn der Tab gerade schließt. */
export async function deleteBook(
  bookId: string,
  options: { keepalive?: boolean } = {},
): Promise<void> {
  await request("DELETE", `/api/books/${encodeURIComponent(bookId)}`, undefined, options);
}

export async function updatePage(
  pageId: string,
  texts: { text: string | null; question: string | null },
): Promise<Page> {
  const response = await request("PATCH", `/api/pages/${encodeURIComponent(pageId)}`, texts);
  return (await response.json()) as Page;
}

/** Der erkannte Text als Vorschlag; gespeichert wird nichts. Leer, wenn nichts erkannt wurde. */
export async function recognizePage(pageId: string): Promise<string> {
  const response = await request("POST", `/api/pages/${encodeURIComponent(pageId)}/ocr`);
  return ((await response.json()) as { text: string }).text;
}

/** Die Meldung aus dem Body einer 422-Antwort: `detail` als Text, bei einer Liste die `msg`. */
async function validationDetail(response: Response): Promise<string> {
  try {
    const { detail } = (await response.json()) as { detail?: unknown };
    if (typeof detail === "string") {
      return detail;
    }
    if (Array.isArray(detail)) {
      return detail
        .map((entry: unknown) => (entry as { msg?: unknown } | null)?.msg)
        .filter((msg): msg is string => typeof msg === "string")
        .join("; ");
    }
  } catch {
    // Kein lesbarer Body: dann gibt es keine Meldung.
  }
  return "";
}

/**
 * Spielt eine Sicherung ein. Der Dateiname ist fest: Der Name der Originaldatei geht nicht an
 * den Server. Bei 422 trägt der `ApiError` die Meldung des Servers als `detail`.
 */
export async function importBooks(file: Blob, replace: boolean): Promise<ImportResult> {
  const form = new FormData();
  form.append("file", file, "read2me.zip");
  form.append("replace", replace ? "true" : "false");
  // Nicht über `request`: Das wirft, bevor sich der Body der Antwort lesen lässt.
  const response = await fetch("/api/import", { method: "POST", body: form });
  if (!response.ok) {
    const detail = response.status === 422 ? await validationDetail(response) : "";
    throw new ApiError(response.status, detail);
  }
  return (await response.json()) as ImportResult;
}

export async function createSession(bookId: string): Promise<CreatedSession> {
  const response = await request("POST", "/api/sessions", { book_id: bookId });
  return (await response.json()) as CreatedSession;
}

export async function closeSession(sessionId: string): Promise<void> {
  await request("POST", `/api/sessions/${encodeURIComponent(sessionId)}/close`);
}
