import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { route } from "../main";
import { contentRect, mount, tokenFromPath } from "./read";

const TOKEN = "geheim-token";

class FakeSocket {
  static instances: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closeCode: number | undefined;
  private listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code?: number): void {
    this.closeCode = code;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.emit("open", {});
  }

  receive(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) });
  }

  drop(): void {
    this.readyState = 3;
    this.emit("close", {});
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function pages(count: number, bookId = "b1") {
  return Array.from({ length: count }, (_, index) => ({
    id: `${bookId}p${index}`,
    book_id: bookId,
    index,
    width: 1080,
    height: 810,
    text: `Text ${index}`,
    question: index === 1 ? "Wo ist der Mond?" : null,
  }));
}

interface Server {
  mediaCalls: { path: string; authorization: string | null }[];
  pending: (() => void)[];
  hold: boolean;
  /** Anzahl Anfragen je Pfad. */
  calls: string[];
  /** Pfade, die erst auf Zuruf antworten. */
  holdBooks: Map<string, () => void>;
}

const SHELF = [
  { id: "b1", title: "Der Mond", page_count: 3 },
  { id: "b2", title: "<b>Die Sonne</b>", page_count: 2 },
].map((book) => ({ ...book, created_at: "2026-10-08T19:30:00Z" }));

function installServer(role: "reader" | "listener", count = 3): Server {
  const server: Server = { mediaCalls: [], pending: [], hold: false, calls: [], holdBooks: new Map() };
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init: RequestInit = {}) => {
      const authorization = new Headers(init.headers).get("Authorization");
      if (authorization !== `Bearer ${TOKEN}`) {
        return Promise.resolve(Response.json({ detail: "Not Found" }, { status: 404 }));
      }
      server.calls.push(path);
      if (path === "/api/shelf") {
        return Promise.resolve(Response.json(SHELF));
      }
      if (path === "/api/books/b2" || path === "/api/books/b3") {
        const id = path.slice("/api/books/".length);
        const answer = () =>
          Response.json({ ...SHELF[1], id, page_count: 2, title: `Buch ${id}`, pages: pages(2, id) });
        return new Promise<Response>((resolve) => {
          if (server.holdBooks.has(id)) {
            server.holdBooks.set(id, () => resolve(answer()));
          } else {
            resolve(answer());
          }
        });
      }
      if (path === "/api/invite") {
        return Promise.resolve(Response.json({ session_id: "s1", book_id: "b1", role }));
      }
      if (path === "/api/books/b1") {
        return Promise.resolve(
          Response.json({
            id: "b1",
            title: "Der Mond",
            page_count: count,
            created_at: "2026-10-08T19:30:00Z",
            pages: pages(count),
          }),
        );
      }
      if (path.startsWith("/media/")) {
        server.mediaCalls.push({ path, authorization });
        const answer = () => new Response(new Blob(["bild"]), { status: 200 });
        if (server.hold) {
          return new Promise<Response>((resolve) => server.pending.push(() => resolve(answer())));
        }
        return Promise.resolve(answer());
      }
      return Promise.resolve(Response.json({ detail: "Not Found" }, { status: 404 }));
    }),
  );
  return server;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

async function start(role: "reader" | "listener", count = 3) {
  const server = installServer(role, count);
  const root = document.createElement("div");
  document.body.append(root);
  window.history.pushState({}, "", `/invite/${TOKEN}`);
  mount(root);
  await settle();
  return { server, root };
}

function socket(): FakeSocket {
  return FakeSocket.instances[FakeSocket.instances.length - 1];
}

function connect(page = 0, peers = 2): void {
  socket().open();
  socket().receive({ type: "state", book_id: "b1", page, peers, shelf: false });
}

function state(bookId: string, shelf: boolean, page = 0): void {
  socket().receive({ type: "state", book_id: bookId, page, peers: 2, shelf });
}

beforeEach(() => {
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  let counter = 0;
  vi.stubGlobal("URL", {
    createObjectURL: () => `blob:bild-${counter++}`,
    revokeObjectURL: () => undefined,
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("Adresse und Anmeldung", () => {
  test("tokenFromPath liest den Token nur aus /invite/{token}", () => {
    expect(tokenFromPath("/invite/abc")).toBe("abc");
    expect(tokenFromPath("/")).toBeNull();
    expect(tokenFromPath("/invite/")).toBeNull();
    expect(tokenFromPath("/invite/a/b")).toBeNull();
  });

  test("main.route trägt die Leseansicht ein", async () => {
    installServer("reader");
    const root = document.createElement("div");
    window.history.pushState({}, "", `/invite/${TOKEN}`);
    route(root, window.location);
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  test("der Token steht in join, nie in der Adresse", async () => {
    await start("reader");
    expect(socket().url).toBe("ws://localhost:3000/ws/s1".replace("localhost:3000", window.location.host));
    expect(socket().url).not.toContain(TOKEN);
    socket().open();
    expect(socket().sent).toEqual([{ type: "join", token: TOKEN }]);
  });

  test("ein unbekannter Token führt zum Endbildschirm", async () => {
    installServer("reader");
    const root = document.createElement("div");
    window.history.pushState({}, "", "/invite/falsch");
    mount(root);
    await settle();
    expect(root.querySelector(".end")?.textContent).toContain("nicht mehr gültig");
    expect(FakeSocket.instances).toHaveLength(0);
  });
});

describe("Vorladen", () => {
  test("zeigt Fortschritt; erst danach erscheint die Ansicht, und Blättern lädt nichts nach", async () => {
    const { server, root } = await (async () => {
      const server = installServer("reader", 3);
      server.hold = true;
      const root = document.createElement("div");
      document.body.append(root);
      window.history.pushState({}, "", `/invite/${TOKEN}`);
      mount(root);
      await settle();
      return { server, root };
    })();

    const progress = root.querySelector("progress")!;
    expect(progress.value).toBe(0);
    expect(root.querySelector(".reader")).toBeNull();

    server.pending.shift()!();
    await settle();
    expect(progress.value).toBeCloseTo(1 / 3);
    expect(root.querySelector(".reader")).toBeNull();

    server.hold = false;
    while (server.pending.length > 0) {
      server.pending.shift()!();
    }
    await settle();
    expect(root.querySelector(".reader")).not.toBeNull();

    // Jede Seite genau einmal, mit Token im Header, in einer zur Breite passenden Auflösung.
    expect(server.mediaCalls).toHaveLength(3);
    expect(server.mediaCalls.every((call) => call.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(server.mediaCalls.map((call) => call.path).sort()).toEqual([
      "/media/books/b1/0_1920.webp",
      "/media/books/b1/1_1920.webp",
      "/media/books/b1/2_1920.webp",
    ].map((path) => path.replace("1920", String(window.innerWidth <= 480 ? 480 : window.innerWidth <= 1080 ? 1080 : 1920))));

    connect(0);
    const before = server.mediaCalls.length;
    const images: string[] = [];
    for (const page of [1, 2, 0]) {
      socket().receive({ type: "state", book_id: "b1", page, peers: 2 });
      images.push(root.querySelector<HTMLImageElement>(".picture")!.getAttribute("src")!);
    }
    expect(new Set(images).size).toBe(3);
    expect(images.every((src) => src.startsWith("blob:"))).toBe(true);
    expect(server.mediaCalls).toHaveLength(before);
  });

  test("ein Bild, das nicht ankommt, führt zum Endbildschirm", async () => {
    const server = installServer("reader", 1);
    const original = fetch as unknown as (path: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string, init?: RequestInit) =>
        path.startsWith("/media/")
          ? Promise.resolve(new Response("", { status: 500 }))
          : original(path, init),
      ),
    );
    const root = document.createElement("div");
    window.history.pushState({}, "", `/invite/${TOKEN}`);
    mount(root);
    await vi.advanceTimersByTimeAsync(5000);
    expect(root.querySelector(".end")?.textContent).toContain("nicht geladen");
    expect(server.mediaCalls).toHaveLength(0);
  });
});

describe("Vorleser", () => {
  test("zeigt Text, Frage, Zähler und blättert per Knopf und Taste mit absoluter Seite", async () => {
    const { root } = await start("reader");
    connect(1);
    expect(root.querySelector(".story")?.textContent).toBe("Text 1");
    expect(root.querySelector(".ask")?.textContent).toContain("Wo ist der Mond?");
    expect(root.querySelector(".counter")?.textContent).toBe("2 / 3");

    socket().sent.length = 0;
    root.querySelector<HTMLButtonElement>(".turn.next")!.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    expect(socket().sent).toEqual([
      { type: "turn", page: 2 },
      { type: "turn", page: 0 },
      { type: "turn", page: 2 },
    ]);
  });

  test("an den Rändern ist der jeweilige Knopf gesperrt", async () => {
    const { root } = await start("reader");
    connect(0);
    expect(root.querySelector<HTMLButtonElement>(".turn:not(.next)")!.disabled).toBe(true);
    socket().receive({ type: "state", book_id: "b1", page: 2, peers: 1 });
    expect(root.querySelector<HTMLButtonElement>(".turn.next")!.disabled).toBe(true);
  });

  test("ein Tipp aufs Bild sendet point mit Anteilen", async () => {
    const { root } = await start("reader");
    connect(0);
    const art = root.querySelector<HTMLElement>(".art")!;
    // 1080 x 810 in einer 400 x 300 großen Fläche: das Bild füllt sie ganz.
    art.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 }) as DOMRect;
    socket().sent.length = 0;
    art.dispatchEvent(new MouseEvent("click", { clientX: 100, clientY: 150, bubbles: true }));
    expect(socket().sent).toEqual([{ type: "point", x: 0.25, y: 0.5 }]);
  });

  test("ein empfangenes point leuchtet auf", async () => {
    const { root } = await start("reader");
    connect(0);
    socket().receive({ type: "point", x: 0.4, y: 0.6 });
    expect(root.querySelector(".spot")).not.toBeNull();
    vi.advanceTimersByTime(2000);
    expect(root.querySelector(".spot")).toBeNull();
  });
});

describe("Umblättern", () => {
  /** Hält die Scrollposition in einer Variable, weil jsdom kein Layout rechnet. */
  const scrolled = (element: HTMLElement, position: number): HTMLElement => {
    let value = position;
    Object.defineProperty(element, "scrollTop", {
      configurable: true,
      get: () => value,
      set: (next: number) => {
        value = next;
      },
    });
    return element;
  };
  const key = (name: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key: name }));

  const turns: [string, (root: HTMLElement) => void, number][] = [
    ["Weiter", (root) => root.querySelector<HTMLButtonElement>(".turn.next")!.click(), 2],
    ["Zurück", (root) => root.querySelector<HTMLButtonElement>(".turn:not(.next)")!.click(), 0],
    ["Pfeiltaste rechts", () => key("ArrowRight"), 2],
    ["Pfeiltaste links", () => key("ArrowLeft"), 0],
    ["Leertaste", () => key(" "), 2],
  ];

  test.each(turns)("%s: die neue Seite beginnt oben", async (_name, turn, target) => {
    const { root } = await start("reader");
    connect(1);
    const text = scrolled(root.querySelector<HTMLElement>(".text")!, 120);
    turn(root);
    expect(socket().sent.at(-1)).toEqual({ type: "turn", page: target });
    state("b1", false, target);
    expect(text.scrollTop).toBe(0);
  });

  test("ein state mit anderer Seite, etwa nach dem Neuverbinden, setzt den Textbereich nach oben", async () => {
    const { root } = await start("reader");
    connect(1);
    const text = scrolled(root.querySelector<HTMLElement>(".text")!, 120);
    socket().drop();
    await vi.advanceTimersByTimeAsync(1000);
    socket().open();
    state("b1", false, 2);
    expect(root.querySelector(".story")!.textContent).toBe("Text 2");
    expect(text.scrollTop).toBe(0);
  });

  test("nach dem Wechsel zu einem anderen Buch aus dem Regal steht der Textbereich oben", async () => {
    const { root } = await start("reader");
    connect(1);
    const old = scrolled(root.querySelector<HTMLElement>(".text")!, 120);
    state("b2", false, 1);
    await settle();
    const text = root.querySelector<HTMLElement>(".text")!;
    expect(text).not.toBe(old);
    expect(root.querySelector(".story")!.textContent).toBe("Text 1");
    expect(text.scrollTop).toBe(0);
  });

  test("ein state mit derselben Seite, wave, point und wish ändern die Scrollposition nicht", async () => {
    const { root } = await start("reader");
    connect(1);
    const text = scrolled(root.querySelector<HTMLElement>(".text")!, 120);
    state("b1", false, 1);
    socket().receive({ type: "wave" });
    socket().receive({ type: "point", x: 0.5, y: 0.5 });
    state("b1", true, 1);
    await settle();
    socket().receive({ type: "wish", book_id: "b2" });
    state("b1", false, 1);
    expect(root.querySelector(".story")!.textContent).toBe("Text 1");
    expect(text.scrollTop).toBe(120);
  });
});

describe("Kind", () => {
  test("enthält kein Bedienelement außer Beenden", async () => {
    const { root } = await start("listener");
    connect(0);
    const controls = root.querySelectorAll("button, a, input, select, textarea, [tabindex]");
    expect([...controls].map((element) => element.textContent)).toEqual(["Beenden"]);
    expect(root.querySelector(".story")).toBeNull();
  });

  test("ein Tipp sendet wave, Beenden sendet bye und zeigt den Endbildschirm", async () => {
    const { root } = await start("listener");
    connect(0);
    socket().sent.length = 0;
    root.querySelector<HTMLElement>(".art")!.click();
    expect(socket().sent).toEqual([{ type: "wave" }]);

    root.querySelector<HTMLButtonElement>(".exit")!.click();
    expect(socket().sent).toEqual([{ type: "wave" }, { type: "bye", reason: "closed" }]);
    expect(root.querySelector(".end")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  test("ein empfangenes point leuchtet an der Stelle auf", async () => {
    const { root } = await start("listener");
    connect(0);
    socket().receive({ type: "point", x: 0.5, y: 0.5 });
    expect(root.querySelector(".spot")).not.toBeNull();
  });
});

describe("Verbindung", () => {
  test("bei Abbruch bleibt das Bild stehen, ein Hinweis erscheint, danach zeigt die Ansicht die aktuelle Seite", async () => {
    const { root } = await start("reader");
    connect(1);
    const hint = root.querySelector<HTMLElement>(".hint")!;
    expect(hint.hidden).toBe(true);
    const shown = root.querySelector(".picture")!.getAttribute("src");

    socket().drop();
    expect(hint.hidden).toBe(false);
    expect(root.querySelector(".picture")!.getAttribute("src")).toBe(shown);
    expect(root.querySelector(".story")?.textContent).toBe("Text 1");

    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    connect(2);
    expect(hint.hidden).toBe(true);
    expect(root.querySelector(".story")?.textContent).toBe("Text 2");
  });

  test("der Abstand wächst und liegt bei höchstens 10 Sekunden", async () => {
    await start("listener");
    connect(0);
    const gaps: number[] = [];
    for (let i = 0; i < 6; i++) {
      socket().drop();
      const count = FakeSocket.instances.length;
      let waited = 0;
      while (FakeSocket.instances.length === count) {
        await vi.advanceTimersByTimeAsync(500);
        waited += 500;
      }
      gaps.push(waited);
    }
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000]);
  });

  test("bye mit session_closed zeigt den Endbildschirm ohne neuen Verbindungsversuch", async () => {
    const { root } = await start("reader");
    connect(1);
    socket().receive({ type: "bye", reason: "session_closed" });
    socket().drop();
    expect(root.querySelector(".end")?.textContent).toContain("zu Ende");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  test.each(["invalid_token", "expired_token", "session_closed"])(
    "error %s beendet ohne neuen Verbindungsversuch",
    async (code) => {
      const { root } = await start("listener");
      socket().open();
      socket().receive({ type: "error", code });
      socket().drop();
      expect(root.querySelector(".end")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeSocket.instances).toHaveLength(1);
    },
  );

  test("malformed lässt die Ansicht stehen", async () => {
    const { root } = await start("reader");
    connect(1);
    socket().receive({ type: "error", code: "malformed" });
    expect(root.querySelector(".end")).toBeNull();
    expect(root.querySelector(".reader")).not.toBeNull();
  });
});

const labels = (root: HTMLElement) =>
  [...root.querySelectorAll("button")].filter((b) => !b.hidden).map((b) => b.textContent);

describe("Regal: Vorleser", () => {
  test("Knopf Bücherregal immer, Nächstes Buch aussuchen nur auf der letzten Seite; beide senden shelf", async () => {
    const { root } = await start("reader");
    connect(0);
    const bar = root.querySelector<HTMLButtonElement>(".bar-shelf")!;
    const nextBook = root.querySelector<HTMLButtonElement>(".next-book")!;
    expect(bar.textContent).toBe("Bücherregal");
    expect(nextBook.hidden).toBe(true);
    state("b1", false, 2);
    expect(nextBook.hidden).toBe(false);
    expect(nextBook.textContent).toBe("Nächstes Buch aussuchen");
    expect(root.querySelector(".text")!.contains(nextBook)).toBe(true);
    socket().sent.length = 0;
    bar.click();
    nextBook.click();
    expect(socket().sent).toEqual([{ type: "shelf" }, { type: "shelf" }]);
  });

  test("zeigt bei shelf true das Regal mit Titelbildern, Titeln als Text und Markierung", async () => {
    const { server, root } = await start("reader");
    connect(0);
    state("b1", true);
    await settle();
    expect(server.calls).toContain("/api/shelf");
    const tiles = [...root.querySelectorAll<HTMLElement>(".shelf-tile")];
    expect(tiles).toHaveLength(2);
    expect(tiles[0].textContent).toContain("Gerade gelesen");
    expect(tiles[1].textContent).not.toContain("Gerade gelesen");
    // Ein Titel mit HTML erscheint als Text.
    expect(tiles[1].querySelector(".shelf-title")!.textContent).toBe("<b>Die Sonne</b>");
    expect(root.querySelector(".shelf b")).toBeNull();
    expect(tiles.every((tile) => tile.querySelector("img")!.getAttribute("src")!.startsWith("blob:"))).toBe(true);
    const covers = server.mediaCalls.map((call) => call.path).filter((path) => path.endsWith("0_480.webp"));
    expect(covers.sort()).toEqual(["/media/books/b1/0_480.webp", "/media/books/b2/0_480.webp"]);
    expect(root.querySelector<HTMLElement>(".shelf")!.hidden).toBe(false);

    state("b1", false);
    expect(root.querySelector<HTMLElement>(".shelf")!.hidden).toBe(true);
  });

  test("Auswahl markiert, „{Titel}“ lesen sendet open, Zurück zum Buch sendet open mit dem aktuellen Buch", async () => {
    const { root } = await start("reader");
    connect(0);
    state("b1", true);
    await settle();
    const read = root.querySelector<HTMLButtonElement>(".shelf-read")!;
    expect(read.hidden).toBe(true);
    root.querySelectorAll<HTMLElement>(".shelf-tile")[1].click();
    expect(root.querySelectorAll(".shelf-tile")[1].classList.contains("selected")).toBe(true);
    expect(read.hidden).toBe(false);
    expect(read.textContent).toBe("„<b>Die Sonne</b>“ lesen");
    socket().sent.length = 0;
    read.click();
    root.querySelector<HTMLButtonElement>(".shelf-back")!.click();
    expect(socket().sent).toEqual([
      { type: "open", book_id: "b2" },
      { type: "open", book_id: "b1" },
    ]);
  });

  test("ein wish zeigt Herz auf dem richtigen Titelbild und den Hinweis bis zur nächsten Wahl", async () => {
    const { root } = await start("reader");
    connect(0);
    state("b1", true);
    await settle();
    socket().receive({ type: "wish", book_id: "b2" });
    const tiles = [...root.querySelectorAll<HTMLElement>(".shelf-tile")];
    expect(tiles[1].querySelector<HTMLElement>(".shelf-heart")!.hidden).toBe(false);
    expect(tiles[0].querySelector<HTMLElement>(".shelf-heart")!.hidden).toBe(true);
    const note = root.querySelector<HTMLElement>(".shelf-note")!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("Gewünscht: <b>Die Sonne</b>");
    tiles[0].click();
    expect(note.hidden).toBe(true);
  });

  test("Tasten blättern bei offenem Regal nicht", async () => {
    await start("reader");
    connect(0);
    state("b1", true);
    socket().sent.length = 0;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(socket().sent).toEqual([]);
  });
});

describe("Regal: Kind", () => {
  test("zeigt das Regal ohne weitere Knöpfe; ein Tipp sendet wish, ein wish zeigt das Herz", async () => {
    const { root } = await start("listener");
    connect(0);
    state("b1", true);
    await settle();
    expect(root.querySelectorAll(".shelf-tile")).toHaveLength(2);
    expect(labels(root)).toEqual(["Beenden"]);
    expect(root.querySelector(".shelf [tabindex], .shelf a, .shelf button")).toBeNull();
    socket().sent.length = 0;
    root.querySelectorAll<HTMLElement>(".shelf-tile")[1].click();
    expect(socket().sent).toEqual([{ type: "wish", book_id: "b2" }]);
    socket().receive({ type: "wish", book_id: "b2" });
    expect(
      root.querySelectorAll(".shelf-tile")[1].querySelector<HTMLElement>(".shelf-heart")!.hidden,
    ).toBe(false);
    expect(root.querySelector(".shelf-note")!.hasAttribute("hidden")).toBe(true);
  });

  test("beim Neuverbinden gibt der erste state das Regal vor", async () => {
    const { root } = await start("listener");
    connect(0);
    socket().drop();
    await vi.advanceTimersByTimeAsync(1000);
    socket().open();
    state("b1", true);
    await settle();
    expect(root.querySelector<HTMLElement>(".shelf")!.hidden).toBe(false);
  });
});

describe("Buchwechsel", () => {
  test("ein state mit anderem book_id lädt das neue Buch mit Bildern und zeigt dessen Seite; alte Blob-URLs sind frei", async () => {
    const { server, root } = await start("reader");
    const revoked: string[] = [];
    vi.stubGlobal("URL", {
      createObjectURL: (() => {
        let n = 100;
        return () => `blob:neu-${n++}`;
      })(),
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    connect(0);
    const old = [...root.querySelectorAll<HTMLImageElement>(".picture")].map((i) => i.getAttribute("src"));
    expect(old[0]).toMatch(/^blob:bild-/);

    state("b2", false, 1);
    await settle();
    expect(server.calls).toContain("/api/books/b2");
    expect(server.mediaCalls.filter((call) => call.path.startsWith("/media/books/b2/")).length).toBe(2);
    expect(revoked.length).toBe(3);
    expect(root.querySelector(".title")!.textContent).toBe("Buch b2");
    expect(root.querySelector(".story")!.textContent).toBe("Text 1");
    expect(root.querySelector(".counter")!.textContent).toBe("2 / 2");
    expect(root.querySelector(".picture")!.getAttribute("src")).toMatch(/^blob:neu-/);
  });

  test("zeigt beim Laden den Ladebildschirm", async () => {
    const { server, root } = await start("listener");
    connect(0);
    server.hold = true;
    state("b2", false);
    await settle();
    expect(root.querySelector(".end progress")).not.toBeNull();
    expect(root.querySelector(".child")).toBeNull();
  });

  test("zwei schnelle Wechsel enden beim neuesten Buch", async () => {
    const { server, root } = await start("reader");
    connect(0);
    server.holdBooks.set("b2", () => undefined);
    state("b2", false);
    await settle();
    state("b3", false);
    await settle();
    // b3 ist fertig, b2 kommt zu spät.
    server.holdBooks.get("b2")!();
    await settle();
    expect(root.querySelector(".title")!.textContent).toBe("Buch b3");
  });

  test("kommt der ältere Wechsel zuerst an, gewinnt trotzdem das neueste", async () => {
    const { server, root } = await start("reader");
    connect(0);
    server.holdBooks.set("b2", () => undefined);
    server.holdBooks.set("b3", () => undefined);
    state("b2", false);
    await settle();
    state("b3", false);
    await settle();
    server.holdBooks.get("b2")!();
    await settle();
    expect(root.querySelector(".reader")).toBeNull();
    server.holdBooks.get("b3")!();
    await settle();
    expect(root.querySelector(".title")!.textContent).toBe("Buch b3");
    expect(root.querySelectorAll(".reader")).toHaveLength(1);
  });

  test("die Titelbilder werden beim Schließen des Regals freigegeben", async () => {
    const { root } = await start("reader");
    const revoked: string[] = [];
    vi.stubGlobal("URL", {
      createObjectURL: (() => {
        let n = 0;
        return () => `blob:titel-${n++}`;
      })(),
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    connect(0);
    state("b1", true);
    await settle();
    state("b1", false);
    expect(revoked.sort()).toEqual(["blob:titel-0", "blob:titel-1"]);
    expect(root.querySelectorAll(".shelf-tile")).toHaveLength(0);
  });
});

describe("Stil Regal", () => {
  test("zwei Spalten, Bedienelemente mindestens 44 Pixel, kein horizontales Scrollen", async () => {
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
      readFileSync(path: string, encoding: "utf8"): string;
    };
    const css = fs.readFileSync(
      decodeURIComponent(import.meta.url.replace("file://", "")).replace(/[^/]*$/, "../styles/read.css"),
      "utf8",
    );
    expect(/\.shelf-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(css)).toBe(true);
    expect(/\.shelf\s*\{[^}]*overflow-y:\s*auto/.test(css)).toBe(true);
    for (const name of ["bar-shelf", "next-book", "shelf-read", "shelf-back", "shelf-tile"]) {
      const rule = new RegExp(`\\.${name}[^{]*\\{([^}]*)\\}`).exec(css);
      expect(rule, name).not.toBeNull();
    }
    expect(css).toMatch(/min-height:\s*44px/);
    expect(css).toMatch(/min-width:\s*44px/);
  });
});

describe("contentRect", () => {
  test("liegt mittig und behält das Seitenverhältnis", () => {
    expect(contentRect({ width: 400, height: 300 }, 4 / 3)).toEqual({
      left: 0,
      top: 0,
      width: 400,
      height: 300,
    });
    expect(contentRect({ width: 800, height: 300 }, 4 / 3)).toEqual({
      left: 200,
      top: 0,
      width: 400,
      height: 300,
    });
    expect(contentRect({ width: 400, height: 600 }, 4 / 3)).toEqual({
      left: 0,
      top: 150,
      width: 400,
      height: 300,
    });
  });
});

describe("Stil", () => {
  test(".story behält Zeilenumbrüche des Vorlesetexts (white-space: pre-line)", async () => {
    // Vitest leert jede importierte .css-Datei, auch mit ?raw; darum direkt von der Platte.
    // Der Modulname steht getrennt, weil das Projekt keine Node-Typen hat.
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
      readFileSync(path: string, encoding: "utf8"): string;
    };
    const css = fs.readFileSync(
      decodeURIComponent(import.meta.url.replace("file://", "")).replace(/[^/]*$/, "../styles/read.css"),
      "utf8",
    );
    const rule = /\.story\s*\{([^}]*)\}/.exec(css);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/white-space:\s*pre-line\s*;/);
  });

  test("read.css gestaltet Klassen der Owner-Seiten nur innerhalb von .child und .reader", async () => {
    // Alle Stile landen in einem Bundle. Eine freie Regel hier trifft auch Startseite, Buch und
    // Import; so hat das Regal aus AP-18 die Bücherliste der Startseite über alles gelegt.
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
      readFileSync(path: string, encoding: "utf8"): string;
    };
    const here = decodeURIComponent(import.meta.url.replace("file://", ""));
    const source = (name: string) =>
      fs.readFileSync(here.replace(/[^/]*$/, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

    const owner = new Set<string>();
    for (const file of ["home.ts", "book.ts", "import.ts"]) {
      for (const [, list] of source(file).matchAll(/class: "([^"]*)"/g)) {
        list.split(/\s+/).forEach((cls) => owner.add(cls));
      }
      for (const [, cls] of source(file).matchAll(/classList\.(?:add|toggle)\("([^"]+)"/g)) {
        owner.add(cls);
      }
    }
    for (const file of ["../styles/home.css", "../styles/import.css"]) {
      for (const [, cls] of source(file).matchAll(/\.([a-z][\w-]*)/g)) {
        owner.add(cls);
      }
    }

    const free: string[] = [];
    for (const [, prelude] of source("../styles/read.css").matchAll(/([^{}]+)\{/g)) {
      if (prelude.trim().startsWith("@")) {
        continue;
      }
      for (const selector of prelude.split(",").map((part) => part.trim())) {
        const first = selector.split(/[\s>+~]+/)[0];
        if (/^\.(child|reader)\b/.test(first)) {
          continue;
        }
        for (const [, cls] of first.matchAll(/\.([a-z][\w-]*)/g)) {
          if (owner.has(cls)) {
            free.push(`${selector} (.${cls})`);
          }
        }
      }
    }
    expect(free).toEqual([]);
  });
});
