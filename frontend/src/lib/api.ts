/** Aufrufe der HTTP-API (docs/SPEC.md). Das Owner-Cookie setzt und sendet der Browser. */

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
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

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method };
  if (body !== undefined) {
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

export async function deleteBook(bookId: string): Promise<void> {
  await request("DELETE", `/api/books/${encodeURIComponent(bookId)}`);
}

export async function updatePage(
  pageId: string,
  texts: { text: string | null; question: string | null },
): Promise<Page> {
  const response = await request("PATCH", `/api/pages/${encodeURIComponent(pageId)}`, texts);
  return (await response.json()) as Page;
}

export async function createSession(bookId: string): Promise<CreatedSession> {
  const response = await request("POST", "/api/sessions", { book_id: bookId });
  return (await response.json()) as CreatedSession;
}

export async function closeSession(sessionId: string): Promise<void> {
  await request("POST", `/api/sessions/${encodeURIComponent(sessionId)}/close`);
}
