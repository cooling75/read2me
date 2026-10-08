import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { route } from "../main";
import { mount } from "./home";

const OWNER_TOKEN = "geheimer-owner-token";
const READER_URL = "https://vorlesen.test/invite/vorleser-token";
const INVITE_URL = "https://vorlesen.test/invite/kind-token";

interface Call {
  method: string;
  path: string;
  body: unknown;
}

interface Book {
  id: string;
  title: string;
  page_count: number;
  created_at: string;
}

function book(id: string, title: string, pageCount: number): Book {
  return { id, title, page_count: pageCount, created_at: "2026-10-08T19:30:00Z" };
}

/** Ein winziger Ersatz für das Backend: Anmeldung, Bücher, Sitzungen. */
function installServer(books: Book[], loggedIn = false) {
  const server = { loggedIn, books, calls: [] as Call[] };
  const fetchStub = vi.fn((path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    server.calls.push({ method, path, body });
    const json = (status: number, payload: unknown) =>
      Promise.resolve(Response.json(payload, { status }));
    const empty = (status: number) => Promise.resolve(new Response(null, { status }));

    if (method === "POST" && path === "/api/login") {
      if ((body as { token: string }).token !== OWNER_TOKEN) {
        return json(404, { detail: "Not Found" });
      }
      server.loggedIn = true;
      return empty(204);
    }
    if (method === "POST" && path === "/api/logout") {
      server.loggedIn = false;
      return empty(204);
    }
    if (!server.loggedIn) {
      return json(404, { detail: "Not Found" });
    }
    if (method === "GET" && path === "/api/books") {
      return json(200, server.books);
    }
    if (method === "DELETE" && path.startsWith("/api/books/")) {
      server.books = server.books.filter((entry) => `/api/books/${entry.id}` !== path);
      return empty(204);
    }
    if (method === "POST" && path === "/api/sessions") {
      return json(201, { session_id: "sitzung-1", reader_url: READER_URL, invite_url: INVITE_URL });
    }
    if (method === "POST" && path === "/api/sessions/sitzung-1/close") {
      return empty(204);
    }
    return json(404, { detail: "Not Found" });
  });
  vi.stubGlobal("fetch", fetchStub);
  return server;
}

function newRoot(): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
}

function click(element: Element | null): void {
  if (!(element instanceof HTMLElement)) {
    throw new Error("Element nicht gefunden");
  }
  element.click();
}

function buttonByText(root: HTMLElement, text: string): HTMLElement | null {
  const found = [...root.querySelectorAll<HTMLElement>("button, a")].find(
    (element) => element.textContent === text,
  );
  return found ?? null;
}

async function logIn(root: HTMLElement, token: string): Promise<void> {
  await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
  root.querySelector<HTMLInputElement>("input[type=password]")!.value = token;
  root.querySelector<HTMLFormElement>("form.login")!.requestSubmit();
}

function storageDump(storage: Storage): string {
  const entries: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)!;
    entries.push(`${key}=${storage.getItem(key)}`);
  }
  return entries.join("\n");
}

beforeEach(() => {
  window.confirm = vi.fn(() => true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  localStorage.clear();
  sessionStorage.clear();
  document.head.querySelectorAll("style").forEach((style) => style.remove());
  document.body.replaceChildren();
});

describe("Anmeldung", () => {
  test("ohne Anmeldung zeigt die Startseite nur das Anmeldefeld", async () => {
    installServer([book("b1", "Der Mond", 3)]);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
    expect(root.querySelector(".covers")).toBeNull();
    expect(buttonByText(root, "Abmelden")).toBeNull();
    expect(root.textContent).not.toContain("Der Mond");
  });

  test("nach richtigem Token erscheint die Buchliste", async () => {
    installServer([book("b1", "Der Mond", 3)]);
    const root = newRoot();
    mount(root);

    await logIn(root, OWNER_TOKEN);

    await vi.waitFor(() => expect(root.textContent).toContain("Der Mond"));
    expect(root.querySelector("form.login")).toBeNull();
  });

  test("nach falschem Token erscheint eine Fehlermeldung", async () => {
    installServer([book("b1", "Der Mond", 3)]);
    const root = newRoot();
    mount(root);

    await logIn(root, "falsch");

    await vi.waitFor(() =>
      expect(root.querySelector("form.login .error")?.textContent).toBe("Dieser Token stimmt nicht."),
    );
    expect(root.textContent).not.toContain("Der Mond");
  });

  test("das Anmeldefeld ist für Passwort-Manager ausgezeichnet", async () => {
    installServer([]);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector("form")).not.toBeNull());

    const form = root.querySelector("form")!;
    const password = form.querySelector("input[type=password]");
    expect(password?.getAttribute("autocomplete")).toBe("current-password");
    const username = form.querySelector("input[autocomplete=username]") as HTMLInputElement;
    expect(username.value).toBe("read2me");
    expect(form.querySelector("button[type=submit]")).not.toBeNull();
    // Das Passwortfeld hat eine Beschriftung.
    expect(form.querySelector(`label[for="${password!.id}"]`)).not.toBeNull();
  });

  test("der Owner-Token steht nach der Anmeldung nirgends im Browser", async () => {
    installServer([book("b1", "Der Mond", 3)]);
    const root = newRoot();
    mount(root);

    await logIn(root, OWNER_TOKEN);
    await vi.waitFor(() => expect(root.textContent).toContain("Der Mond"));
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(root.textContent).toContain(READER_URL));

    expect(storageDump(localStorage)).not.toContain(OWNER_TOKEN);
    expect(storageDump(sessionStorage)).not.toContain(OWNER_TOKEN);
    expect(document.cookie).not.toContain(OWNER_TOKEN);
    expect(root.innerHTML).not.toContain(OWNER_TOKEN);
  });

  test("Abmelden ruft /api/logout und zeigt wieder das Anmeldefeld", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Abmelden")).not.toBeNull());

    click(buttonByText(root, "Abmelden"));

    await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
    expect(server.calls).toContainEqual({ method: "POST", path: "/api/logout", body: undefined });
  });
});

describe("Buchliste", () => {
  test("zeigt das erste Bild als Titelbild, bei Büchern ohne Seiten einen Platzhalter", async () => {
    installServer([book("b1", "Der Mond", 3), book("b2", "Leeres Buch", 0)], true);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelectorAll(".cover")).toHaveLength(2));
    const [first, second] = root.querySelectorAll(".cover");
    expect(first.querySelector("img")?.getAttribute("src")).toBe("/media/books/b1/0_480.webp");
    expect(second.querySelector("img")).toBeNull();
    expect(second.querySelector(".placeholder")).not.toBeNull();
  });

  test("führt zu den Texten, zum Import und zeigt den Titel nur als Text", async () => {
    installServer([book("b1", "<b>Fett</b>", 3)], true);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelector(".cover")).not.toBeNull());
    expect(root.querySelector(".cover strong")?.textContent).toBe("<b>Fett</b>");
    expect(root.querySelector(".cover b")).toBeNull();
    expect(buttonByText(root, "Texte bearbeiten")?.getAttribute("href")).toBe("#/books/b1");
    expect(buttonByText(root, "Buch importieren")?.getAttribute("href")).toBe("#/import");
  });

  test("Löschen fragt zurück und löscht erst nach Bestätigung", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Löschen")).not.toBeNull());

    vi.mocked(window.confirm).mockReturnValueOnce(false);
    click(buttonByText(root, "Löschen"));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(server.calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(root.textContent).toContain("Der Mond");

    click(buttonByText(root, "Löschen"));
    await vi.waitFor(() => expect(root.textContent).not.toContain("Der Mond"));
    expect(server.calls).toContainEqual({ method: "DELETE", path: "/api/books/b1", body: undefined });
  });
});

describe("Sitzung", () => {
  test("Sitzung starten zeigt beide Links, auch nach dem Neuladen des Tabs", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung starten")).not.toBeNull());

    click(buttonByText(root, "Sitzung starten"));

    await vi.waitFor(() => expect(root.textContent).toContain(INVITE_URL));
    expect(root.querySelector('[data-link="invite"]')?.textContent).toContain(INVITE_URL);
    expect(root.querySelector('[data-link="reader"]')?.textContent).toContain(READER_URL);
    expect(server.calls).toContainEqual({
      method: "POST",
      path: "/api/sessions",
      body: { book_id: "b1" },
    });
    // Solange eine Sitzung gemerkt ist, gibt es keinen zweiten Start.
    expect(buttonByText(root, "Sitzung starten")).toBeNull();

    // Neuladen: eine neue Seite im selben Tab, sessionStorage bleibt.
    const reloaded = newRoot();
    mount(reloaded);
    await vi.waitFor(() => expect(reloaded.textContent).toContain("Der Mond"));
    expect(reloaded.textContent).toContain(INVITE_URL);
    expect(reloaded.textContent).toContain(READER_URL);
    expect(buttonByText(reloaded, "Sitzung starten")).toBeNull();
  });

  test("der Vorlese-Link lässt sich direkt öffnen", async () => {
    installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung starten")).not.toBeNull());

    click(buttonByText(root, "Sitzung starten"));

    await vi.waitFor(() => expect(root.querySelector('[data-link="reader"]')).not.toBeNull());
    const open = buttonByText(root.querySelector<HTMLElement>('[data-link="reader"]')!, "Öffnen");
    expect(open?.getAttribute("href")).toBe(READER_URL);
    expect(buttonByText(root.querySelector<HTMLElement>('[data-link="invite"]')!, "Öffnen")).toBeNull();
  });

  test("Sitzung beenden schließt die Sitzung und löscht die Links", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung starten")).not.toBeNull());
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung beenden")).not.toBeNull());

    click(buttonByText(root, "Sitzung beenden"));

    await vi.waitFor(() => expect(root.textContent).not.toContain(READER_URL));
    expect(root.textContent).not.toContain(INVITE_URL);
    expect(server.calls).toContainEqual({
      method: "POST",
      path: "/api/sessions/sitzung-1/close",
      body: undefined,
    });
    expect(sessionStorage.length).toBe(0);
    // Danach lässt sich wieder eine Sitzung starten.
    expect(buttonByText(root, "Sitzung starten")).not.toBeNull();
  });

  test("scheitert das Beenden, bleiben die Links stehen", async () => {
    installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung starten")).not.toBeNull());
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung beenden")).not.toBeNull());

    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 500 }))));
    click(buttonByText(root, "Sitzung beenden"));

    await vi.waitFor(() => expect(root.querySelector(".error")).not.toBeNull());
    expect(root.textContent).toContain(READER_URL);
    expect(sessionStorage.length).toBe(1);
  });

  test("Teilen nutzt navigator.share, wo es das gibt", async () => {
    installServer([book("b1", "Der Mond", 3)], true);
    const share = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung starten")).not.toBeNull());
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(root.querySelector('[data-link="invite"]')).not.toBeNull());

    click(buttonByText(root.querySelector<HTMLElement>('[data-link="invite"]')!, "Teilen"));

    await vi.waitFor(() => expect(share).toHaveBeenCalledWith({ url: INVITE_URL }));
  });

  test("ohne navigator.share wird in die Zwischenablage kopiert", async () => {
    installServer([book("b1", "Der Mond", 3)], true);
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung starten")).not.toBeNull());
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(root.querySelector('[data-link="reader"]')).not.toBeNull());

    const row = root.querySelector<HTMLElement>('[data-link="reader"]')!;
    click(buttonByText(row, "Teilen"));

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(READER_URL));
    await vi.waitFor(() => expect(row.textContent).toContain("Link kopiert"));
  });
});

describe("Weiche in main.ts", () => {
  test("die Startadresse `/` zeigt die Startseite", async () => {
    installServer([]);
    const root = newRoot();

    route(root, { pathname: "/", hash: "" });

    await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
  });

  test("Adressen anderer Pakete zeigen noch den Platzhalter", () => {
    const root = newRoot();

    route(root, { pathname: "/", hash: "#/import" });
    expect(root.textContent).toBe("read2me");

    route(root, { pathname: "/invite/abc", hash: "" });
    expect(root.textContent).toBe("read2me");
  });
});
