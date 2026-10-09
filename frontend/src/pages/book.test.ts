import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { route } from "../main";
import { bookIdFromHash, mount } from "./book";

interface Page {
  id: string;
  book_id: string;
  index: number;
  width: number;
  height: number;
  text: string | null;
  question: string | null;
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function page(index: number, text: string | null, question: string | null): Page {
  return { id: `p${index}`, book_id: "b1", index, width: 1080, height: 810, text, question };
}

/** Ein winziger Ersatz für das Backend: ein Buch, dessen Seiten sich ändern lassen. */
function installServer(pages: Page[], loggedIn = true) {
  const server = {
    pages,
    loggedIn,
    failPatch: false,
    /** Erkannter Text je Seiten-ID; fehlt der Eintrag, antwortet der Server mit 503. */
    ocr: {} as Record<string, string>,
    ocrRunning: 0,
    ocrPeak: 0,
    calls: [] as Call[],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      server.calls.push({ method, path, body });
      const json = (status: number, payload: unknown) =>
        Promise.resolve(Response.json(payload, { status }));

      if (!server.loggedIn) {
        return json(404, { detail: "Not Found" });
      }
      if (method === "GET" && path === "/api/books/b1") {
        return json(200, {
          id: "b1",
          title: "Der Mond",
          page_count: server.pages.length,
          created_at: "2026-10-08T19:30:00Z",
          pages: server.pages,
        });
      }
      const ocrTarget = /^\/api\/pages\/(.+)\/ocr$/.exec(path);
      if (method === "POST" && ocrTarget !== null) {
        const recognized = server.ocr[ocrTarget[1]];
        server.ocrRunning += 1;
        server.ocrPeak = Math.max(server.ocrPeak, server.ocrRunning);
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            server.ocrRunning -= 1;
            resolve(recognized === undefined ? Response.json({}, { status: 503 }) : Response.json({ text: recognized }));
          }, 5);
        });
      }
      const target = /^\/api\/pages\/(.+)$/.exec(path);
      if (method === "PATCH" && target !== null) {
        if (server.failPatch) {
          return json(500, {});
        }
        const stored = server.pages.find((entry) => entry.id === target[1])!;
        Object.assign(stored, body);
        return json(200, stored);
      }
      return json(404, { detail: "Not Found" });
    }),
  );
  return server;
}

function newRoot(): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
}

function field(root: HTMLElement, pageIndex: number, name: "text" | "question"): HTMLTextAreaElement {
  return root.querySelectorAll<HTMLFormElement>("form.page-card")[pageIndex].elements.namedItem(
    name,
  ) as HTMLTextAreaElement;
}

function save(root: HTMLElement, pageIndex: number): void {
  root.querySelectorAll<HTMLFormElement>("form.page-card")[pageIndex].requestSubmit();
}

beforeEach(() => {
  window.location.hash = "#/books/b1";
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
  document.body.replaceChildren();
});

describe("Texte und Fragen", () => {
  test("zeigt je Seite das Bild in 480 Pixeln und beide Felder", async () => {
    installServer([page(0, "Es war einmal.", "Wo ist der Mond?"), page(1, null, null)]);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelectorAll("form.page-card")).toHaveLength(2));
    expect(root.querySelector("h1")?.textContent).toBe("Der Mond");
    const images = root.querySelectorAll("img");
    expect(images[0].getAttribute("src")).toBe("/media/books/b1/0_480.webp");
    expect(images[1].getAttribute("src")).toBe("/media/books/b1/1_480.webp");
    expect(field(root, 0, "text").value).toBe("Es war einmal.");
    expect(field(root, 0, "question").value).toBe("Wo ist der Mond?");
    expect(field(root, 1, "text").value).toBe("");
    expect(field(root, 1, "question").value).toBe("");
  });

  test("jedes Feld hat eine Beschriftung", async () => {
    installServer([page(0, null, null)]);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector("form.page-card")).not.toBeNull());

    for (const name of ["text", "question"] as const) {
      const textarea = field(root, 0, name);
      expect(root.querySelector(`label[for="${textarea.id}"]`)).not.toBeNull();
    }
  });

  test("ein geänderter Vorlesetext ist nach dem Neuladen noch da", async () => {
    const server = installServer([page(0, "Alt", "Frage")]);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector("form.page-card")).not.toBeNull());

    field(root, 0, "text").value = "Neu geschrieben";
    save(root, 0);

    await vi.waitFor(() => expect(root.querySelector(".page-card [role=status]")?.textContent).toBe("Gespeichert"));
    expect(server.calls).toContainEqual({
      method: "PATCH",
      path: "/api/pages/p0",
      body: { text: "Neu geschrieben", question: "Frage" },
    });

    const reloaded = newRoot();
    mount(reloaded);
    await vi.waitFor(() => expect(reloaded.querySelector("form.page-card")).not.toBeNull());
    expect(field(reloaded, 0, "text").value).toBe("Neu geschrieben");
  });

  test("ein geleertes Feld wird als null gespeichert", async () => {
    const server = installServer([page(0, "Text", "Frage")]);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector("form.page-card")).not.toBeNull());

    field(root, 0, "text").value = "";
    field(root, 0, "question").value = "   ";
    save(root, 0);

    await vi.waitFor(() => expect(root.querySelector(".page-card [role=status]")?.textContent).toBe("Gespeichert"));
    expect(server.calls).toContainEqual({
      method: "PATCH",
      path: "/api/pages/p0",
      body: { text: null, question: null },
    });
    expect(server.pages[0].text).toBeNull();
  });

  test("scheitert das Speichern, steht das in einer Meldung und der Text bleibt im Feld", async () => {
    const server = installServer([page(0, "Alt", null)]);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector("form.page-card")).not.toBeNull());

    server.failPatch = true;
    field(root, 0, "text").value = "Neu";
    save(root, 0);

    await vi.waitFor(() => expect(root.querySelector(".page-card .error")).not.toBeNull());
    expect(field(root, 0, "text").value).toBe("Neu");
    expect(root.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(false);
  });

  test("ein Buch ohne Seiten sagt das", async () => {
    installServer([]);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.textContent).toContain("noch keine Seiten"));
    expect(root.querySelector("form")).toBeNull();
  });

  test("ohne Anmeldung oder bei fremdem Buch gibt es eine Meldung und den Weg zurück", async () => {
    installServer([page(0, null, null)], false);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelector(".error")).not.toBeNull());
    expect(root.querySelector("form")).toBeNull();
    expect(root.querySelector("a")?.getAttribute("href")).toBe("#/");
  });
});

function button(root: HTMLElement, label: string, scope: ParentNode = root): HTMLButtonElement {
  const found = [...scope.querySelectorAll("button")].find((entry) => entry.textContent === label);
  if (found === undefined) {
    throw new Error(`Knopf nicht gefunden: ${label}`);
  }
  return found;
}

function card(root: HTMLElement, pageIndex: number): HTMLFormElement {
  return root.querySelectorAll<HTMLFormElement>("form.page-card")[pageIndex];
}

function cardStatus(root: HTMLElement, pageIndex: number): string {
  return card(root, pageIndex).querySelector("[role=status]")?.textContent ?? "";
}

async function mounted(pages: Page[]) {
  const server = installServer(pages);
  const root = newRoot();
  mount(root);
  await vi.waitFor(() => expect(root.querySelector("form.page-card")).not.toBeNull());
  return { server, root };
}

const ocrCalls = (server: { calls: Call[] }) =>
  server.calls.filter((call) => call.method === "POST").map((call) => call.path);
const patchCalls = (server: { calls: Call[] }) => server.calls.filter((call) => call.method === "PATCH");

describe("Text erkennen", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("füllt das Feld, sperrt den Knopf während der Erkennung und speichert nicht", async () => {
    const { server, root } = await mounted([page(0, null, "Frage?")]);
    server.ocr.p0 = "Erkannter Text.";

    const recognize = button(root, "Text erkennen", card(root, 0));
    recognize.click();
    expect(recognize.disabled).toBe(true);
    expect(recognize.textContent).toBe("Erkenne …");

    await vi.waitFor(() => expect(field(root, 0, "text").value).toBe("Erkannter Text."));
    expect(recognize.disabled).toBe(false);
    expect(recognize.textContent).toBe("Text erkennen");
    expect(ocrCalls(server)).toEqual(["/api/pages/p0/ocr"]);
    expect(patchCalls(server)).toEqual([]);
    expect(server.pages[0].text).toBeNull();
  });

  test("steht schon Text im Feld, fragt die Seite vorher; bei „Nein“ bleibt alles", async () => {
    const { server, root } = await mounted([page(0, "Mein Text", null)]);
    server.ocr.p0 = "Erkannter Text.";
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    button(root, "Text erkennen", card(root, 0)).click();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(ocrCalls(server)).toEqual([]);
    expect(field(root, 0, "text").value).toBe("Mein Text");
  });

  test("bei „Ja“ ersetzt der erkannte Text den vorhandenen", async () => {
    const { server, root } = await mounted([page(0, "Mein Text", null)]);
    server.ocr.p0 = "Erkannter Text.";
    vi.spyOn(window, "confirm").mockReturnValue(true);

    button(root, "Text erkennen", card(root, 0)).click();

    await vi.waitFor(() => expect(field(root, 0, "text").value).toBe("Erkannter Text."));
    expect(patchCalls(server)).toEqual([]);
  });

  test("ein leeres Feld fragt nicht", async () => {
    const { server, root } = await mounted([page(0, null, null)]);
    server.ocr.p0 = "Text";
    const confirm = vi.spyOn(window, "confirm");

    button(root, "Text erkennen", card(root, 0)).click();

    await vi.waitFor(() => expect(field(root, 0, "text").value).toBe("Text"));
    expect(confirm).not.toHaveBeenCalled();
  });

  test("ein leeres Ergebnis meldet „Kein Text gefunden.“ und lässt das Feld", async () => {
    const { server, root } = await mounted([page(0, "Alt", null)]);
    server.ocr.p0 = "";
    vi.spyOn(window, "confirm").mockReturnValue(true);

    button(root, "Text erkennen", card(root, 0)).click();

    await vi.waitFor(() => expect(cardStatus(root, 0)).toBe("Kein Text gefunden."));
    expect(field(root, 0, "text").value).toBe("Alt");
  });

  test("ein Fehlschlag meldet das und gibt den Knopf frei", async () => {
    const { root } = await mounted([page(0, null, null)]);

    const recognize = button(root, "Text erkennen", card(root, 0));
    recognize.click();

    await vi.waitFor(() =>
      expect(card(root, 0).querySelector(".error")?.textContent).toBe(
        "Die Texterkennung hat nicht geklappt.",
      ),
    );
    expect(recognize.disabled).toBe(false);
    expect(field(root, 0, "text").value).toBe("");
  });
});

describe("Alle leeren Seiten erkennen", () => {
  test("nimmt nur leere Seiten, nacheinander, speichert mit der gespeicherten Frage", async () => {
    const { server, root } = await mounted([
      page(0, null, "Frage 0?"),
      page(1, "Hat Text", "Frage 1?"),
      page(2, null, null),
      page(3, null, "Frage 3?"),
    ]);
    server.ocr = { p0: "Text 0", p1: "darf nicht", p2: "", p3: "Text 3" };
    // Eine getippte, aber ungespeicherte Seite gilt nicht als leer.
    field(root, 3, "text").value = "getippt";

    button(root, "Alle leeren Seiten erkennen").click();
    await vi.waitFor(() => expect(root.querySelector(".bulk [role=status]")?.textContent).toContain("erkannt"));

    expect(ocrCalls(server)).toEqual(["/api/pages/p0/ocr", "/api/pages/p2/ocr"]);
    expect(server.ocrPeak).toBe(1);
    expect(patchCalls(server)).toEqual([
      { method: "PATCH", path: "/api/pages/p0", body: { text: "Text 0", question: "Frage 0?" } },
    ]);
    expect(field(root, 0, "text").value).toBe("Text 0");
    expect(field(root, 1, "text").value).toBe("Hat Text");
    expect(field(root, 3, "text").value).toBe("getippt");
    expect(root.querySelector(".bulk [role=status]")?.textContent).toBe(
      "1 Seite erkannt, 1 ohne Text, 0 fehlgeschlagen.",
    );
  });

  test("zeigt den Fortschritt, bricht bei einem Fehlschlag nicht ab und fasst zusammen", async () => {
    const { server, root } = await mounted([page(0, null, null), page(1, null, null), page(2, null, null)]);
    server.ocr = { p0: "Eins", p2: "Drei" }; // p1 antwortet mit 503
    const progress: string[] = [];
    const status = root.querySelector(".bulk [role=status]")!;
    new MutationObserver(() => progress.push(status.textContent ?? "")).observe(status, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    button(root, "Alle leeren Seiten erkennen").click();
    await vi.waitFor(() => expect(status.textContent).toContain("fehlgeschlagen"));

    expect(progress).toContain("Seite 1 von 3");
    expect(progress).toContain("Seite 2 von 3");
    expect(progress).toContain("Seite 3 von 3");
    expect(status.textContent).toBe("2 Seiten erkannt, 0 ohne Text, 1 fehlgeschlagen.");
    expect(server.pages.map((entry) => entry.text)).toEqual(["Eins", null, "Drei"]);
  });

  test("„Abbrechen“ hält nach der laufenden Seite an", async () => {
    const { server, root } = await mounted([page(0, null, null), page(1, null, null), page(2, null, null)]);
    server.ocr = { p0: "Eins", p1: "Zwei", p2: "Drei" };

    button(root, "Alle leeren Seiten erkennen").click();
    button(root, "Abbrechen").click();
    const status = root.querySelector(".bulk [role=status]")!;
    await vi.waitFor(() => expect(status.textContent).toContain("Abgebrochen"));

    expect(ocrCalls(server)).toEqual(["/api/pages/p0/ocr"]);
    expect(status.textContent).toBe("Abgebrochen. 1 Seite erkannt, 0 ohne Text, 0 fehlgeschlagen.");
    expect(server.pages.map((entry) => entry.text)).toEqual(["Eins", null, null]);
    expect(button(root, "Alle leeren Seiten erkennen").disabled).toBe(false);
  });

  test("ohne leere Seiten passiert nichts außer einer Meldung", async () => {
    const { server, root } = await mounted([page(0, "Text", null)]);

    button(root, "Alle leeren Seiten erkennen").click();

    await vi.waitFor(() => expect(root.querySelector(".bulk [role=status]")?.textContent).toBe("Keine leeren Seiten."));
    expect(ocrCalls(server)).toEqual([]);
  });
});

describe("Adresse", () => {
  test("bookIdFromHash liest die Buch-ID aus `#/books/{book_id}`", () => {
    expect(bookIdFromHash("#/books/b1")).toBe("b1");
    expect(bookIdFromHash("#/books/")).toBeNull();
    expect(bookIdFromHash("#/books/b1/x")).toBeNull();
    expect(bookIdFromHash("#/import")).toBeNull();
    expect(bookIdFromHash("")).toBeNull();
    expect(bookIdFromHash("#/books/%E0%A4%A")).toBeNull();
  });

  test("die Weiche in main.ts führt `/#/books/{book_id}` zu dieser Seite", async () => {
    installServer([page(0, "Es war einmal.", null)]);
    const root = newRoot();

    route(root, { pathname: "/", hash: "#/books/b1" });

    await vi.waitFor(() => expect(root.querySelector("form.page-card")).not.toBeNull());
  });
});
