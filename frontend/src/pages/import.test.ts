import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  FULL_CROP,
  THUMB_LIMIT,
  adjustCrop,
  editTransform,
  outputSize,
  rotateClockwise,
  unedited,
} from "../lib/crop";
import type { Edit, Matrix } from "../lib/crop";
import { route } from "../main";
import { mount } from "./import";

// ---------- Ersatz für Canvas und Bildladen ----------
//
// jsdom hat kein Canvas. Statt Pixel zu rechnen, merkt sich der Ersatz, was gezeichnet wurde:
// welche Quelle, mit welcher Matrix, in welcher Größe. Daraus lässt sich lesen, was im
// hochgeladenen Bild steckt. Ob ein echter Browser die Pixel richtig setzt, prüfen diese
// Tests nicht.

interface Drawing {
  id: number;
  filled: boolean;
  transform: Matrix | null;
  source: unknown;
  size: { width: number; height: number } | null;
  encoding: { type: string | undefined; quality: unknown } | null;
}

const drawings = new Map<HTMLCanvasElement, Drawing>();
const drawingsById = new Map<number, Drawing>();
const photoSizes = new Map<File, { width: number; height: number }>();
const urlFiles = new Map<string, File>();

class FakeImage {
  naturalWidth = 0;
  naturalHeight = 0;
  file: File | null = null;
  private current = "";

  get src(): string {
    return this.current;
  }

  set src(value: string) {
    this.current = value;
    const file = urlFiles.get(value);
    const size = file === undefined ? undefined : photoSizes.get(file);
    this.naturalWidth = size?.width ?? 0;
    this.naturalHeight = size?.height ?? 0;
    if (file !== undefined) {
      this.file = file;
    }
  }

  decode(): Promise<void> {
    return this.naturalWidth > 0 ? Promise.resolve() : Promise.reject(new Error("unlesbar"));
  }
}

/** Ein „Foto“ mit den Maßen, die der Browser nach der EXIF-Drehung melden würde. */
function photo(name: string, width = 4000, height = 3000): File {
  const file = new File(["bytes"], name, { type: "image/jpeg" });
  photoSizes.set(file, { width, height });
  return file;
}

function unreadablePhoto(name: string): File {
  return new File(["kaputt"], name, { type: "image/jpeg" });
}

/** Der Name der Datei, aus der ein Canvas (über Zwischenstufen) gezeichnet wurde. */
function originOf(canvas: HTMLCanvasElement): string {
  let source: unknown = canvas;
  while (source instanceof HTMLCanvasElement) {
    source = drawings.get(source)?.source;
  }
  return source instanceof FakeImage && source.file !== null ? source.file.name : "?";
}

function installBrowser(): void {
  let nextDrawing = 1;
  let nextUrl = 1;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    const drawing: Drawing = {
      id: nextDrawing++,
      filled: false,
      transform: null,
      source: null,
      size: null,
      encoding: null,
    };
    drawings.set(this, drawing);
    drawingsById.set(drawing.id, drawing);
    return {
      fillStyle: "",
      imageSmoothingQuality: "low",
      fillRect: () => {
        drawing.filled = true;
      },
      setTransform: (...matrix: number[]) => {
        drawing.transform = matrix as Matrix;
      },
      drawImage: (source: unknown) => {
        drawing.source = source;
      },
    } as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
    quality?: unknown,
  ) {
    const drawing = drawings.get(this)!;
    drawing.size = { width: this.width, height: this.height };
    drawing.encoding = { type, quality };
    callback(new Blob([`drawing:${drawing.id}`], { type }));
  });
  vi.stubGlobal("Image", FakeImage);
  URL.createObjectURL = (file: Blob) => {
    const url = `blob:test/${nextUrl++}`;
    urlFiles.set(url, file as File);
    return url;
  };
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
}

// ---------- Ersatz für das Backend ----------

interface UploadedPage {
  name: string;
  type: string;
  origin: string;
  drawing: Drawing;
}

interface Upload {
  bookId: string;
  pages: UploadedPage[];
  progress: { value: number; max: number; text: string; visible: boolean };
}

interface Call {
  method: string;
  path: string;
  keepalive: boolean | undefined;
}

interface Gate {
  promise: Promise<void>;
  release: () => void;
}

function gate(): Gate {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface BookRow {
  id: string;
  title: string;
  page_count: number;
  created_at: string;
}

function installServer(loggedIn = true) {
  const server = {
    loggedIn,
    books: [] as BookRow[],
    titles: [] as string[],
    calls: [] as Call[],
    uploads: [] as Upload[],
    nextBook: 1,
    failCreate: false,
    /** Der wievielte Upload scheitert; 0 heißt keiner. */
    failUploadAt: 0,
    failStatus: 500,
    failNetwork: false,
    /** Hält die Antwort auf den ersten Upload zurück, bis `release` aufgerufen wird. */
    hold: null as Gate | null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      server.calls.push({ method, path, keepalive: init.keepalive });
      const json = (status: number, payload: unknown) => Response.json(payload, { status });
      if (!server.loggedIn) {
        return json(404, { detail: "Not Found" });
      }
      if (method === "GET" && path === "/api/books") {
        return json(200, server.books);
      }
      if (method === "POST" && path === "/api/books") {
        const body = JSON.parse(init.body as string) as { title: string };
        server.titles.push(body.title);
        if (server.failCreate) {
          return json(500, {});
        }
        const book: BookRow = {
          id: `neu-${server.nextBook++}`,
          title: body.title,
          page_count: 0,
          created_at: "2026-10-08T19:30:00Z",
        };
        server.books.push(book);
        return json(201, book);
      }
      const pages = /^\/api\/books\/([^/]+)\/pages$/.exec(path);
      if (method === "POST" && pages !== null) {
        const form = init.body as FormData;
        const sent = await Promise.all(
          form.getAll("files").map(async (entry) => {
            const file = entry as File;
            const id = Number(/^drawing:(\d+)$/.exec(await file.text())?.[1]);
            const drawing = drawingsById.get(id)!;
            return {
              name: file.name,
              type: file.type,
              origin: originOf([...drawings.keys()].find((c) => drawings.get(c) === drawing)!),
              drawing,
            };
          }),
        );
        server.uploads.push({
          bookId: pages[1],
          pages: sent,
          progress: {
            value: document.querySelector("progress")?.value ?? -1,
            max: document.querySelector("progress")?.max ?? -1,
            text: document.querySelector(".progress p")?.textContent ?? "",
            visible: document.querySelector<HTMLElement>(".progress")?.hidden === false,
          },
        });
        if (server.hold !== null && server.uploads.length === 1) {
          await server.hold.promise;
        }
        const book = server.books.find((entry) => entry.id === pages[1]);
        if (book === undefined) {
          return json(404, { detail: "Not Found" });
        }
        if (server.uploads.length === server.failUploadAt) {
          if (server.failNetwork) {
            throw new TypeError("Failed to fetch");
          }
          return json(server.failStatus, {});
        }
        book.page_count += sent.length;
        return json(201, { ...book, pages: [] });
      }
      const target = /^\/api\/books\/([^/]+)$/.exec(path);
      if (method === "DELETE" && target !== null) {
        const before = server.books.length;
        server.books = server.books.filter((entry) => entry.id !== target[1]);
        return before === server.books.length
          ? json(404, { detail: "Not Found" })
          : new Response(null, { status: 204 });
      }
      return json(404, { detail: "Not Found" });
    }),
  );
  return server;
}

// ---------- Bedienung ----------

function newRoot(): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
}

async function openPage(): Promise<HTMLElement> {
  const root = newRoot();
  mount(root);
  await vi.waitFor(() => expect(root.querySelector("form.import-form")).not.toBeNull());
  return root;
}

function fileInput(root: HTMLElement): HTMLInputElement {
  return root.querySelector<HTMLInputElement>("input[type=file]")!;
}

async function choose(root: HTMLElement, chosen: File[]): Promise<void> {
  const input = fileInput(root);
  Object.defineProperty(input, "files", { value: chosen, configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(input.disabled).toBe(false));
}

function control(root: ParentNode, label: string): HTMLButtonElement {
  const found = root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  if (found === null) {
    throw new Error(`Bedienelement „${label}“ nicht gefunden`);
  }
  return found;
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === text,
  );
  if (found === undefined) {
    throw new Error(`Knopf „${text}“ nicht gefunden`);
  }
  return found;
}

function order(root: ParentNode): string[] {
  return [...root.querySelectorAll<HTMLElement>(".tile")].map((tile) =>
    originOf(tile.querySelector("canvas")!),
  );
}

function setTitle(root: HTMLElement, title: string): void {
  root.querySelector<HTMLInputElement>("#book-title")!.value = title;
}

function submit(root: HTMLElement): void {
  root.querySelector<HTMLFormElement>("form.import-form")!.requestSubmit();
}

function errorText(root: HTMLElement): string {
  return root.querySelector(".import-form > .error")?.textContent ?? "";
}

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

/** Gibt den Kacheln feste Plätze im Raster, zwei je Reihe, je 100 mal 100. */
function stubGrid(root: HTMLElement): void {
  const list = root.querySelector(".tiles")!;
  for (const tile of list.children) {
    (tile as HTMLElement).getBoundingClientRect = () => {
      const index = [...list.children].indexOf(tile);
      return rectOf((index % 2) * 100, Math.floor(index / 2) * 100, 100, 100);
    };
  }
}

function pointer(type: string, target: EventTarget, x: number, y: number): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      clientX: x,
      clientY: y,
    }),
  );
}

/** Zieht von `from` nach `to`, wie ein Finger auf dem Griff. */
function drag(handle: Element, from: [number, number], ...path: [number, number][]): void {
  pointer("pointerdown", handle, ...from);
  for (const point of path) {
    pointer("pointermove", document, ...point);
  }
  pointer("pointerup", document, ...(path.at(-1) ?? from));
}

function stubCropFrame(root: HTMLElement): void {
  root.querySelector<HTMLElement>(".crop-frame")!.getBoundingClientRect = () =>
    rectOf(0, 0, 400, 300);
}

function apply([a, b, c, d, e, f]: Matrix, u: number, v: number): [number, number] {
  return [a * u + c * v + e, b * u + d * v + f];
}

async function uploadedPage(root: HTMLElement, server: ReturnType<typeof installServer>) {
  setTitle(root, "Der Mond");
  submit(root);
  await vi.waitFor(() => expect(server.uploads).toHaveLength(1));
  await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
  return server.uploads[0].pages[0];
}

beforeEach(() => {
  window.history.replaceState(null, "", "/#/import");
  installBrowser();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
  drawings.clear();
  drawingsById.clear();
  photoSizes.clear();
  urlFiles.clear();
  document.body.replaceChildren();
});

// ---------- Anmeldung und Aufbau ----------

describe("Aufruf der Seite", () => {
  test("ohne Anmeldung (404 auf /api/books) führt sie zur Startseite", async () => {
    installServer(false);
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(root.querySelector("form")).toBeNull();
  });

  test("ein anderer Fehler führt nicht weg, sondern bietet einen neuen Versuch", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 500 }))));
    const root = newRoot();
    mount(root);

    await vi.waitFor(() => expect(root.querySelector(".error")).not.toBeNull());
    expect(window.location.hash).toBe("#/import");

    const server = installServer();
    buttonByText(root, "Noch einmal versuchen").click();
    await vi.waitFor(() => expect(root.querySelector("form.import-form")).not.toBeNull());
    expect(server.calls[0]).toMatchObject({ method: "GET", path: "/api/books" });
  });

  test("die Weiche in main.ts trägt /#/import ein", async () => {
    installServer();
    const root = newRoot();

    route(root, { pathname: "/", hash: "#/import" });

    await vi.waitFor(() => expect(root.querySelector("form.import-form")).not.toBeNull());
  });

  test("Titel und Dateifeld sind beschriftet; das Dateifeld nimmt mehrere Bilder", async () => {
    installServer();
    const root = await openPage();

    const title = root.querySelector<HTMLInputElement>("#book-title")!;
    expect(root.querySelector(`label[for="${title.id}"]`)).not.toBeNull();
    expect(title.maxLength).toBe(200);
    const input = fileInput(root);
    expect(root.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    expect(input.accept).toBe("image/*");
    expect(input.multiple).toBe(true);
    expect(root.querySelector('a[href="#/"]')).not.toBeNull();
  });
});

// ---------- Auswahl, Vorschau, Bearbeiten ----------

describe("Vorschau", () => {
  test("zeigt jedes Foto als Kachel, in der Reihenfolge der Auswahl", async () => {
    installServer();
    const root = await openPage();

    await choose(root, [photo("c.jpg"), photo("a.jpg"), photo("b.jpg")]);

    expect(order(root)).toEqual(["c.jpg", "a.jpg", "b.jpg"]);
    expect([...root.querySelectorAll(".tile-number")].map((n) => n.textContent)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("3 Seiten (höchstens 60)");
  });

  test("weitere Fotos kommen hinten dazu", async () => {
    installServer();
    const root = await openPage();

    await choose(root, [photo("a.jpg")]);
    await choose(root, [photo("b.jpg"), photo("c.jpg")]);

    expect(order(root)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
  });

  test("die Kachel ist verkleinert, nicht das Foto in voller Größe", async () => {
    installServer();
    const root = await openPage();

    await choose(root, [photo("a.jpg", 4000, 3000)]);

    const preview = root.querySelector<HTMLCanvasElement>(".tile canvas")!;
    expect(preview.width).toBeLessThanOrEqual(360);
    expect(preview.height).toBeLessThanOrEqual(360);
  });

  test("ein unlesbares Foto wird übersprungen und gemeldet", async () => {
    installServer();
    const root = await openPage();

    await choose(root, [photo("a.jpg"), unreadablePhoto("kaputt.jpg"), photo("b.jpg")]);

    expect(order(root)).toEqual(["a.jpg", "b.jpg"]);
    expect(errorText(root)).toBe("Ein Foto ließ sich nicht lesen.");
    expect(errorText(root)).not.toContain("kaputt");
  });

  test("mehr als 60 Seiten nimmt die Seite nicht an", async () => {
    installServer();
    const root = await openPage();
    const many = Array.from({ length: 63 }, (_, index) => photo(`p${index}.jpg`, 400, 300));

    await choose(root, many);

    expect(root.querySelectorAll(".tile")).toHaveLength(60);
    expect(order(root)[59]).toBe("p59.jpg");
    expect(errorText(root)).toBe("Ein Buch hat höchstens 60 Seiten. 3 Fotos wurden nicht übernommen.");
  });

  test("Entfernen nimmt die Kachel heraus und zählt neu", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);

    control(root, "Seite 2 entfernen").click();

    expect(order(root)).toEqual(["a.jpg", "c.jpg"]);
    expect([...root.querySelectorAll(".tile-number")].map((n) => n.textContent)).toEqual(["1", "2"]);
    expect(control(root, "Seite 2 entfernen")).not.toBeNull();
    expect(root.querySelector('[aria-label="Seite 3 entfernen"]')).toBeNull();
  });
});

describe("Umsortieren", () => {
  test("per Ziehen am Griff", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    stubGrid(root);

    // Von Platz 1 über Platz 2 auf Platz 3.
    drag(control(root, "Seite 1 verschieben"), [10, 10], [150, 50], [50, 150]);

    expect(order(root)).toEqual(["b.jpg", "c.jpg", "a.jpg"]);
    expect([...root.querySelectorAll(".tile-number")].map((n) => n.textContent)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(root.querySelector(".dragging")).toBeNull();
  });

  test("zurück nach vorn", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    stubGrid(root);

    drag(control(root, "Seite 3 verschieben"), [50, 150], [150, 50], [10, 10]);

    expect(order(root)).toEqual(["c.jpg", "a.jpg", "b.jpg"]);
  });

  test("nach dem Loslassen folgt die Kachel dem Finger nicht mehr", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg"), photo("b.jpg")]);
    stubGrid(root);

    drag(control(root, "Seite 1 verschieben"), [10, 10], [150, 50]);
    pointer("pointermove", document, 50, 50);

    expect(order(root)).toEqual(["b.jpg", "a.jpg"]);
  });

  test("am oberen und unteren Rand scrollt die Seite mit", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg"), photo("b.jpg")]);
    stubGrid(root);
    const scrollBy = vi.mocked(window.scrollBy);

    pointer("pointerdown", control(root, "Seite 1 verschieben"), 10, 10);
    await vi.waitFor(() => expect(scrollBy).toHaveBeenCalledWith(0, -16));
    pointer("pointermove", document, 10, window.innerHeight - 10);
    await vi.waitFor(() => expect(scrollBy).toHaveBeenCalledWith(0, 16));
    pointer("pointerup", document, 10, window.innerHeight - 10);

    const calls = scrollBy.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(scrollBy.mock.calls).toHaveLength(calls);
  });

  test("mit den Pfeiltasten auf dem Griff", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);

    const handle = control(root, "Seite 1 verschieben");
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(order(root)).toEqual(["b.jpg", "a.jpg", "c.jpg"]);

    control(root, "Seite 2 verschieben").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(order(root)).toEqual(["b.jpg", "c.jpg", "a.jpg"]);

    // Über das Ende hinaus passiert nichts.
    control(root, "Seite 3 verschieben").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(order(root)).toEqual(["b.jpg", "c.jpg", "a.jpg"]);
  });
});

describe("Drehen und Zuschneiden", () => {
  test("Drehen dreht die Vorschau und steckt im hochgeladenen Bild", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);
    const before = root.querySelector<HTMLCanvasElement>(".tile canvas")!;
    expect(before.width / before.height).toBeCloseTo(4 / 3);

    control(root, "Seite 1 drehen").click();

    const after = root.querySelector<HTMLCanvasElement>(".tile canvas")!;
    expect(after.width / after.height).toBeCloseTo(3 / 4);
    expect(after.getAttribute("aria-label")).toBe("Vorschau Seite 1");
    const page = await uploadedPage(root, server);
    // Aus 4000 mal 3000 wird hochkant 3000 mal 4000, verkleinert auf 1920 Breite.
    expect(page.drawing.size).toEqual({ width: 1920, height: 2560 });
    const matrix = page.drawing.transform!;
    expect(apply(matrix, 0, 0)).toEqual([1920, 0]);
    expect(apply(matrix, 4000, 3000)[0]).toBeCloseTo(0);
    expect(apply(matrix, 4000, 3000)[1]).toBeCloseTo(2560);
  });

  test("viermal Drehen ergibt wieder das Original", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);

    for (let turn = 0; turn < 4; turn += 1) {
      control(root, "Seite 1 drehen").click();
    }

    const page = await uploadedPage(root, server);
    expect(page.drawing.size).toEqual({ width: 1920, height: 1440 });
    expect(apply(page.drawing.transform!, 4000, 3000)[0]).toBeCloseTo(1920);
  });

  test("der Zuschnitt-Dialog öffnet mit dem ganzen Bild und sperrt die Seite dahinter", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);

    control(root, "Seite 1 zuschneiden").click();

    const dialog = root.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.querySelectorAll(".crop-handle")).toHaveLength(4);
    const box = dialog.querySelector<HTMLElement>(".crop-box")!;
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual([
      "0%",
      "0%",
      "100%",
      "100%",
    ]);
    const frame = dialog.querySelector<HTMLElement>(".crop-frame")!;
    expect(Number(frame.style.getPropertyValue("--ratio"))).toBeCloseTo(4 / 3);
    expect(root.querySelector("form")!.hasAttribute("inert")).toBe(true);
  });

  test("eine Ecke ziehen schneidet zu, und der Zuschnitt steckt im hochgeladenen Bild", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);
    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);

    // Rahmen 400 mal 300: ein Viertel von rechts und unten abziehen.
    const corner = control(root, "Ecke unten rechts");
    pointer("pointerdown", corner, 400, 300);
    pointer("pointermove", document, 300, 225);
    pointer("pointerup", document, 300, 225);

    const box = root.querySelector<HTMLElement>(".crop-box")!;
    expect([box.style.width, box.style.height]).toEqual(["75%", "75%"]);
    buttonByText(root, "Fertig").click();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(root.querySelector("form")!.hasAttribute("inert")).toBe(false);

    const page = await uploadedPage(root, server);
    // 3000 mal 2250 Pixel des Originals, auf 1920 Breite verkleinert.
    expect(page.drawing.size).toEqual({ width: 1920, height: 1440 });
    const matrix = page.drawing.transform!;
    expect(apply(matrix, 0, 0)).toEqual([0, 0]);
    expect(apply(matrix, 3000, 2250)[0]).toBeCloseTo(1920);
    expect(apply(matrix, 3000, 2250)[1]).toBeCloseTo(1440);
    // Was links vom Zuschnitt liegt, fällt aus dem Bild.
    expect(apply(matrix, 3500, 100)[0]).toBeGreaterThan(1920);
  });

  test("die obere linke Ecke schneidet von links und oben ab", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);
    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);

    pointer("pointerdown", control(root, "Ecke oben links"), 0, 0);
    pointer("pointermove", document, 100, 75);
    pointer("pointerup", document, 100, 75);
    buttonByText(root, "Fertig").click();

    const page = await uploadedPage(root, server);
    // Gezeigt wird ab (1000, 750): 3000 mal 2250.
    const matrix = page.drawing.transform!;
    expect(apply(matrix, 1000, 750)).toEqual([0, 0]);
    expect(apply(matrix, 4000, 3000)[0]).toBeCloseTo(1920);
  });

  test("Ziehen im Rahmen verschiebt den Zuschnitt, ohne ihn zu ändern", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);
    const box = root.querySelector<HTMLElement>(".crop-box")!;
    pointer("pointerdown", control(root, "Ecke unten rechts"), 400, 300);
    pointer("pointermove", document, 200, 150);
    pointer("pointerup", document, 200, 150);
    expect([box.style.width, box.style.height]).toEqual(["50%", "50%"]);

    pointer("pointerdown", box, 100, 100);
    pointer("pointermove", document, 200, 175);
    pointer("pointerup", document, 200, 175);

    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual([
      "25%",
      "25%",
      "50%",
      "50%",
    ]);
  });

  test("der Zuschnitt bleibt im Bild und wird nie kleiner als ein Zehntel", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);
    const box = root.querySelector<HTMLElement>(".crop-box")!;

    pointer("pointerdown", control(root, "Ecke unten rechts"), 400, 300);
    pointer("pointermove", document, 5000, 5000);
    pointer("pointerup", document, 5000, 5000);
    expect([box.style.width, box.style.height]).toEqual(["100%", "100%"]);

    pointer("pointerdown", control(root, "Ecke unten rechts"), 400, 300);
    pointer("pointermove", document, -5000, -5000);
    pointer("pointerup", document, -5000, -5000);
    expect(Number.parseFloat(box.style.width)).toBeCloseTo(10);
    expect(Number.parseFloat(box.style.height)).toBeCloseTo(10);
  });

  test("Abbrechen und Escape verwerfen den Zuschnitt", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);

    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);
    pointer("pointerdown", control(root, "Ecke unten rechts"), 400, 300);
    pointer("pointermove", document, 200, 150);
    pointer("pointerup", document, 200, 150);
    buttonByText(root.querySelector('[role="dialog"]')!, "Abbrechen").click();
    expect(root.querySelector('[role="dialog"]')).toBeNull();

    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);
    pointer("pointerdown", control(root, "Ecke unten rechts"), 400, 300);
    pointer("pointermove", document, 200, 150);
    pointer("pointerup", document, 200, 150);
    root
      .querySelector('[role="dialog"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(root.querySelector('[role="dialog"]')).toBeNull();

    const page = await uploadedPage(root, server);
    expect(page.drawing.size).toEqual({ width: 1920, height: 1440 });
  });

  test("Drehen im Dialog dreht den Zuschnitt mit; Zurücksetzen holt das ganze Bild", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);
    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);
    pointer("pointerdown", control(root, "Ecke unten rechts"), 400, 300);
    pointer("pointermove", document, 300, 225);
    pointer("pointerup", document, 300, 225);
    const box = root.querySelector<HTMLElement>(".crop-box")!;
    const frame = root.querySelector<HTMLElement>(".crop-frame")!;

    buttonByText(root, "Drehen").click();

    // Der obere linke Ausschnitt liegt nach einer Vierteldrehung oben rechts.
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual([
      "25%",
      "0%",
      "75%",
      "75%",
    ]);
    expect(Number(frame.style.getPropertyValue("--ratio"))).toBeCloseTo(3 / 4);

    buttonByText(root, "Zuschnitt zurücksetzen").click();
    expect([box.style.width, box.style.height]).toEqual(["100%", "100%"]);
    buttonByText(root, "Fertig").click();

    const page = await uploadedPage(root, server);
    // Gedreht, aber nicht zugeschnitten.
    expect(page.drawing.size).toEqual({ width: 1920, height: 2560 });
  });

  test("die Ecken lassen sich auch mit den Pfeiltasten verschieben", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    control(root, "Seite 1 zuschneiden").click();
    const box = root.querySelector<HTMLElement>(".crop-box")!;

    control(root, "Ecke unten rechts").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
    control(root, "Ecke oben links").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );

    expect(Number.parseFloat(box.style.left)).toBeCloseTo(2);
    expect(Number.parseFloat(box.style.width)).toBeCloseTo(96);
  });

  test("die Kachel zeigt den Zuschnitt", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg", 4000, 3000)]);
    control(root, "Seite 1 zuschneiden").click();
    stubCropFrame(root);
    pointer("pointerdown", control(root, "Ecke unten rechts"), 400, 300);
    pointer("pointermove", document, 200, 300);
    pointer("pointerup", document, 200, 300);

    buttonByText(root, "Fertig").click();

    const preview = root.querySelector<HTMLCanvasElement>(".tile canvas")!;
    // Halbe Breite bei voller Höhe: aus 4:3 wird 2:3.
    expect(preview.width / preview.height).toBeCloseTo(2 / 3, 1);
    expect(preview.getAttribute("aria-label")).toBe("Vorschau Seite 1");
  });
});

// ---------- Hochladen ----------

describe("Hochladen", () => {
  test("legt das Buch an und lädt in Stapeln zu drei Bildern hoch", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(
      root,
      ["a", "b", "c", "d", "e", "f", "g"].map((name) => photo(`${name}.jpg`)),
    );
    setTitle(root, "  Der Mond  ");

    submit(root);

    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
    expect(server.titles).toEqual(["Der Mond"]);
    expect(server.uploads.map((upload) => upload.pages.length)).toEqual([3, 3, 1]);
    expect(server.uploads.every((upload) => upload.bookId === "neu-1")).toBe(true);
    expect(server.uploads.flatMap((upload) => upload.pages.map((page) => page.origin))).toEqual([
      "a.jpg",
      "b.jpg",
      "c.jpg",
      "d.jpg",
      "e.jpg",
      "f.jpg",
      "g.jpg",
    ]);
    expect(server.books[0].page_count).toBe(7);
    expect(server.calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  test("zeigt den Fortschritt je Stapel", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(
      root,
      ["a", "b", "c", "d", "e", "f", "g"].map((name) => photo(`${name}.jpg`)),
    );
    expect(root.querySelector<HTMLElement>(".progress")!.hidden).toBe(true);
    setTitle(root, "Der Mond");

    submit(root);

    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
    expect(server.uploads.map((upload) => upload.progress)).toEqual([
      { value: 0, max: 7, text: "Seite 1–3 von 7 wird hochgeladen …", visible: true },
      { value: 3, max: 7, text: "Seite 4–6 von 7 wird hochgeladen …", visible: true },
      { value: 6, max: 7, text: "Seite 7 von 7 wird hochgeladen …", visible: true },
    ]);
  });

  test("zwanzig Seiten gehen in sieben Stapeln hinaus, in der gewählten Reihenfolge", async () => {
    const server = installServer();
    const root = await openPage();
    const names = Array.from({ length: 20 }, (_, index) => `foto-${String(index + 1).padStart(2, "0")}.jpg`);
    await choose(root, names.map((name) => photo(name)));
    expect(root.querySelectorAll(".tile")).toHaveLength(20);
    // Das zweite Foto nach vorn: Die Reihenfolge der Auswahl ist nur der Anfang.
    stubGrid(root);
    drag(control(root, "Seite 2 verschieben"), [110, 10], [10, 10]);
    setTitle(root, "Zwanzig Seiten");

    submit(root);

    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
    expect(server.uploads.map((upload) => upload.pages.length)).toEqual([3, 3, 3, 3, 3, 3, 2]);
    const sent = server.uploads.flatMap((upload) => upload.pages.map((page) => page.origin));
    expect(sent).toEqual([names[1], names[0], ...names.slice(2)]);
    expect(server.books[0].page_count).toBe(20);
  });

  test("das hochgeladene Bild ist das Ergebnis des Canvas, kein Original", async () => {
    const server = installServer();
    const root = await openPage();
    await choose(root, [photo("IMG_0001 Kinderzimmer.jpg", 4000, 3000), photo("klein.jpg", 800, 600)]);

    setTitle(root, "Der Mond");
    submit(root);
    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));

    const [large, small] = server.uploads[0].pages;
    // JPEG aus dem Canvas, mit weißem Grund gegen Transparenz.
    for (const page of [large, small]) {
      expect(page.type).toBe("image/jpeg");
      expect(page.drawing.encoding).toEqual({ type: "image/jpeg", quality: 0.9 });
      expect(page.drawing.filled).toBe(true);
      // Der Dateiname des Fotos geht nicht an den Server.
      expect(page.name).toBe("page.jpg");
    }
    // Nie breiter als die größte Auflösung des Servers, nie vergrößert.
    expect(large.drawing.size).toEqual({ width: 1920, height: 1440 });
    expect(small.drawing.size).toEqual({ width: 800, height: 600 });
    expect(JSON.stringify(server.calls)).not.toContain("Kinderzimmer");
  });

  test("während des Hochladens ist das Formular gesperrt", async () => {
    const server = installServer();
    server.hold = gate();
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    setTitle(root, "Der Mond");

    submit(root);

    await vi.waitFor(() => expect(server.uploads).toHaveLength(1));
    expect(root.querySelector("fieldset")!.disabled).toBe(true);
    submit(root);
    server.hold.release();
    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
    expect(server.titles).toEqual(["Der Mond"]);
  });

  test("ohne Titel oder ohne Fotos wird nichts angelegt", async () => {
    const server = installServer();
    const root = await openPage();

    setTitle(root, "Der Mond");
    submit(root);
    expect(errorText(root)).toBe("Bitte mindestens ein Foto wählen.");

    await choose(root, [photo("a.jpg")]);
    setTitle(root, "   ");
    submit(root);
    expect(errorText(root)).toBe("Bitte einen Titel eingeben.");

    expect(server.calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });
});

describe("Abbruch", () => {
  test("scheitert ein Stapel, verschwindet das Buch wieder und die Fotos bleiben stehen", async () => {
    const server = installServer();
    server.failUploadAt = 2;
    const root = await openPage();
    await choose(
      root,
      ["a", "b", "c", "d", "e"].map((name) => photo(`${name}.jpg`)),
    );
    setTitle(root, "Der Mond");

    submit(root);

    await vi.waitFor(() => expect(errorText(root)).toBe("Das Hochladen hat nicht geklappt."));
    expect(server.books).toEqual([]);
    expect(server.calls.filter((call) => call.method === "DELETE")).toEqual([
      { method: "DELETE", path: "/api/books/neu-1", keepalive: undefined },
    ]);
    expect(window.location.hash).toBe("#/import");
    expect(root.querySelector("fieldset")!.disabled).toBe(false);
    expect(root.querySelector<HTMLElement>(".progress")!.hidden).toBe(true);
    expect(order(root)).toEqual(["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg"]);

    // Ein neuer Versuch legt ein frisches Buch an und gelingt.
    server.failUploadAt = 0;
    submit(root);
    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-2"));
    expect(server.books.map((book) => [book.id, book.page_count])).toEqual([["neu-2", 5]]);
  });

  test("auch ein Netzwerkfehler räumt das Buch weg", async () => {
    const server = installServer();
    server.failUploadAt = 1;
    server.failNetwork = true;
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    setTitle(root, "Der Mond");

    submit(root);

    await vi.waitFor(() => expect(errorText(root)).toBe("Das Hochladen hat nicht geklappt."));
    expect(server.books).toEqual([]);
  });

  test("zu große Bücher und unlesbare Bilder werden benannt", async () => {
    const server = installServer();
    server.failUploadAt = 1;
    server.failStatus = 413;
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    setTitle(root, "Der Mond");

    submit(root);
    await vi.waitFor(() => expect(errorText(root)).toBe("Das Buch ist für den Server zu groß."));

    server.failUploadAt = 2;
    server.failStatus = 422;
    submit(root);
    await vi.waitFor(() =>
      expect(errorText(root)).toBe("Der Server konnte eines der Fotos nicht lesen."),
    );
    expect(server.books).toEqual([]);
  });

  test("der Knopf Abbrechen stoppt nach dem laufenden Stapel und entfernt das Buch", async () => {
    const server = installServer();
    server.hold = gate();
    const root = await openPage();
    await choose(
      root,
      ["a", "b", "c", "d", "e", "f", "g"].map((name) => photo(`${name}.jpg`)),
    );
    setTitle(root, "Der Mond");
    submit(root);
    await vi.waitFor(() => expect(server.uploads).toHaveLength(1));

    buttonByText(root, "Abbrechen").click();
    expect(root.querySelector(".progress p")?.textContent).toBe("Wird abgebrochen …");
    server.hold.release();

    await vi.waitFor(() =>
      expect(errorText(root)).toBe("Abgebrochen. Es wurde kein Buch angelegt."),
    );
    expect(server.uploads).toHaveLength(1);
    expect(server.books).toEqual([]);
    expect(window.location.hash).toBe("#/import");
    expect(root.querySelector("fieldset")!.disabled).toBe(false);
    expect(order(root)).toHaveLength(7);
  });

  test("wer die Seite verlässt, lässt kein halbes Buch zurück", async () => {
    const server = installServer();
    server.hold = gate();
    const root = await openPage();
    await choose(
      root,
      ["a", "b", "c", "d"].map((name) => photo(`${name}.jpg`)),
    );
    setTitle(root, "Der Mond");
    submit(root);
    await vi.waitFor(() => expect(server.uploads).toHaveLength(1));

    // Eine andere Seite ersetzt den Inhalt, wie `main.ts` es bei einem Adresswechsel tut.
    root.replaceChildren();
    server.hold.release();

    await vi.waitFor(() => expect(server.books).toEqual([]));
    expect(server.uploads).toHaveLength(1);
    expect(window.location.hash).toBe("#/import");
  });

  test("schließt der Tab, geht ein DELETE hinaus, das den Tab überlebt", async () => {
    const server = installServer();
    server.hold = gate();
    const root = await openPage();
    await choose(root, [photo("a.jpg"), photo("b.jpg")]);
    setTitle(root, "Der Mond");
    submit(root);
    await vi.waitFor(() => expect(server.uploads).toHaveLength(1));

    window.dispatchEvent(new Event("pagehide"));

    await vi.waitFor(() => expect(server.books).toEqual([]));
    expect(server.calls.find((call) => call.method === "DELETE")).toEqual({
      method: "DELETE",
      path: "/api/books/neu-1",
      keepalive: true,
    });
    server.hold.release();
    await vi.waitFor(() => expect(root.querySelector("fieldset")!.disabled).toBe(false));
  });

  test("scheitert schon das Anlegen, gibt es nichts zu räumen", async () => {
    const server = installServer();
    server.failCreate = true;
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    setTitle(root, "Der Mond");

    submit(root);

    await vi.waitFor(() => expect(errorText(root)).toBe("Das Hochladen hat nicht geklappt."));
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(server.uploads).toHaveLength(0);
    expect(root.querySelector("fieldset")!.disabled).toBe(false);
  });

  test("lässt sich das halbe Buch nicht entfernen, sagt die Seite, wo es zu löschen ist", async () => {
    const server = installServer();
    server.failUploadAt = 1;
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    setTitle(root, "Der Mond");
    const fetchStub = vi.mocked(fetch);
    const working = fetchStub.getMockImplementation()!;
    fetchStub.mockImplementation((path, init) =>
      (init?.method ?? "GET") === "DELETE"
        ? Promise.resolve(new Response(null, { status: 500 }))
        : working(path, init),
    );

    submit(root);

    await vi.waitFor(() => expect(errorText(root)).toContain("Bitte auf der Startseite löschen."));
    expect(errorText(root)).toContain("Das Hochladen hat nicht geklappt.");
  });
});

// ---------- Zuschnitt und Drehung als Rechnung ----------

describe("lib/crop", () => {
  const W = 400;
  const H = 300;
  const rotationOnly = (rotation: Edit["rotation"]): Edit => ({ rotation, crop: { ...FULL_CROP } });

  test("die vier Drehungen schicken die Bildecken an die richtigen Stellen", () => {
    const size = (rotation: Edit["rotation"]) => outputSize(W, H, rotationOnly(rotation), { width: 1e6, height: 1e6 });
    // Gedreht wird im Uhrzeigersinn: Die obere linke Ecke des Fotos wandert nach oben rechts.
    const turned = (rotation: Edit["rotation"], u: number, v: number) =>
      apply(editTransform(W, H, rotationOnly(rotation), size(rotation)), u, v);

    expect(turned(0, 0, 0)).toEqual([0, 0]);
    expect(turned(0, W, H)).toEqual([W, H]);

    expect(turned(90, 0, 0)).toEqual([H, 0]);
    expect(turned(90, W, 0)).toEqual([H, W]);
    expect(turned(90, 0, H)).toEqual([0, 0]);

    expect(turned(180, 0, 0)).toEqual([W, H]);
    expect(turned(180, W, H)).toEqual([0, 0]);

    expect(turned(270, 0, 0)).toEqual([0, W]);
    expect(turned(270, W, 0)).toEqual([0, 0]);
    expect(turned(270, 0, H)).toEqual([H, W]);
  });

  test("Zuschnitt und Drehung zusammen: jeder Punkt landet dort, wo die Rechnung ihn hinlegt", () => {
    // Unabhängig von den Matrizen: erst den Punkt drehen, dann den Zuschnitt abziehen.
    const rotatePoint = (rotation: Edit["rotation"], u: number, v: number): [number, number] =>
      ({ 0: [u, v], 90: [H - v, u], 180: [W - u, H - v], 270: [v, W - u] })[rotation] as [number, number];
    const crop = { x: 0.25, y: 0.1, width: 0.5, height: 0.6 };
    const limit = { width: 1e6, height: 1e6 };
    for (const rotation of [0, 90, 180, 270] as const) {
      const edit: Edit = { rotation, crop };
      const size = outputSize(W, H, edit, limit);
      const matrix = editTransform(W, H, edit, size);
      const rotatedWidth = rotation % 180 === 0 ? W : H;
      const rotatedHeight = rotation % 180 === 0 ? H : W;
      expect(size).toEqual({ width: rotatedWidth * 0.5, height: rotatedHeight * 0.6 });
      for (const [u, v] of [
        [0, 0],
        [W, H],
        [123, 45],
        [310, 222],
      ]) {
        const [x, y] = rotatePoint(rotation, u, v);
        const [mappedX, mappedY] = apply(matrix, u, v);
        expect(mappedX).toBeCloseTo(x - rotatedWidth * crop.x);
        expect(mappedY).toBeCloseTo(y - rotatedHeight * crop.y);
      }
    }
  });

  test("rotateClockwise zeigt dasselbe Bild eine Vierteldrehung weiter", () => {
    const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.4 };
    const limit = { width: 1e6, height: 1e6 };
    for (const rotation of [0, 90, 180, 270] as const) {
      const before: Edit = { rotation, crop };
      const after = rotateClockwise(before);
      const sizeBefore = outputSize(W, H, before, limit);
      const sizeAfter = outputSize(W, H, after, limit);
      expect(sizeAfter.width).toBeCloseTo(sizeBefore.height);
      expect(sizeAfter.height).toBeCloseTo(sizeBefore.width);
      const matrixBefore = editTransform(W, H, before, sizeBefore);
      const matrixAfter = editTransform(W, H, after, sizeAfter);
      for (const [u, v] of [
        [120, 80],
        [300, 200],
        [250, 100],
      ]) {
        const [x, y] = apply(matrixBefore, u, v);
        const [turnedX, turnedY] = apply(matrixAfter, u, v);
        // Eine Vierteldrehung im Uhrzeigersinn: (x, y) -> (Höhe - y, x).
        expect(turnedX).toBeCloseTo(sizeBefore.height - y);
        expect(turnedY).toBeCloseTo(x);
      }
    }
  });

  test("viermal im Uhrzeigersinn ist die Ausgangslage", () => {
    let edit: Edit = { rotation: 0, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 } };
    for (let turn = 0; turn < 4; turn += 1) {
      edit = rotateClockwise(edit);
    }
    expect(edit.rotation).toBe(0);
    expect(edit.crop.x).toBeCloseTo(0.1);
    expect(edit.crop.y).toBeCloseTo(0.2);
    expect(edit.crop.width).toBeCloseTo(0.5);
    expect(edit.crop.height).toBeCloseTo(0.4);
  });

  test("die Ausgabe ist höchstens 1920 breit und wird nie vergrößert", () => {
    expect(outputSize(4000, 3000, unedited())).toEqual({ width: 1920, height: 1440 });
    expect(outputSize(3000, 4000, unedited())).toEqual({ width: 1920, height: 2560 });
    expect(outputSize(800, 600, unedited())).toEqual({ width: 800, height: 600 });
    expect(outputSize(4000, 3000, { rotation: 90, crop: { x: 0, y: 0, width: 0.5, height: 1 } })).toEqual({
      width: 1500,
      height: 4000,
    });
    expect(outputSize(4000, 3000, unedited(), THUMB_LIMIT)).toEqual({ width: 720, height: 540 });
    expect(outputSize(3000, 4000, unedited(), THUMB_LIMIT)).toEqual({ width: 540, height: 720 });
  });

  test("adjustCrop bewegt Ecken und bleibt im Bild", () => {
    const whole = { ...FULL_CROP };
    expect(adjustCrop(whole, "se", -0.25, -0.5)).toEqual({ x: 0, y: 0, width: 0.75, height: 0.5 });
    expect(adjustCrop(whole, "nw", 0.25, 0.5)).toEqual({ x: 0.25, y: 0.5, width: 0.75, height: 0.5 });
    expect(adjustCrop(whole, "ne", -0.5, 0.25)).toEqual({ x: 0, y: 0.25, width: 0.5, height: 0.75 });
    expect(adjustCrop(whole, "sw", 0.5, -0.25)).toEqual({ x: 0.5, y: 0, width: 0.5, height: 0.75 });
    // Über den Rand hinaus und unter das Mindestmaß geht nicht.
    expect(adjustCrop(whole, "se", 5, 5)).toEqual(whole);
    const smallest = adjustCrop(whole, "se", -5, -5);
    expect(smallest.width).toBeCloseTo(0.1);
    expect(smallest.height).toBeCloseTo(0.1);
    expect(adjustCrop(whole, "nw", -5, -5)).toEqual(whole);
  });

  test("adjustCrop verschiebt das ganze Rechteck, ohne es zu verändern", () => {
    const crop = { x: 0.2, y: 0.2, width: 0.5, height: 0.4 };
    const moved = adjustCrop(crop, "move", 0.1, 0.1);
    expect(moved.x).toBeCloseTo(0.3);
    expect(moved.y).toBeCloseTo(0.3);
    expect([moved.width, moved.height]).toEqual([0.5, 0.4]);
    expect(adjustCrop(crop, "move", 5, 5)).toEqual({ x: 0.5, y: 0.6, width: 0.5, height: 0.4 });
    expect(adjustCrop(crop, "move", -5, -5)).toEqual({ x: 0, y: 0, width: 0.5, height: 0.4 });
  });
});
