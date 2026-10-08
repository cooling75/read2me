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
  const server = { pages, loggedIn, failPatch: false, calls: [] as Call[] };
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
