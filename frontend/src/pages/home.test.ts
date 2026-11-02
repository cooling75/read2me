import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CHECK_INTERVAL_MS, LATEST_RELEASE_API, UPDATE_KEY } from "../lib/version";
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
  const server = {
    loggedIn,
    books,
    calls: [] as Call[],
    // Die Anfragen an GitHub (AP-26), mit den Optionen, und was GitHub darauf antwortet.
    github: [] as RequestInit[],
    latest: { status: 404, body: {} as unknown, gate: null as Promise<void> | null },
  };
  const fetchStub = vi.fn((path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    server.calls.push({ method, path, body });
    const json = (status: number, payload: unknown) =>
      Promise.resolve(Response.json(payload, { status }));
    const empty = (status: number) => Promise.resolve(new Response(null, { status }));

    if (path === LATEST_RELEASE_API) {
      server.github.push(init);
      const answer = () => Response.json(server.latest.body, { status: server.latest.status });
      const gate = server.latest.gate ?? Promise.resolve();
      return gate.then(answer);
    }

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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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

/** Wartet, bis Antworten, die schon unterwegs sind, die Seite erreicht haben. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

describe("Version", () => {
  function release(server: ReturnType<typeof installServer>, tag: unknown): void {
    server.latest.status = 200;
    server.latest.body = { tag_name: tag };
  }

  async function shelfOf(root: HTMLElement): Promise<void> {
    await vi.waitFor(() => expect(root.querySelector(".covers")).not.toBeNull());
  }

  function note(root: HTMLElement): string {
    return root.textContent ?? "";
  }

  test("die Anmeldeseite nennt die Version nicht und fragt nicht bei GitHub", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)]);
    release(server, "v1.3.0");
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
    await settle();

    expect(note(root)).not.toContain("1.2.0");
    expect(note(root)).not.toContain("ist erschienen");
    expect(server.github).toHaveLength(0);
  });

  test("nach der Anmeldung steht unter der Buchliste „read2me {version}“", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    installServer([book("b1", "Der Mond", 3)]);
    const root = newRoot();
    mount(root);

    await logIn(root, OWNER_TOKEN);
    await shelfOf(root);

    const line = [...root.querySelectorAll("p.hint")].find(
      (p) => p.textContent === "read2me 1.2.0",
    );
    expect(line).toBeDefined();
    const shelf = root.querySelector(".shelf")!;
    expect(shelf.compareDocumentPosition(line!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(shelf.contains(line!)).toBe(false);
  });

  test("ohne gebaute Version heißt sie dev, und es geht keine Anfrage an GitHub", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v9.0.0");
    const root = newRoot();
    mount(root);

    await shelfOf(root);
    await settle();

    expect(note(root)).toContain("read2me dev");
    expect(note(root)).not.toContain("ist erschienen");
    expect(server.github).toHaveLength(0);
    expect(localStorage.getItem(UPDATE_KEY)).toBeNull();
  });

  test("die Anfrage trägt genau die Optionen aus der SPEC", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v1.2.0");
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(server.github).toHaveLength(1));

    expect(server.github[0]).toEqual({
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/vnd.github+json" },
    });
  });

  test("v1.3.0 bei eigener 1.2.0 zeigt den Hinweis mit Link in einem neuen Tab", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v1.3.0");
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(note(root)).toContain("Version 1.3.0 ist erschienen."));

    const link = buttonByText(root, "Was ist neu?") as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe(
      "https://github.com/cooling75/read2me/releases/tag/v1.3.0",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(note(root)).not.toContain("Hauptversion");
    // Version und Hinweis stehen beieinander, der Hinweis darunter.
    const lines = [...root.querySelectorAll("p.hint")].map((p) => p.textContent);
    expect(lines.slice(-2)).toEqual([
      "read2me 1.2.0",
      "Version 1.3.0 ist erschienen. Was ist neu?",
    ]);
  });

  test("v2.0.0 zeigt zusätzlich den Zusatz zur Hauptversion", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v2.0.0");
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(note(root)).toContain("Version 2.0.0 ist erschienen."));

    expect(note(root)).toContain(
      "Was ist neu? Neue Hauptversion: vor dem Update die Hinweise lesen.",
    );
    expect(buttonByText(root, "Was ist neu?")?.getAttribute("href")).toBe(
      "https://github.com/cooling75/read2me/releases/tag/v2.0.0",
    );
  });

  test.each([
    ["gleiche Version", 200, { tag_name: "v1.2.0" }],
    ["ältere Version", 200, { tag_name: "v1.1.0" }],
    ["tag_name ohne v", 200, { tag_name: "1.3.0" }],
    ["tag_name mit Zusatz", 200, { tag_name: "v1.3.0-rc1" }],
    ["tag_name fehlt", 200, { name: "v1.3.0" }],
    ["404", 404, { message: "Not Found" }],
    ["Limit von GitHub", 403, { tag_name: "v1.3.0" }],
    ["kaputtes JSON", 200, "{nicht json"],
  ])("%s zeigt keinen Hinweis", async (_name, status, body) => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.latest.status = status;
    server.latest.body = body;
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(server.github).toHaveLength(1));
    await settle();

    expect(note(root)).toContain("read2me 1.2.0");
    expect(note(root)).not.toContain("ist erschienen");
    expect(buttonByText(root, "Was ist neu?")).toBeNull();
  });

  test("ein Netzfehler zeigt keinen Hinweis und die Seite bleibt bedienbar", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    installServer([book("b1", "Der Mond", 3)], true);
    const stub = vi.mocked(fetch);
    const before = stub.getMockImplementation()!;
    stub.mockImplementation((path, init) =>
      path === LATEST_RELEASE_API
        ? Promise.reject(new TypeError("Failed to fetch"))
        : before(path, init),
    );
    const root = newRoot();
    mount(root);

    await shelfOf(root);
    await settle();

    expect(note(root)).not.toContain("ist erschienen");
    expect(buttonByText(root, "Sitzung starten")).not.toBeNull();
    expect(stub.mock.calls.filter(([path]) => path === LATEST_RELEASE_API)).toHaveLength(1);
  });

  test.each(["<img src=x onerror=alert(1)>", "v1.3.0<img src=x onerror=alert(1)>"])(
    "ein tag_name mit HTML (%s) erscheint nie als Element",
    async (tag) => {
      vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
      const server = installServer([book("b1", "Der Mond", 3)], true);
      release(server, tag);
      const root = newRoot();
      mount(root);

      await vi.waitFor(() => expect(server.github).toHaveLength(1));
      await settle();

      expect(root.querySelector('img[src="x"]')).toBeNull();
      expect(root.querySelector("[onerror]")).toBeNull();
      expect(note(root)).not.toContain("ist erschienen");
    },
  );

  test("die Prüfung blockiert nichts: Bücher und Sitzung erscheinen vor der Antwort", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v1.3.0");
    let answer!: () => void;
    server.latest.gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(server.github).toHaveLength(1));
    await shelfOf(root);
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(note(root)).toContain(READER_URL));
    expect(note(root)).toContain("read2me 1.2.0");
    expect(note(root)).not.toContain("ist erschienen");

    answer();

    await vi.waitFor(() => expect(note(root)).toContain("Version 1.3.0 ist erschienen."));
    expect(note(root)).toContain(READER_URL);
  });

  test("der Hinweis übersteht die Neuzeichnung der Seite", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v1.3.0");
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(note(root)).toContain("Version 1.3.0 ist erschienen."));

    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(note(root)).toContain(READER_URL));
    click(buttonByText(root, "Sitzung beenden"));
    await vi.waitFor(() => expect(buttonByText(root, "Sitzung starten")).not.toBeNull());

    expect(note(root).match(/Version 1\.3\.0 ist erschienen\./g)).toHaveLength(1);
    expect(server.github).toHaveLength(1);
  });

  test("innerhalb von 24 Stunden keine zweite Anfrage, der Hinweis bleibt", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v1.3.0");
    const first = newRoot();
    mount(first);
    await vi.waitFor(() => expect(note(first)).toContain("Version 1.3.0 ist erschienen."));

    // Der Owner öffnet die Startseite erneut, etwa nach einem Besuch des Editors.
    const second = newRoot();
    mount(second);

    await vi.waitFor(() => expect(note(second)).toContain("Version 1.3.0 ist erschienen."));
    expect(server.github).toHaveLength(1);
  });

  test("nach einem Fehler folgt die nächste Anfrage erst nach 24 Stunden", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    const first = newRoot();
    mount(first);
    await vi.waitFor(() => expect(server.github).toHaveLength(1));
    await settle();

    release(server, "v1.3.0");
    const second = newRoot();
    mount(second);
    await shelfOf(second);
    await settle();
    expect(server.github).toHaveLength(1);
    expect(note(second)).not.toContain("ist erschienen");

    const stored = JSON.parse(localStorage.getItem(UPDATE_KEY)!) as { at: number };
    const aDayAgo = stored.at - CHECK_INTERVAL_MS;
    localStorage.setItem(UPDATE_KEY, JSON.stringify({ at: aDayAgo, found: null }));
    const third = newRoot();
    mount(third);
    await vi.waitFor(() => expect(note(third)).toContain("Version 1.3.0 ist erschienen."));
    expect(server.github).toHaveLength(2);
  });

  test("ohne nutzbares localStorage geht keine Anfrage hinaus, die Version steht da", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    const server = installServer([book("b1", "Der Mond", 3)], true);
    release(server, "v1.3.0");
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("gesperrt", "SecurityError");
    });
    const root = newRoot();
    mount(root);

    await shelfOf(root);
    await settle();

    expect(note(root)).toContain("read2me 1.2.0");
    expect(note(root)).not.toContain("ist erschienen");
    expect(server.github).toHaveLength(0);
  });
});

describe("Weiche in main.ts", () => {
  test("die Startadresse `/` zeigt die Startseite", async () => {
    installServer([]);
    const root = newRoot();

    route(root, { pathname: "/", hash: "" });

    await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
  });

  test("unbekannte Adressen zeigen den Platzhalter", () => {
    const root = newRoot();

    route(root, { pathname: "/unbekannt", hash: "" });
    expect(root.textContent).toBe("read2me");
  });
});
