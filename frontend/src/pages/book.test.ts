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
function installServer(pages: Page[], loggedIn = true, title = "Der Mond") {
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
          title,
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

describe("Kopfzeilen entfernen", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const bookPages = () => [
    page(0, "Der kleine Drache 1\nEs war einmal.", "Frage 0?"),
    page(1, "Der Mond\nText eins.\n2 · DER KLEINE DRACHE", "Frage 1?"),
    page(2, "der kleine drache\nText zwei.\n\nDer Mond", null),
    page(3, "Ein Reim\nMitte\nDer Mond", "Frage 3?"),
  ];

  test("ohne Fund meldet die Seite das und schickt nichts", async () => {
    const { server, root } = await mounted([page(0, "A", null), page(1, "B", null)]);
    const confirm = vi.spyOn(window, "confirm");

    button(root, "Kopfzeilen entfernen").click();

    await vi.waitFor(() =>
      expect(root.querySelector(".bulk [role=status]")?.textContent).toBe("Keine Kopfzeilen gefunden."),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(patchCalls(server)).toEqual([]);
  });

  test("fragt je Kopfzeile in der Reihenfolge der Suche; ohne Bestätigung geht kein PATCH hinaus", async () => {
    const { server, root } = await mounted(bookPages());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    button(root, "Kopfzeilen entfernen").click();

    await vi.waitFor(() =>
      expect(root.querySelector(".bulk [role=status]")?.textContent).toBe("Nichts entfernt."),
    );
    expect(confirm.mock.calls.map(([message]) => message)).toEqual([
      "„Der kleine Drache 1“ steht auf 3 Seiten am Anfang oder Ende. Überall entfernen?",
      "„Der Mond“ steht auf 3 Seiten am Anfang oder Ende. Überall entfernen?",
    ]);
    expect(patchCalls(server)).toEqual([]);
    expect(field(root, 0, "text").value).toBe("Der kleine Drache 1\nEs war einmal.");
  });

  test("mit Bestätigung laufen die PATCH nacheinander, die Frage bleibt, die Felder zeigen den gespeicherten Text", async () => {
    const { server, root } = await mounted(bookPages());
    // Nur die erste Kopfzeile wird bestätigt.
    vi.spyOn(window, "confirm").mockReturnValueOnce(true).mockReturnValueOnce(false);
    let running = 0;
    let peak = 0;
    const inner = window.fetch as unknown as (path: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
      running += 1;
      peak = Math.max(peak, running);
      return new Promise<Response>((resolve) => {
        setTimeout(() => {
          running -= 1;
          resolve(inner(path, init));
        }, 5);
      });
    });

    button(root, "Kopfzeilen entfernen").click();
    await vi.waitFor(() =>
      expect(root.querySelector(".bulk [role=status]")?.textContent).toBe("Auf 3 Seiten entfernt."),
    );

    expect(peak).toBe(1);
    expect(patchCalls(server)).toEqual([
      { method: "PATCH", path: "/api/pages/p0", body: { text: "Es war einmal.", question: "Frage 0?" } },
      { method: "PATCH", path: "/api/pages/p1", body: { text: "Der Mond\nText eins.", question: "Frage 1?" } },
      { method: "PATCH", path: "/api/pages/p2", body: { text: "Text zwei.\n\nDer Mond", question: null } },
    ]);
    expect(field(root, 0, "text").value).toBe("Es war einmal.");
    expect(field(root, 1, "text").value).toBe("Der Mond\nText eins.");
    expect(field(root, 2, "text").value).toBe("Text zwei.\n\nDer Mond");
    expect(field(root, 3, "text").value).toBe("Ein Reim\nMitte\nDer Mond");
    expect(field(root, 0, "question").value).toBe("Frage 0?");
  });

  test("bleibt nichts übrig, wird null gespeichert", async () => {
    const { server, root } = await mounted([
      page(0, "Titel", "F?"),
      page(1, "Titel 2\n", null),
      page(2, "Titel", null),
    ]);
    vi.spyOn(window, "confirm").mockReturnValue(true);

    button(root, "Kopfzeilen entfernen").click();
    await vi.waitFor(() =>
      expect(root.querySelector(".bulk [role=status]")?.textContent).toBe("Auf 3 Seiten entfernt."),
    );

    expect(patchCalls(server)[0].body).toEqual({ text: null, question: "F?" });
    expect(server.pages.map((entry) => entry.text)).toEqual([null, null, null]);
    expect(field(root, 0, "text").value).toBe("");
  });

  test("Seiten mit ungespeicherten Änderungen bleiben unberührt und stehen in der Zusammenfassung", async () => {
    const { server, root } = await mounted(bookPages());
    vi.spyOn(window, "confirm").mockReturnValue(true);
    field(root, 1, "text").value = "Der Mond\nText eins.\n2 · DER KLEINE DRACHE getippt";
    field(root, 2, "text").value = "";

    button(root, "Kopfzeilen entfernen").click();
    await vi.waitFor(() => expect(root.querySelector(".bulk [role=status]")?.textContent).toContain("übersprungen"));

    expect(patchCalls(server).map((call) => call.path)).toEqual(["/api/pages/p0", "/api/pages/p3"]);
    expect(field(root, 1, "text").value).toBe("Der Mond\nText eins.\n2 · DER KLEINE DRACHE getippt");
    expect(field(root, 2, "text").value).toBe("");
    expect(root.querySelector(".bulk [role=status]")?.textContent).toBe(
      "Auf 2 Seiten entfernt, 2 mit ungespeicherten Änderungen übersprungen.",
    );
  });

  test("ein Fehlschlag bricht den Lauf nicht ab und steht in der Zusammenfassung", async () => {
    const { server, root } = await mounted(bookPages());
    vi.spyOn(window, "confirm").mockReturnValue(true);
    server.failPatch = true;

    button(root, "Kopfzeilen entfernen").click();
    await vi.waitFor(() => expect(root.querySelector(".bulk [role=status]")?.textContent).toContain("fehlgeschlagen"));

    expect(patchCalls(server)).toHaveLength(4);
    expect(root.querySelector(".bulk [role=status]")?.textContent).toBe("4 fehlgeschlagen.");
    expect(field(root, 0, "text").value).toBe("Der kleine Drache 1\nEs war einmal.");
  });

  test("während eines Laufs sind beide Knöpfe gesperrt", async () => {
    const { server, root } = await mounted(bookPages());
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const headers = button(root, "Kopfzeilen entfernen");
    const recognize = button(root, "Alle leeren Seiten erkennen");

    headers.click();
    expect(headers.disabled).toBe(true);
    expect(recognize.disabled).toBe(true);
    await vi.waitFor(() => expect(headers.disabled).toBe(false));
    expect(recognize.disabled).toBe(false);
    expect(patchCalls(server).length).toBeGreaterThan(0);
  });

  test("während der Erkennung ist auch „Kopfzeilen entfernen“ gesperrt", async () => {
    const { server, root } = await mounted([page(0, null, null)]);
    server.ocr = { p0: "Neu" };
    const headers = button(root, "Kopfzeilen entfernen");
    const recognize = button(root, "Alle leeren Seiten erkennen");

    recognize.click();
    expect(headers.disabled).toBe(true);
    expect(recognize.disabled).toBe(true);
    await vi.waitFor(() => expect(recognize.disabled).toBe(false));
    expect(headers.disabled).toBe(false);
  });
});

describe("Mitmach-Frage nur bei Bedarf", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const addButton = (root: HTMLElement, pageIndex: number) =>
    button(root, "+ Mitmach-Frage", card(root, pageIndex));
  const questionLabel = (root: HTMLElement, pageIndex: number) =>
    card(root, pageIndex).querySelector<HTMLLabelElement>(
      `label[for="${field(root, pageIndex, "question").id}"]`,
    )!;

  test("eine Seite mit Frage zeigt Beschriftung und Feld, ohne Knopf", async () => {
    const { root } = await mounted([page(0, null, "Wo ist der Mond?")]);

    expect(questionLabel(root, 0).hidden).toBe(false);
    expect(field(root, 0, "question").hidden).toBe(false);
    expect(card(root, 0).textContent).not.toContain("+ Mitmach-Frage");
  });

  test("eine Seite ohne Frage zeigt den Knopf; Beschriftung und Feld sind hidden", async () => {
    const { root } = await mounted([page(0, "Text", null)]);

    const add = addButton(root, 0);
    expect(add.type).toBe("button");
    expect(add.classList.contains("btn")).toBe(true);
    expect(add.parentElement?.classList.contains("actions")).toBe(true);
    expect(add.getAttribute("aria-label")).toBe("Mitmach-Frage zu Seite 1 hinzufügen");
    expect(questionLabel(root, 0).hidden).toBe(true);
    expect(field(root, 0, "question").hidden).toBe(true);
    expect(field(root, 0, "text").hidden).toBe(false);
  });

  test("Tippen zeigt Feld und Beschriftung, blendet den Knopf aus, setzt den Fokus ins Feld und schickt nichts", async () => {
    const { server, root } = await mounted([page(0, "Text", null)]);
    const callsBefore = server.calls.length;
    const add = addButton(root, 0);

    add.click();

    expect(questionLabel(root, 0).hidden).toBe(false);
    expect(field(root, 0, "question").hidden).toBe(false);
    expect(add.hidden).toBe(true);
    expect(add.parentElement?.hidden).toBe(true);
    expect(document.activeElement).toBe(field(root, 0, "question"));
    expect(server.calls).toHaveLength(callsBefore);
  });

  test("Speichern ohne geöffnetes Feld schickt den Vorlesetext und question null; der Knopf bleibt", async () => {
    const { server, root } = await mounted([page(0, "Text", null)]);

    save(root, 0);

    await vi.waitFor(() => expect(cardStatus(root, 0)).toBe("Gespeichert"));
    expect(patchCalls(server)).toEqual([
      { method: "PATCH", path: "/api/pages/p0", body: { text: "Text", question: null } },
    ]);
    expect(questionLabel(root, 0).hidden).toBe(true);
    expect(addButton(root, 0).hidden).toBe(false);
  });

  test("eine nach dem Öffnen eingetragene Frage wird gespeichert und nach dem Neuladen gezeigt", async () => {
    const { server, root } = await mounted([page(0, "Text", null)]);
    addButton(root, 0).click();
    field(root, 0, "question").value = "Wo ist der Mond?";

    save(root, 0);

    await vi.waitFor(() => expect(cardStatus(root, 0)).toBe("Gespeichert"));
    expect(patchCalls(server)).toEqual([
      { method: "PATCH", path: "/api/pages/p0", body: { text: "Text", question: "Wo ist der Mond?" } },
    ]);

    const reloaded = newRoot();
    mount(reloaded);
    await vi.waitFor(() => expect(reloaded.querySelector("form.page-card")).not.toBeNull());
    expect(questionLabel(reloaded, 0).hidden).toBe(false);
    expect(field(reloaded, 0, "question").value).toBe("Wo ist der Mond?");
    expect(card(reloaded, 0).textContent).not.toContain("+ Mitmach-Frage");
  });

  test("ein geleertes Feld wird als null gespeichert, bleibt bis zum Neuladen sichtbar und zeigt danach den Knopf", async () => {
    const { server, root } = await mounted([page(0, "Text", null)]);
    addButton(root, 0).click();
    field(root, 0, "question").value = "Frage";
    save(root, 0);
    await vi.waitFor(() => expect(cardStatus(root, 0)).toBe("Gespeichert"));

    field(root, 0, "question").value = "";
    save(root, 0);

    await vi.waitFor(() => expect(cardStatus(root, 0)).toBe("Gespeichert"));
    expect(patchCalls(server)[1]).toEqual({
      method: "PATCH",
      path: "/api/pages/p0",
      body: { text: "Text", question: null },
    });
    expect(questionLabel(root, 0).hidden).toBe(false);
    expect(field(root, 0, "question").hidden).toBe(false);

    const reloaded = newRoot();
    mount(reloaded);
    await vi.waitFor(() => expect(reloaded.querySelector("form.page-card")).not.toBeNull());
    expect(questionLabel(reloaded, 0).hidden).toBe(true);
    expect(addButton(reloaded, 0).hidden).toBe(false);
  });

  test("Alle leeren Seiten erkennen ändert an Feld und Knopf nichts", async () => {
    const { server, root } = await mounted([page(0, null, null), page(1, null, "Frage 1?")]);
    server.ocr = { p0: "Text 0", p1: "Text 1" };

    button(root, "Alle leeren Seiten erkennen").click();
    await vi.waitFor(() => expect(root.querySelector(".bulk [role=status]")?.textContent).toContain("erkannt"));

    expect(patchCalls(server)).toEqual([
      { method: "PATCH", path: "/api/pages/p0", body: { text: "Text 0", question: null } },
      { method: "PATCH", path: "/api/pages/p1", body: { text: "Text 1", question: "Frage 1?" } },
    ]);
    expect(questionLabel(root, 0).hidden).toBe(true);
    expect(field(root, 0, "question").hidden).toBe(true);
    expect(addButton(root, 0).hidden).toBe(false);
    expect(field(root, 1, "question").hidden).toBe(false);
    expect(card(root, 1).textContent).not.toContain("+ Mitmach-Frage");
  });

  test("Kopfzeilen entfernen ändert an Feld und Knopf nichts", async () => {
    const { server, root } = await mounted([
      page(0, "Titel\nEins", null),
      page(1, "Titel\nZwei", null),
      page(2, "Titel\nDrei", "Frage 2?"),
    ]);
    vi.spyOn(window, "confirm").mockReturnValue(true);

    button(root, "Kopfzeilen entfernen").click();
    await vi.waitFor(() =>
      expect(root.querySelector(".bulk [role=status]")?.textContent).toBe("Auf 3 Seiten entfernt."),
    );

    expect(patchCalls(server)).toEqual([
      { method: "PATCH", path: "/api/pages/p0", body: { text: "Eins", question: null } },
      { method: "PATCH", path: "/api/pages/p1", body: { text: "Zwei", question: null } },
      { method: "PATCH", path: "/api/pages/p2", body: { text: "Drei", question: "Frage 2?" } },
    ]);
    expect(questionLabel(root, 0).hidden).toBe(true);
    expect(addButton(root, 0).hidden).toBe(false);
    expect(field(root, 2, "question").hidden).toBe(false);
  });
});

describe("Buch exportieren", () => {
  function exportLink(root: HTMLElement): HTMLAnchorElement | null {
    return (
      [...root.querySelectorAll<HTMLAnchorElement>("a")].find(
        (link) => link.textContent === "Buch exportieren",
      ) ?? null
    );
  }

  test("der Link in der Werkzeugleiste zeigt auf den Export des Buchs und lädt herunter", async () => {
    const server = installServer([page(0, "Es war einmal.", null)]);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector("form.page-card")).not.toBeNull());

    const link = exportLink(root)!;
    expect(link.getAttribute("href")).toBe("/api/books/b1/export");
    expect(link.hasAttribute("download")).toBe(true);
    expect(link.classList.contains("btn")).toBe(true);
    // Neben „Zurück zu den Büchern“, in derselben Werkzeugleiste.
    const toolbar = root.querySelector(".toolbar")!;
    expect(toolbar.contains(link)).toBe(true);
    expect(toolbar.querySelector('a[href="#/"]')?.textContent).toBe("Zurück zu den Büchern");
    // Die Seite liest die Datei nicht selbst: Der Browser lädt sie über den Link.
    expect(server.calls.some((call) => call.path.endsWith("/export"))).toBe(false);
  });

  test("auch ein Buch ohne Seiten lässt sich exportieren", async () => {
    installServer([]);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.textContent).toContain("noch keine Seiten"));

    expect(exportLink(root)?.getAttribute("href")).toBe("/api/books/b1/export");
  });

  test("ohne Anmeldung oder bei fremdem Buch gibt es keinen Link", async () => {
    installServer([page(0, null, null)], false);
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector(".error")).not.toBeNull());

    expect(exportLink(root)).toBeNull();
  });

  test("ein Titel mit HTML erscheint als Text", async () => {
    installServer([page(0, null, null)], true, "<img src=x onerror=alert(1)>");
    const root = newRoot();
    mount(root);
    await vi.waitFor(() => expect(root.querySelector("h1")).not.toBeNull());

    expect(root.querySelector("h1")?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(root.querySelector("img[src=x]")).toBeNull();
    expect(root.querySelector("[onerror]")).toBeNull();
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
