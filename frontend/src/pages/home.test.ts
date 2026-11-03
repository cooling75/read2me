import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError, login } from "../lib/api";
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
    // Das Einspielen (AP-28): die Anfragen und was der Server darauf antwortet. Bei 201 legt er
    // `created` an und löscht mit `replace` die vorhandenen Bücher; sonst bleibt alles, wie es war.
    imports: [] as { file: FormDataEntryValue | null; replace: FormDataEntryValue | null }[],
    importReply: {
      status: 201,
      /** Der Body einer Fehlerantwort; ein Text geht unverändert hinaus, alles andere als JSON. */
      error: undefined as unknown,
      created: [] as Book[],
      gate: null as Promise<void> | null,
    },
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
    if (method === "POST" && path === "/api/import") {
      const form = init.body as FormData;
      server.imports.push({ file: form.get("file"), replace: form.get("replace") });
      const reply = server.importReply;
      return (reply.gate ?? Promise.resolve()).then(() => {
        if (reply.status !== 201) {
          return typeof reply.error === "string"
            ? new Response(reply.error, { status: reply.status })
            : Response.json(reply.error ?? {}, { status: reply.status });
        }
        const replace = form.get("replace") === "true";
        const removed = replace ? server.books.length : 0;
        server.books = [...(replace ? [] : server.books), ...reply.created];
        return Response.json({ books: reply.created, removed }, { status: 201 });
      });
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

describe("Sicherung", () => {
  const RESTORE_FAILED = "Das Einspielen hat nicht geklappt.";
  const INVALID = "Die Datei ist keine gültige Sicherung von read2me.";

  type Server = ReturnType<typeof installServer>;

  async function backupOf(root: HTMLElement): Promise<HTMLElement> {
    await vi.waitFor(() => expect(root.querySelector("section.backup")).not.toBeNull());
    return root.querySelector<HTMLElement>("section.backup")!;
  }

  function labelled(section: HTMLElement, text: string): HTMLInputElement {
    const label = [...section.querySelectorAll("label")].find((entry) => entry.textContent === text);
    if (label === undefined) {
      throw new Error(`Beschriftung „${text}“ nicht gefunden`);
    }
    return label.control as HTMLInputElement;
  }

  const fileField = (section: HTMLElement) => labelled(section, "Sicherung einspielen");
  const replaceBox = (section: HTMLElement) => labelled(section, "Vorhandene Bücher ersetzen");
  const restoreButton = (section: HTMLElement) =>
    buttonByText(section, "Einspielen") as HTMLButtonElement;
  const statusOf = (section: HTMLElement) => section.querySelector<HTMLElement>('[role="status"]')!;

  /** Wählt eine Datei wie der Browser: `value = ""` leert die Auswahl wieder. */
  function chooseFile(section: HTMLElement, content = "PK-Archiv", name = "meine sicherung.zip"): void {
    const input = fileField(section);
    let current = [new File([content], name, { type: "application/zip" })];
    Object.defineProperty(input, "files", { get: () => current, configurable: true });
    Object.defineProperty(input, "value", {
      get: () => (current.length > 0 ? `C:\\fakepath\\${name}` : ""),
      set: (next: string) => {
        if (next === "") {
          current = [];
        }
      },
      configurable: true,
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /** Öffnet die Startseite angemeldet und wartet auf den Abschnitt. */
  async function open(): Promise<{ root: HTMLElement; section: HTMLElement }> {
    const root = newRoot();
    mount(root);
    return { root, section: await backupOf(root) };
  }

  function booksCalls(server: Server): Call[] {
    return server.calls.filter((call) => call.method === "GET" && call.path === "/api/books");
  }

  test("die Anmeldeseite zeigt den Abschnitt nicht, die Startseite danach schon", async () => {
    installServer([book("b1", "Der Mond", 3)]);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
    expect(root.querySelector(".backup")).toBeNull();
    expect(root.textContent).not.toContain("Sicherung");
    expect(buttonByText(root, "Alle Bücher sichern")).toBeNull();

    await logIn(root, OWNER_TOKEN);
    const section = await backupOf(root);
    expect(section.querySelector("h2")?.textContent).toBe("Sicherung");
  });

  test("nach dem Abmelden ist der Abschnitt wieder weg", async () => {
    installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    await backupOf(root);

    click(buttonByText(root, "Abmelden"));

    await vi.waitFor(() => expect(root.querySelector("form.login")).not.toBeNull());
    expect(root.querySelector(".backup")).toBeNull();
  });

  test("der Abschnitt steht unter der Buchliste und über der Version", async () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    installServer([book("b1", "Der Mond", 3)], true);
    const root = newRoot();
    mount(root);
    const section = await backupOf(root);

    const shelf = root.querySelector(".shelf")!;
    const version = [...root.querySelectorAll("p.hint")].find((p) => p.textContent === "read2me 1.2.0")!;
    expect(shelf.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.compareDocumentPosition(version) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(shelf.contains(section)).toBe(false);
    expect(section.contains(version)).toBe(false);
  });

  test("„Alle Bücher sichern“ ist ein Link auf /api/export mit download; die Seite liest nichts", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    const { section } = await open();

    const link = buttonByText(section, "Alle Bücher sichern") as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/api/export");
    expect(link.hasAttribute("download")).toBe(true);
    expect(link.classList.contains("btn")).toBe(true);
    await settle();
    expect(server.calls.some((call) => call.path.includes("export"))).toBe(false);
  });

  test("Datei und Haken sind beschriftet; der Haken ist nicht gewählt", async () => {
    installServer([book("b1", "Der Mond", 3)], true);
    const { section } = await open();

    expect(fileField(section).type).toBe("file");
    expect(fileField(section).getAttribute("accept")).toBe(".zip,application/zip");
    expect(replaceBox(section).type).toBe("checkbox");
    expect(replaceBox(section).checked).toBe(false);
  });

  test("„Einspielen“ ist ohne Datei gesperrt und schickt nichts", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    const { section } = await open();

    expect(restoreButton(section).disabled).toBe(true);
    click(restoreButton(section));

    expect(server.imports).toHaveLength(0);
    chooseFile(section);
    expect(restoreButton(section).disabled).toBe(false);
  });

  test("mit Datei schickt „Einspielen“ `file` und `replace=false`, ohne Rückfrage", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    const { section } = await open();
    chooseFile(section, "PK-Archiv");

    click(restoreButton(section));

    await vi.waitFor(() => expect(server.imports).toHaveLength(1));
    const [sent] = server.imports;
    expect(sent.replace).toBe("false");
    const file = sent.file as File;
    expect(file.size).toBe("PK-Archiv".length);
    expect(file.type).toBe("application/zip");
    // Der Name der Originaldatei geht nicht an den Server.
    expect(file.name).toBe("read2me.zip");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(server.calls).toContainEqual({ method: "POST", path: "/api/import", body: undefined });
  });

  test("mit Haken fragt die Seite mit der Zahl der Bücher; bei „Abbrechen“ geht nichts hinaus", async () => {
    const server = installServer([book("b1", "Der Mond", 3), book("b2", "Die Sonne", 1)], true);
    const { section } = await open();
    chooseFile(section);
    replaceBox(section).click();

    vi.mocked(window.confirm).mockReturnValueOnce(false);
    click(restoreButton(section));

    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledWith(
      "Alle 2 Bücher werden gelöscht und durch die Sicherung ersetzt. " +
        "Laufende Sitzungen enden. Fortfahren?",
    );
    await settle();
    expect(server.imports).toHaveLength(0);
    // Nichts ist gesperrt, nichts gemeldet; Datei und Haken bleiben.
    expect(fileField(section).disabled).toBe(false);
    expect(replaceBox(section).disabled).toBe(false);
    expect(replaceBox(section).checked).toBe(true);
    expect(restoreButton(section).disabled).toBe(false);
    expect(statusOf(section).textContent).toBe("");
  });

  test("mit Haken und „OK“ schickt die Seite `replace=true`", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    const { section } = await open();
    chooseFile(section);
    replaceBox(section).click();

    click(restoreButton(section));

    await vi.waitFor(() => expect(server.imports).toHaveLength(1));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(server.imports[0].replace).toBe("true");
  });

  test("die Rückfrage zählt die Bücher der Liste nach einem Löschen neu", async () => {
    installServer([book("b1", "Der Mond", 3), book("b2", "Die Sonne", 1)], true);
    const { root, section } = await open();
    chooseFile(section);
    replaceBox(section).click();

    click(buttonByText(root.querySelectorAll<HTMLElement>(".cover")[0], "Löschen"));
    await vi.waitFor(() => expect(root.querySelectorAll(".cover")).toHaveLength(1));
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    click(restoreButton(section));

    expect(window.confirm).toHaveBeenLastCalledWith(
      "Das vorhandene Buch wird gelöscht und durch die Sicherung ersetzt. " +
        "Laufende Sitzungen enden. Fortfahren?",
    );
  });

  test("ohne vorhandene Bücher fragt das Ersetzen nicht und schickt replace=true", async () => {
    const server = installServer([], true);
    const { section } = await open();
    chooseFile(section);
    replaceBox(section).click();

    click(restoreButton(section));

    await vi.waitFor(() => expect(server.imports).toHaveLength(1));
    expect(window.confirm).not.toHaveBeenCalled();
    expect(server.imports[0].replace).toBe("true");
  });

  test("während des Einspielens sind Datei, Haken und Knopf gesperrt, und der Status steht da", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    let answer!: () => void;
    server.importReply.gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { section } = await open();
    chooseFile(section);

    click(restoreButton(section));

    await vi.waitFor(() => expect(server.imports).toHaveLength(1));
    expect(fileField(section).disabled).toBe(true);
    expect(replaceBox(section).disabled).toBe(true);
    expect(restoreButton(section).disabled).toBe(true);
    expect(statusOf(section).textContent).toBe("Wird eingespielt …");
    // Ein weiterer Tipp schickt nichts.
    click(restoreButton(section));
    expect(server.imports).toHaveLength(1);

    answer();

    await vi.waitFor(() => expect(fileField(section).disabled).toBe(false));
    expect(replaceBox(section).disabled).toBe(false);
  });

  test("ein neu gezeichnetes Regal lässt das laufende Einspielen gesperrt", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    let answer!: () => void;
    server.importReply.gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { root, section } = await open();
    chooseFile(section);
    click(restoreButton(section));
    await vi.waitFor(() => expect(server.imports).toHaveLength(1));

    // Sitzung starten zeichnet die Seite neu.
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(root.textContent).toContain(READER_URL));

    expect(root.querySelector("section.backup")).toBe(section);
    expect(restoreButton(section).disabled).toBe(true);
    expect(fileField(section).disabled).toBe(true);
    expect(statusOf(section).textContent).toBe("Wird eingespielt …");
    answer();
    await vi.waitFor(() => expect(fileField(section).disabled).toBe(false));
  });

  test("nach Erfolg ist die Buchliste neu geladen, die Meldung nennt die Zahl", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu A", 2), book("n2", "Neu B", 1)];
    const { root, section } = await open();
    chooseFile(section);

    click(restoreButton(section));

    await vi.waitFor(() => expect(root.textContent).toContain("Neu B"));
    expect(root.textContent).toContain("Der Mond");
    expect(root.textContent).toContain("Neu A");
    expect(booksCalls(server)).toHaveLength(2);
    const order = server.calls.map((call) => `${call.method} ${call.path}`);
    expect(order.lastIndexOf("GET /api/books")).toBeGreaterThan(order.indexOf("POST /api/import"));
    expect(statusOf(section).textContent).toBe("2 Bücher eingespielt.");
    expect(statusOf(section).classList.contains("error")).toBe(false);
    // Dieselbe Meldung steht im Abschnitt, der nach dem Neuladen auf der Seite ist.
    expect(root.querySelector("section.backup")).toBe(section);
  });

  test("ein einzelnes Buch heißt „1 Buch eingespielt.“, ohne Haken ohne Zahl gelöschter", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    const { section } = await open();
    chooseFile(section);

    click(restoreButton(section));

    await vi.waitFor(() => expect(statusOf(section).textContent).toBe("1 Buch eingespielt."));
  });

  test("nach Erfolg sind Datei und Haken zurückgesetzt, die Bedienelemente frei", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    const { section } = await open();
    chooseFile(section);
    replaceBox(section).click();

    click(restoreButton(section));

    await vi.waitFor(() => expect(fileField(section).disabled).toBe(false));
    expect(replaceBox(section).disabled).toBe(false);
    expect(replaceBox(section).checked).toBe(false);
    // Ohne gewählte Datei ist „Einspielen“ wieder gesperrt: kein zweites Einspielen aus Versehen.
    expect(fileField(section).value).toBe("");
    expect(restoreButton(section).disabled).toBe(true);
  });

  test("mit Haken nennt die Meldung die gelöschten, und die gemerkte Sitzung ist vergessen", async () => {
    const server = installServer([book("b1", "Der Mond", 3), book("b2", "Die Sonne", 1)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    const { root, section } = await open();
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(root.textContent).toContain(READER_URL));
    expect(sessionStorage.length).toBe(1);
    chooseFile(section);
    replaceBox(section).click();

    click(restoreButton(section));

    await vi.waitFor(() =>
      expect(statusOf(section).textContent).toBe("1 Buch eingespielt. 2 vorhandene gelöscht."),
    );
    expect(sessionStorage.length).toBe(0);
    expect(root.querySelector(".session")).toBeNull();
    expect(root.textContent).not.toContain(READER_URL);
    expect(root.textContent).not.toContain("Der Mond");
    expect(root.querySelectorAll(".cover")).toHaveLength(1);
    // Ohne Sitzung lässt sich wieder eine starten.
    expect(buttonByText(root, "Sitzung starten")).not.toBeNull();
  });

  test("ohne Haken bleibt die gemerkte Sitzung", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.created = [book("n1", "Neu", 2)];
    const { root, section } = await open();
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(root.textContent).toContain(READER_URL));
    chooseFile(section);

    click(restoreButton(section));

    await vi.waitFor(() => expect(root.textContent).toContain("Neu"));
    expect(sessionStorage.length).toBe(1);
    expect(root.textContent).toContain(READER_URL);
  });

  test("ein Buchtitel mit HTML aus der Sicherung erscheint als Text", async () => {
    const server = installServer([], true);
    server.importReply.created = [book("n1", "<img src=x onerror=alert(1)>", 2)];
    const { root, section } = await open();
    chooseFile(section);

    click(restoreButton(section));

    await vi.waitFor(() => expect(root.querySelector(".cover strong")).not.toBeNull());
    expect(root.querySelector(".cover strong")?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(root.querySelector('img[src="x"]')).toBeNull();
    expect(root.querySelector("[onerror]")).toBeNull();
  });

  const listMessage = {
    type: "value_error",
    loc: ["body", "file"],
    input: null,
  };

  test.each([
    ["413", 413, { detail: "Request Entity Too Large" }, "Die Sicherung ist zu groß."],
    [
      "422 mit Liste",
      422,
      { detail: [{ ...listMessage, msg: "Buch 2: Kein lesbares Bild" }] },
      `${INVALID} Buch 2: Kein lesbares Bild`,
    ],
    [
      "422 mit mehreren Meldungen",
      422,
      { detail: [{ ...listMessage, msg: "Buch 1: A" }, { ...listMessage, msg: "Buch 2: B" }] },
      `${INVALID} Buch 1: A; Buch 2: B`,
    ],
    ["422 mit Text", 422, { detail: "Nur ein Text" }, `${INVALID} Nur ein Text`],
    ["422 ohne Meldung", 422, {}, INVALID],
    ["422 ohne lesbaren Body", 422, "{kaputt", INVALID],
    ["500", 500, {}, RESTORE_FAILED],
    ["404 (nicht angemeldet)", 404, { detail: "Not Found" }, RESTORE_FAILED],
  ])("%s zeigt ihre Meldung, nichts ist geändert und die Bedienelemente sind frei", async (_name, status, error, message) => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.status = status;
    server.importReply.error = error;
    const { root, section } = await open();
    click(buttonByText(root, "Sitzung starten"));
    await vi.waitFor(() => expect(root.textContent).toContain(READER_URL));
    chooseFile(section);
    replaceBox(section).click();

    click(restoreButton(section));

    await vi.waitFor(() => expect(statusOf(section).textContent).toBe(message));
    expect(statusOf(section).classList.contains("error")).toBe(true);
    await vi.waitFor(() => expect(fileField(section).disabled).toBe(false));
    expect(replaceBox(section).disabled).toBe(false);
    expect(restoreButton(section).disabled).toBe(false);
    // Die Datei bleibt gewählt, damit sich der Versuch wiederholen lässt.
    expect(fileField(section).value).not.toBe("");
    // Nichts ist geändert: Bücher, Liste und Sitzung stehen wie vorher.
    expect(server.books.map((entry) => entry.id)).toEqual(["b1"]);
    expect(booksCalls(server)).toHaveLength(1);
    expect(sessionStorage.length).toBe(1);
    expect(root.textContent).toContain(READER_URL);
  });

  test("ein Netzfehler meldet „nicht geklappt“ und gibt die Bedienelemente frei", async () => {
    installServer([book("b1", "Der Mond", 3)], true);
    const { section } = await open();
    const stub = vi.mocked(fetch);
    const before = stub.getMockImplementation()!;
    stub.mockImplementation((path, init) =>
      path === "/api/import" ? Promise.reject(new TypeError("Failed to fetch")) : before(path, init),
    );
    chooseFile(section);

    click(restoreButton(section));

    await vi.waitFor(() => expect(statusOf(section).textContent).toBe(RESTORE_FAILED));
    expect(fileField(section).disabled).toBe(false);
    expect(restoreButton(section).disabled).toBe(false);
  });

  test("nach einem Fehler gelingt der zweite Versuch, die Fehlermeldung ist dann weg", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.status = 422;
    server.importReply.error = { detail: "Nur ein Text" };
    const { section } = await open();
    chooseFile(section);
    click(restoreButton(section));
    await vi.waitFor(() => expect(statusOf(section).classList.contains("error")).toBe(true));

    server.importReply.status = 201;
    server.importReply.created = [book("n1", "Neu", 2)];
    click(restoreButton(section));

    await vi.waitFor(() => expect(statusOf(section).textContent).toBe("1 Buch eingespielt."));
    expect(statusOf(section).classList.contains("error")).toBe(false);
    expect(server.imports).toHaveLength(2);
  });

  test("eine Meldung des Servers mit HTML erscheint als Text", async () => {
    const server = installServer([book("b1", "Der Mond", 3)], true);
    server.importReply.status = 422;
    server.importReply.error = { detail: [{ msg: "<img src=x onerror=alert(1)>" }] };
    const { root, section } = await open();
    chooseFile(section);

    click(restoreButton(section));

    await vi.waitFor(() =>
      expect(statusOf(section).textContent).toBe(`${INVALID} <img src=x onerror=alert(1)>`),
    );
    expect(root.querySelector('img[src="x"]')).toBeNull();
    expect(root.querySelector("[onerror]")).toBeNull();
  });

  test("ApiError hat standardmäßig keine Meldung; andere Aufrufe lesen keine", async () => {
    expect(new ApiError(404).detail).toBe("");
    expect(new ApiError(422, "Text").detail).toBe("Text");

    // Eine Anmeldung, die mit 422 scheitert, trägt keine Meldung: Nur das Einspielen liest sie.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ detail: "Geheim" }, { status: 422 }))),
    );
    await expect(login("x")).rejects.toMatchObject({ status: 422, detail: "" });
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
