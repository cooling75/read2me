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
import { PdfError } from "../lib/pdf";
import type { PdfDocument } from "../lib/pdf";
import { route } from "../main";
import { mount } from "./import";

// PDF.js bleibt draußen (jsdom hat kein Canvas): Die Tests ersetzen `openPdf` durch ein
// Dokument, das sie selbst bauen. Der Rest von lib/pdf bleibt echt.
const pdfMock = vi.hoisted(() => ({ open: null as ((file: File) => Promise<unknown>) | null }));

vi.mock("../lib/pdf", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/pdf")>();
  return { ...original, openPdf: (file: File) => pdfMock.open!(file) };
});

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
    // Die Seiten eines PDFs heißen seite-N.jpg und sind 1920 Pixel breit.
    const size =
      file === undefined
        ? undefined
        : (photoSizes.get(file) ??
          (file.name.startsWith("seite-") ? { width: 1920, height: 2560 } : undefined));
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
    nextPage: 1,
    /** Die Seiten je Buch, wie sie der Server in `index`-Reihenfolge zurückgibt. */
    pages: {} as Record<string, { id: string; index: number }[]>,
    patches: [] as { id: string; text: string | null; question: string | null }[],
    /** Das wievielte PATCH scheitert; 0 heißt keines. */
    failPatchAt: 0,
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
        const stored = (server.pages[book.id] ??= []);
        for (let n = 0; n < sent.length; n += 1) {
          stored.push({ id: `seite-id-${server.nextPage++}`, index: stored.length });
        }
        return json(201, {
          ...book,
          pages: stored.map((page) => ({
            ...page,
            book_id: book.id,
            width: 1920,
            height: 2560,
            text: null,
            question: null,
          })),
        });
      }
      const patch = /^\/api\/pages\/([^/]+)$/.exec(path);
      if (method === "PATCH" && patch !== null) {
        const body = JSON.parse(init.body as string) as { text: string | null; question: string | null };
        server.patches.push({ id: patch[1], ...body });
        if (server.patches.length === server.failPatchAt) {
          return json(500, {});
        }
        return json(200, { id: patch[1], ...body });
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

// ---------- Import aus einem PDF ----------

interface FakePdf extends PdfDocument {
  rendered: number[];
  textCalls: number[];
  destroyed: number;
  /** Hält `render` an, bis `release` aufgerufen wird. */
  hold: Gate | null;
}

/** Ein PDF mit `pages` Seiten; `texts[n - 1]` ist der Text der Seite n, sonst keiner. */
function fakePdf(pages: number, texts: Record<number, string> = {}): FakePdf {
  const fake: FakePdf = {
    pageCount: pages,
    rendered: [],
    textCalls: [],
    destroyed: 0,
    hold: null,
    async render(number) {
      fake.rendered.push(number);
      await fake.hold?.promise;
      return new Blob([`seite ${number}`], { type: "image/jpeg" });
    },
    async text(number) {
      fake.textCalls.push(number);
      return texts[number] ?? "";
    },
    async destroy() {
      fake.destroyed += 1;
    },
  };
  return fake;
}

function pdfInputOf(root: HTMLElement): HTMLInputElement {
  return root.querySelector<HTMLInputElement>("#book-pdf")!;
}

function pdfPanel(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>(".pdf-panel")!;
}

/** Wählt ein PDF und wartet, bis die Seite mit dem Öffnen fertig ist. */
async function choosePdf(root: HTMLElement, opened: FakePdf | Error): Promise<void> {
  pdfMock.open = async () => {
    if (opened instanceof Error) {
      throw opened;
    }
    return opened;
  };
  const input = pdfInputOf(root);
  Object.defineProperty(input, "files", {
    value: [new File(["%PDF"], "Scan.pdf", { type: "application/pdf" })],
    configurable: true,
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(input.disabled).toBe(false));
}

async function takePdf(root: HTMLElement): Promise<void> {
  buttonByText(root, "Übernehmen").click();
  await vi.waitFor(() => expect(pdfInputOf(root).disabled).toBe(false));
}

function fieldOf(root: HTMLElement, id: string): HTMLInputElement {
  return root.querySelector<HTMLInputElement>(`#${id}`)!;
}

function setField(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function textOption(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>(".pdf-option")!;
}

describe("Aus einem PDF", () => {
  beforeEach(() => {
    pdfMock.open = null;
  });

  test("hat ein eigenes, beschriftetes Dateifeld nur für PDFs", async () => {
    installServer();
    const root = await openPage();

    const input = pdfInputOf(root);
    expect(input.accept).toBe("application/pdf");
    expect(input.multiple).toBe(false);
    expect(root.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    expect(pdfPanel(root).hidden).toBe(true);
  });

  test("nach dem Wählen steht die Seitenzahl da, nichts wird vor „Übernehmen“ gerendert", async () => {
    installServer();
    const root = await openPage();
    const pdf = fakePdf(5);

    await choosePdf(root, pdf);

    expect(pdfPanel(root).hidden).toBe(false);
    expect(pdfPanel(root).textContent).toContain("Das PDF hat 5 Seiten.");
    expect(pdf.rendered).toEqual([]);
    expect(root.querySelectorAll(".tile")).toHaveLength(0);
  });

  test("die Seiten stehen im Editor in der Reihenfolge des PDFs", async () => {
    installServer();
    const root = await openPage();
    const pdf = fakePdf(4);
    await choosePdf(root, pdf);

    await takePdf(root);

    expect(pdf.rendered).toEqual([1, 2, 3, 4]);
    expect(order(root)).toEqual(["seite-1.jpg", "seite-2.jpg", "seite-3.jpg", "seite-4.jpg"]);
    // Das PDF ist übernommen und wieder freigegeben; das Feld ist für das nächste bereit.
    expect(pdfPanel(root).hidden).toBe(true);
    expect(pdf.destroyed).toBe(1);
    expect(root.querySelector(".import-form > .error")!.textContent).toBe("");
  });

  test("zuschneiden, drehen, entfernen und hochladen gehen wie bei Fotos", async () => {
    const server = installServer();
    const root = await openPage();
    await choosePdf(root, fakePdf(3));
    await takePdf(root);

    control(root, "Seite 1 drehen").click();
    control(root, "Seite 2 entfernen").click();
    setTitle(root, "Aus dem PDF");
    submit(root);

    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
    const sent = server.uploads.flatMap((upload) => upload.pages);
    expect(sent.map((page) => page.origin)).toEqual(["seite-1.jpg", "seite-3.jpg"]);
    expect(sent.every((page) => page.type === "image/jpeg" && page.name === "page.jpg")).toBe(true);
    // Die Drehung der ersten Seite ist im Bild angekommen: 1920 × 2560 wird 2560 × 1920,
    // dann auf 1920 begrenzt.
    expect(sent[0].drawing.size).toEqual({ width: 1920, height: 1440 });
    expect(sent[1].drawing.size).toEqual({ width: 1920, height: 2560 });
  });

  test("während des Lesens zeigt die Seite den Fortschritt und sperrt die Felder", async () => {
    installServer();
    const root = await openPage();
    const pdf = fakePdf(3);
    await choosePdf(root, pdf);
    pdf.hold = gate();

    buttonByText(root, "Übernehmen").click();

    await vi.waitFor(() => expect(pdf.rendered).toEqual([1]));
    expect(pdfPanel(root).textContent).toContain("Seite 1 von 3 wird aus dem PDF gelesen …");
    expect(pdfPanel(root).querySelector("progress")!.max).toBe(3);
    expect(pdfInputOf(root).disabled).toBe(true);
    expect(fileInput(root).disabled).toBe(true);
    pdf.hold.release();
    await vi.waitFor(() => expect(root.querySelectorAll(".tile")).toHaveLength(3));
    expect(pdfPanel(root).querySelector("progress")).toBeNull();
  });

  test("eine zweite Auswahl ersetzt die erste und gibt sie frei", async () => {
    installServer();
    const root = await openPage();
    const first = fakePdf(3);
    const second = fakePdf(8);
    await choosePdf(root, first);

    await choosePdf(root, second);

    expect(first.destroyed).toBe(1);
    expect(pdfPanel(root).textContent).toContain("Das PDF hat 8 Seiten.");
  });

  test("Seiten aus einem PDF und Fotos stehen im selben Editor", async () => {
    installServer();
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    await choosePdf(root, fakePdf(2));
    await takePdf(root);

    expect(order(root)).toEqual(["a.jpg", "seite-1.jpg", "seite-2.jpg"]);
  });

  describe("lange Werke", () => {
    test("ein PDF, das hineinpasst, wird ganz übernommen, ohne Bereich", async () => {
      installServer();
      const root = await openPage();
      const pdf = fakePdf(60);

      await choosePdf(root, pdf);

      expect(root.querySelector<HTMLElement>(".pdf-range")!.hidden).toBe(true);
      await takePdf(root);
      expect(root.querySelectorAll(".tile")).toHaveLength(60);
      expect(pdf.rendered).toHaveLength(60);
    });

    test("ein längeres bietet den Bereich an, vorbelegt ab Seite 1 mit dem ganzen Platz", async () => {
      installServer();
      const root = await openPage();

      await choosePdf(root, fakePdf(61));

      expect(root.querySelector<HTMLElement>(".pdf-range")!.hidden).toBe(false);
      expect(root.querySelector('label[for="pdf-from"]')).not.toBeNull();
      expect(root.querySelector('label[for="pdf-to"]')).not.toBeNull();
      expect(fieldOf(root, "pdf-from").value).toBe("1");
      expect(fieldOf(root, "pdf-to").value).toBe("60");
    });

    test("übernommen wird genau der Bereich, in der Reihenfolge des PDFs", async () => {
      installServer();
      const root = await openPage();
      const pdf = fakePdf(100);
      await choosePdf(root, pdf);

      setField(fieldOf(root, "pdf-from"), "41");
      setField(fieldOf(root, "pdf-to"), "43");
      await takePdf(root);

      expect(pdf.rendered).toEqual([41, 42, 43]);
      expect(order(root)).toEqual(["seite-41.jpg", "seite-42.jpg", "seite-43.jpg"]);
    });

    test("mehr Seiten, als im Editor Platz haben, lassen sich nicht wählen", async () => {
      installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(100));
      const from = fieldOf(root, "pdf-from");
      const to = fieldOf(root, "pdf-to");

      setField(to, "100");
      expect([from.value, to.value]).toEqual(["1", "60"]);

      setField(from, "30");
      setField(to, "100");
      expect([from.value, to.value]).toEqual(["30", "89"]);

      setField(from, "0");
      expect(from.value).toBe("1");
      expect(to.value).toBe("60");

      setField(from, "500");
      expect([from.value, to.value]).toEqual(["100", "100"]);

      setField(from, "50");
      setField(to, "10");
      expect([from.value, to.value]).toEqual(["50", "50"]);

      setField(from, "");
      expect(from.value).toBe("1");
    });

    test("der Platz ist 60 abzüglich der schon gewählten Seiten", async () => {
      installServer();
      const root = await openPage();
      await choose(root, Array.from({ length: 50 }, (_, index) => photo(`f${index}.jpg`)));
      const pdf = fakePdf(20);

      await choosePdf(root, pdf);

      expect(root.querySelector<HTMLElement>(".pdf-range")!.hidden).toBe(false);
      expect(pdfPanel(root).textContent).toContain("Platz für 10");
      expect([fieldOf(root, "pdf-from").value, fieldOf(root, "pdf-to").value]).toEqual(["1", "10"]);
      await takePdf(root);
      expect(pdf.rendered).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(root.querySelectorAll(".tile")).toHaveLength(60);
    });

    test("wer Seiten entfernt, schafft Platz; bis das PDF ganz hineinpasst", async () => {
      installServer();
      const root = await openPage();
      await choose(root, Array.from({ length: 55 }, (_, index) => photo(`f${index}.jpg`)));
      await choosePdf(root, fakePdf(10));
      expect(fieldOf(root, "pdf-to").value).toBe("5");

      control(root, "Seite 1 entfernen").click();
      control(root, "Seite 1 entfernen").click();

      // Der gewählte Bereich bleibt, solange er passt; der Platz wächst.
      expect(fieldOf(root, "pdf-to").value).toBe("5");
      expect(pdfPanel(root).textContent).toContain("Platz für 7");
      setField(fieldOf(root, "pdf-to"), "10");
      expect(fieldOf(root, "pdf-to").value).toBe("7");

      control(root, "Seite 1 entfernen").click();
      control(root, "Seite 1 entfernen").click();
      control(root, "Seite 1 entfernen").click();

      expect(root.querySelector<HTMLElement>(".pdf-range")!.hidden).toBe(true);
    });

    test("wer Seiten hinzufügt, verkleinert den Bereich", async () => {
      installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(100));
      expect(fieldOf(root, "pdf-to").value).toBe("60");

      await choose(root, Array.from({ length: 5 }, (_, index) => photo(`f${index}.jpg`)));

      expect(fieldOf(root, "pdf-to").value).toBe("55");
    });

    test("ein Buch ohne freien Platz nimmt nichts mehr", async () => {
      installServer();
      const root = await openPage();
      await choose(root, Array.from({ length: 60 }, (_, index) => photo(`f${index}.jpg`)));

      await choosePdf(root, fakePdf(3));

      expect(pdfPanel(root).textContent).toContain("Das Buch hat schon 60 Seiten.");
      expect(buttonByText(root, "Übernehmen").disabled).toBe(true);
    });
  });

  describe("Text", () => {
    const texts = { 1: "Der Mond scheint.", 3: "Die Katze schläft." };

    test("mit Text bietet die Seite die Checkbox an, vorausgewählt", async () => {
      installServer();
      const root = await openPage();

      await choosePdf(root, fakePdf(3, texts));

      expect(textOption(root).hidden).toBe(false);
      expect(textOption(root).textContent).toBe("Text aus dem PDF als Vorlesetext übernehmen");
      const box = fieldOf(root, "pdf-text");
      expect(box.type).toBe("checkbox");
      expect(box.checked).toBe(true);
      expect(root.querySelector(`label[for="pdf-text"]`)).toBe(textOption(root));
    });

    test("ein gescanntes PDF ohne Text bietet sie nicht an", async () => {
      installServer();
      const root = await openPage();
      const pdf = fakePdf(3);

      await choosePdf(root, pdf);

      expect(textOption(root).hidden).toBe(true);
      // Ohne Text auf einer Seite wird jede geprüft, mehr nicht.
      expect(pdf.textCalls).toEqual([1, 2, 3]);
    });

    test("die Suche endet bei der ersten Seite mit Text", async () => {
      installServer();
      const root = await openPage();
      const pdf = fakePdf(10, { 2: "Text." });

      await choosePdf(root, pdf);

      expect(pdf.textCalls).toEqual([1, 2]);
    });

    test("nach dem Hochladen steht der Text an der richtigen Seite; die Frage ist null", async () => {
      const server = installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(3, texts));
      await takePdf(root);
      setTitle(root, "Der Mond");

      submit(root);

      await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
      expect(server.patches).toEqual([
        { id: "seite-id-1", text: "Der Mond scheint.", question: null },
        { id: "seite-id-3", text: "Die Katze schläft.", question: null },
      ]);
      // Erst nach dem letzten Stapel, nacheinander.
      const calls = server.calls.map((call) => `${call.method} ${call.path}`);
      expect(calls.slice(-3)).toEqual([
        "POST /api/books/neu-1/pages",
        "PATCH /api/pages/seite-id-1",
        "PATCH /api/pages/seite-id-3",
      ]);
    });

    test("bei mehreren Stapeln gelten die Seiten der Antwort auf den letzten", async () => {
      const server = installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(7, { 1: "Eins.", 4: "Vier.", 7: "Sieben." }));
      await takePdf(root);
      setTitle(root, "Sieben");

      submit(root);

      await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
      expect(server.uploads.map((upload) => upload.pages.length)).toEqual([3, 3, 1]);
      expect(server.patches.map((patch) => [patch.id, patch.text])).toEqual([
        ["seite-id-1", "Eins."],
        ["seite-id-4", "Vier."],
        ["seite-id-7", "Sieben."],
      ]);
    });

    test("der Text bleibt beim Sortieren an seiner Seite", async () => {
      const server = installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(3, texts));
      await takePdf(root);
      stubGrid(root);
      // Seite 1 (mit Text) ans Ende: 2, 3, 1.
      control(root, "Seite 1 verschieben").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      control(root, "Seite 2 verschieben").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      expect(order(root)).toEqual(["seite-2.jpg", "seite-3.jpg", "seite-1.jpg"]);
      setTitle(root, "Der Mond");

      submit(root);

      await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
      // Neue Reihenfolge: Seite 2 (kein Text), Seite 3, Seite 1.
      expect(server.patches).toEqual([
        { id: "seite-id-2", text: "Die Katze schläft.", question: null },
        { id: "seite-id-3", text: "Der Mond scheint.", question: null },
      ]);
    });

    test("der Text fällt mit der Seite weg, wenn sie entfernt wird", async () => {
      const server = installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(3, texts));
      await takePdf(root);
      control(root, "Seite 1 entfernen").click();
      setTitle(root, "Der Mond");

      submit(root);

      await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
      expect(server.patches).toEqual([
        { id: "seite-id-2", text: "Die Katze schläft.", question: null },
      ]);
    });

    test("der Text bleibt beim Zuschneiden und Drehen an der Seite", async () => {
      const server = installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(1, { 1: "Nur eine." }));
      await takePdf(root);
      control(root, "Seite 1 drehen").click();
      control(root, "Seite 1 zuschneiden").click();
      buttonByText(root, "Fertig").click();
      setTitle(root, "Eins");

      submit(root);

      await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
      expect(server.patches).toEqual([{ id: "seite-id-1", text: "Nur eine.", question: null }]);
    });

    test("ohne Haken wird kein Text gespeichert, und er wird gar nicht erst gelesen", async () => {
      const server = installServer();
      const root = await openPage();
      const pdf = fakePdf(3, texts);
      await choosePdf(root, pdf);
      const lookups = pdf.textCalls.length;
      fieldOf(root, "pdf-text").checked = false;
      await takePdf(root);
      setTitle(root, "Der Mond");

      submit(root);

      await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
      expect(server.patches).toEqual([]);
      expect(pdf.textCalls).toHaveLength(lookups);
    });

    test("die Wahl der Checkbox gilt für das nächste PDF nicht weiter: sie ist wieder gesetzt", async () => {
      installServer();
      const root = await openPage();
      await choosePdf(root, fakePdf(1, texts));
      fieldOf(root, "pdf-text").checked = false;

      await choosePdf(root, fakePdf(1, texts));

      expect(fieldOf(root, "pdf-text").checked).toBe(true);
    });

    test("Fotos haben keinen Text und lösen kein PATCH aus", async () => {
      const server = installServer();
      const root = await openPage();
      await choose(root, [photo("a.jpg")]);
      setTitle(root, "Foto");

      submit(root);

      await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
      expect(server.patches).toEqual([]);
    });

    test("scheitert das Speichern eines Textes, bleibt das Buch bestehen und wird gemeldet", async () => {
      const server = installServer();
      server.failPatchAt = 1;
      const root = await openPage();
      await choosePdf(root, fakePdf(3, texts));
      await takePdf(root);
      setTitle(root, "Der Mond");

      submit(root);

      await vi.waitFor(() => expect(errorText(root)).toContain("fehlt der Text"));
      expect(window.location.hash).toBe("#/import");
      expect(server.calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(server.books).toHaveLength(1);
      expect(server.books[0].page_count).toBe(3);
      // Der zweite Text wird trotzdem versucht.
      expect(server.patches).toHaveLength(2);
      const link = root.querySelector<HTMLAnchorElement>(".import-form > .error a")!;
      expect(link.getAttribute("href")).toBe("#/books/neu-1");
      // Ein zweites Hochladen würde das Buch doppeln.
      expect(root.querySelector("fieldset")!.disabled).toBe(true);
      submit(root);
      expect(server.titles).toEqual(["Der Mond"]);
    });

    test("mehrere fehlende Texte werden gezählt", async () => {
      const server = installServer();
      server.failPatchAt = 1;
      const root = await openPage();
      await choosePdf(root, fakePdf(1, { 1: "Nur eine." }));
      await takePdf(root);
      setTitle(root, "Eins");

      submit(root);

      await vi.waitFor(() => expect(errorText(root)).toContain("bei einer Seite fehlt der Text"));
    });
  });

  describe("Ablehnung", () => {
    test("ein PDF mit Passwort", async () => {
      installServer();
      const root = await openPage();

      await choosePdf(root, new PdfError("password"));

      expect(errorText(root)).toBe(
        "Das PDF ist mit einem Passwort geschützt. Das kann read2me nicht öffnen.",
      );
      expect(pdfPanel(root).hidden).toBe(true);
    });

    test("ein PDF über 200 MiB", async () => {
      installServer();
      const root = await openPage();

      await choosePdf(root, new PdfError("too-large"));

      expect(errorText(root)).toBe("Das PDF ist größer als 200 MiB.");
      expect(pdfPanel(root).hidden).toBe(true);
    });

    test("eine Datei, die PDF.js nicht lesen kann", async () => {
      installServer();
      const root = await openPage();

      await choosePdf(root, new PdfError("unreadable"));

      expect(errorText(root)).toBe("Das PDF ließ sich nicht lesen.");
      expect(pdfPanel(root).hidden).toBe(true);
    });

    test("ein unerwarteter Fehler beim Öffnen gilt als unlesbar", async () => {
      installServer();
      const root = await openPage();

      await choosePdf(root, new Error("kaputt"));

      expect(errorText(root)).toBe("Das PDF ließ sich nicht lesen.");
    });

    test("nach der Ablehnung lässt sich wieder etwas wählen; bisherige Seiten bleiben", async () => {
      installServer();
      const root = await openPage();
      await choose(root, [photo("a.jpg")]);

      await choosePdf(root, new PdfError("password"));

      expect(fileInput(root).disabled).toBe(false);
      expect(order(root)).toEqual(["a.jpg"]);
      await choosePdf(root, fakePdf(1));
      expect(errorText(root)).toBe("");
    });

    test("scheitert das Rendern einer Seite, wird nichts übernommen und es wird gemeldet", async () => {
      installServer();
      const root = await openPage();
      const pdf = fakePdf(3);
      pdf.render = async () => {
        throw new Error("kein Speicher");
      };
      await choosePdf(root, pdf);

      await takePdf(root);

      expect(errorText(root)).toContain("Eine Seite ließ sich nicht aus dem PDF lesen.");
      expect(root.querySelectorAll(".tile")).toHaveLength(0);
      expect(pdfPanel(root).hidden).toBe(false);
      expect(pdfPanel(root).querySelector("progress")).toBeNull();
    });
  });
});

// ---------- Import über einen Link ----------

interface LibraryCall {
  address: string;
  init: RequestInit | undefined;
}

interface FakeLibrary {
  calls: LibraryCall[];
  /** Antworten je Adresse; was fehlt, ist 404. */
  answers: Map<string, () => Response>;
  hold: Gate | null;
}

const BOOK_LINK = "https://archive.org/details/mein_buch";
const BOOK_MANIFEST = "https://iiif.archive.org/iiif/3/mein_buch/manifest.json";

function pageImage(n: number): string {
  return `https://lib.example/iiif/p${n}/full/max/0/default.jpg`;
}

/** Ein Manifest nach Version 3 mit `pages` Seiten, alle schmaler als 1920. */
function libraryManifest(pages: number, extra: Record<string, unknown> = {}): unknown {
  return {
    type: "Manifest",
    label: { de: ["Der Mond"] },
    rights: "https://creativecommons.org/publicdomain/mark/1.0/",
    requiredStatement: { label: { de: ["Hinweis"] }, value: { de: ["Von der Beispielbibliothek"] } },
    items: Array.from({ length: pages }, (_, index) => ({
      type: "Canvas",
      items: [
        {
          type: "AnnotationPage",
          items: [
            {
              type: "Annotation",
              body: {
                type: "Image",
                id: pageImage(index + 1),
                width: 1000,
                height: 1400,
              },
            },
          ],
        },
      ],
    })),
    ...extra,
  };
}

/** Setzt eine Bibliothek vor den Ersatz-Server: Absolute https-Adressen gehören ihr. */
function installLibrary(manifest: unknown, pages = 0): FakeLibrary {
  const library: FakeLibrary = { calls: [], answers: new Map(), hold: null };
  library.answers.set(BOOK_MANIFEST, () => Response.json(manifest));
  for (let n = 1; n <= pages; n += 1) {
    library.answers.set(pageImage(n), () => bytes());
  }
  const server = globalThis.fetch;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (!address.startsWith("https://")) {
      return server(address, init);
    }
    library.calls.push({ address, init });
    await library.hold?.promise;
    return library.answers.get(address)?.() ?? new Response("weg", { status: 404 });
  });
  return library;
}

function bytes(type = "image/jpeg", size = 5): Response {
  return new Response(new Uint8Array(size), { headers: { "content-type": type } });
}

function linkField(root: HTMLElement): HTMLInputElement {
  return root.querySelector<HTMLInputElement>("#book-link")!;
}

/** Fügt den Link ein und lädt das Buch; wartet, bis die Seite fertig ist. */
async function loadLink(root: HTMLElement, link: string): Promise<void> {
  linkField(root).value = link;
  buttonByText(root, "Laden").click();
  await vi.waitFor(() => expect(buttonByText(root, "Laden").disabled).toBe(false));
}

async function takeLink(root: HTMLElement): Promise<void> {
  buttonByText(root, "Übernehmen").click();
  await vi.waitFor(() => expect(buttonByText(root, "Laden").disabled).toBe(false));
}

function libraryTitle(root: HTMLElement): HTMLInputElement {
  return root.querySelector<HTMLInputElement>("#book-title")!;
}

describe("Aus einer Bibliothek", () => {
  test("die einzigen Links nach außen sind zwei Seiten mit Bilderbüchern beim PDF, jeder in einem neuen Tab", async () => {
    installServer();
    const root = await openPage();

    const links = [...root.querySelectorAll<HTMLAnchorElement>("a[target]")];

    expect(links.map((link) => link.href)).toEqual([
      "https://www.bilingual-picturebooks.org/",
      "https://www.einfachvorlesen.de/",
    ]);
    expect(links.map((link) => link.textContent)).toEqual([
      "bilingual-picturebooks.org",
      "einfachvorlesen.de",
    ]);
    for (const link of links) {
      expect(link.target).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.closest(".pdf-sources")).not.toBeNull();
    }
    expect(root.querySelector(".pdf-sources")!.textContent).toContain("als PDF herunterladen");
    expect(root.querySelector(".pdf-sources")!.textContent).toContain("nicht gemeinfrei");
  });

  test("die Bibliotheken stehen als Text beim Linkfeld, ohne Knöpfe", async () => {
    installServer();
    const root = await openPage();

    const library = root.querySelector(".library")!;

    expect(library.querySelectorAll("a")).toHaveLength(0);
    expect(library.textContent).toContain(
      "Den Link aus der Ansicht einer Bibliothek einfügen: Bayerische Staatsbibliothek, UB Heidelberg, Internet Archive.",
    );
  });

  test("hat ein beschriftetes Linkfeld, einen Knopf „Laden“ und den Hinweis zu gemeinfreien Werken", async () => {
    installServer();
    const root = await openPage();

    expect(root.querySelector('label[for="book-link"]')!.textContent).toBe("Link zum Buch");
    expect(buttonByText(root, "Laden")).not.toBeNull();
    expect(root.querySelector(".library")!.textContent).toContain(
      "Nur gemeinfreie Werke. Die Bibliothek nennt die Rechte; sie stehen hier, sobald das Buch geladen ist.",
    );
    expect(pdfPanel(root).hidden).toBe(true);
  });

  test("ein abgelehnter Link nennt die bekannten Bibliotheken und ruft nichts ab", async () => {
    installServer();
    const library = installLibrary(libraryManifest(2));
    const root = await openPage();

    await loadLink(root, "https://example.com/details/mein_buch");

    expect(errorText(root)).toContain("Bayerische Staatsbibliothek");
    expect(errorText(root)).toContain("UB Heidelberg");
    expect(errorText(root)).toContain("Internet Archive");
    expect(library.calls).toEqual([]);
    expect(pdfPanel(root).hidden).toBe(true);
  });

  test("Laden ruft das Manifest ab, ohne Cookies und ohne Referrer, und zeigt Seitenzahl, Rechte und Hinweis", async () => {
    installServer();
    const library = installLibrary(libraryManifest(5));
    const root = await openPage();

    await loadLink(root, BOOK_LINK);

    expect(library.calls).toEqual([
      { address: BOOK_MANIFEST, init: { credentials: "omit", referrerPolicy: "no-referrer" } },
    ]);
    const panel = pdfPanel(root);
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("Das Werk hat 5 Seiten.");
    expect(panel.textContent).toContain("Rechte: https://creativecommons.org/publicdomain/mark/1.0/");
    expect(panel.textContent).toContain("Hinweis: Von der Beispielbibliothek");
    expect(panel.querySelector<HTMLElement>(".pdf-range")!.hidden).toBe(true);
    expect(panel.querySelector<HTMLElement>(".pdf-option")!.hidden).toBe(true);
    expect(root.querySelectorAll(".tile")).toHaveLength(0);
    // Geladen ist nur das Manifest, noch kein Bild.
    expect(library.calls).toHaveLength(1);
  });

  test("nennt fehlende Rechte und fehlenden Hinweis ausdrücklich", async () => {
    installServer();
    installLibrary(libraryManifest(1, { rights: undefined, requiredStatement: undefined }));
    const root = await openPage();

    await loadLink(root, BOOK_LINK);

    expect(pdfPanel(root).textContent).toContain("Rechte: Das Manifest nennt keine.");
    expect(pdfPanel(root).textContent).toContain("Hinweis: Das Manifest nennt keinen.");
  });

  describe("geschützte Werke", () => {
    const PROTECTED = { rights: "https://rightsstatements.org/vocab/InC/1.0/" };

    function warning(root: HTMLElement): HTMLElement {
      return root.querySelector<HTMLElement>(".link-warning")!;
    }

    test("ein als „In Copyright“ gekennzeichnetes Werk zeigt eine deutliche Warnung", async () => {
      installServer();
      installLibrary(libraryManifest(2, PROTECTED));
      const root = await openPage();

      await loadLink(root, BOOK_LINK);

      expect(warning(root).hidden).toBe(false);
      expect(warning(root).textContent).toContain("urheberrechtlich geschützt");
    });

    test("ein gemeinfreies Werk zeigt keine Warnung und fragt nicht", async () => {
      installServer();
      const library = installLibrary(libraryManifest(2), 2);
      const confirm = vi.spyOn(window, "confirm");
      const root = await openPage();

      await loadLink(root, BOOK_LINK);
      await takeLink(root);

      expect(warning(root).hidden).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(library.calls).toHaveLength(3);
    });

    test("„Übernehmen“ fragt vorher nach; bei „Abbrechen“ wird nichts geladen", async () => {
      installServer();
      const library = installLibrary(libraryManifest(2, PROTECTED), 2);
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const root = await openPage();

      await loadLink(root, BOOK_LINK);
      await takeLink(root);

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(library.calls).toHaveLength(1);
      expect(root.querySelectorAll(".tile")).toHaveLength(0);
      expect(pdfPanel(root).hidden).toBe(false);
    });

    test("bei „OK“ wird übernommen wie sonst", async () => {
      installServer();
      const library = installLibrary(libraryManifest(2, PROTECTED), 2);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const root = await openPage();

      await loadLink(root, BOOK_LINK);
      await takeLink(root);

      expect(library.calls).toHaveLength(3);
      await vi.waitFor(() => expect(root.querySelectorAll(".tile")).toHaveLength(2));
    });

    test("ein danach geladenes gemeinfreies Werk zeigt die Warnung nicht mehr", async () => {
      installServer();
      const library = installLibrary(libraryManifest(2, PROTECTED));
      const root = await openPage();
      await loadLink(root, BOOK_LINK);
      expect(warning(root).hidden).toBe(false);

      library.answers.set(BOOK_MANIFEST, () => Response.json(libraryManifest(2)));
      await loadLink(root, BOOK_LINK);

      expect(warning(root).hidden).toBe(true);
    });
  });

  test("der Titel wird vorbelegt, wenn das Feld leer ist, sonst nicht", async () => {
    installServer();
    installLibrary(libraryManifest(2));
    const root = await openPage();
    await loadLink(root, BOOK_LINK);
    expect(libraryTitle(root).value).toBe("Der Mond");

    libraryTitle(root).value = "Mein Titel";
    await loadLink(root, BOOK_LINK);
    expect(libraryTitle(root).value).toBe("Mein Titel");
  });

  test("der vorbelegte Titel ist auf 200 Zeichen gekürzt", async () => {
    installServer();
    installLibrary(libraryManifest(1, { label: { de: ["x".repeat(500)] } }));
    const root = await openPage();

    await loadLink(root, BOOK_LINK);

    expect(libraryTitle(root).value).toHaveLength(200);
  });

  test("Texte aus dem Manifest erscheinen als Text, es entsteht kein Element", async () => {
    installServer();
    const html = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
    installLibrary(
      libraryManifest(1, {
        label: { de: [html] },
        requiredStatement: { value: { de: [html] } },
        rights: html,
      }),
    );
    const root = await openPage();

    await loadLink(root, BOOK_LINK);

    const panel = pdfPanel(root);
    expect(panel.textContent).toContain(html);
    expect(panel.querySelector("img, script")).toBeNull();
    expect(libraryTitle(root).value).toBe(html);
    expect(root.querySelector(".library")!.querySelector("img, script")).toBeNull();
    expect("pwned" in window).toBe(false);
  });

  test("ein Manifest, das sich nicht laden lässt, meldet das und lässt die Seite bedienbar", async () => {
    installServer();
    const library = installLibrary(libraryManifest(1));
    library.answers.set(BOOK_MANIFEST, () => new Response("weg", { status: 500 }));
    const root = await openPage();

    await loadLink(root, BOOK_LINK);

    expect(errorText(root)).toBe("Das Buch ließ sich bei der Bibliothek nicht laden.");
    expect(pdfPanel(root).hidden).toBe(true);
    expect(linkField(root).disabled).toBe(false);
  });

  test("Enter im Linkfeld lädt das Buch und schickt das Formular nicht ab", async () => {
    const server = installServer();
    installLibrary(libraryManifest(2));
    const root = await openPage();
    linkField(root).value = BOOK_LINK;

    linkField(root).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );

    await vi.waitFor(() => expect(pdfPanel(root).hidden).toBe(false));
    expect(server.titles).toEqual([]);
  });

  test("Übernehmen lädt die Seiten nacheinander, in der Reihenfolge des Werks, mit Fortschritt", async () => {
    installServer();
    const library = installLibrary(libraryManifest(4), 4);
    const root = await openPage();
    await loadLink(root, BOOK_LINK);
    library.calls.length = 0;
    library.hold = gate();

    buttonByText(root, "Übernehmen").click();

    await vi.waitFor(() => expect(library.calls).toHaveLength(1));
    expect(pdfPanel(root).textContent).toContain("Seite 1 von 4 wird bei der Bibliothek geladen …");
    expect(pdfPanel(root).querySelector("progress")!.max).toBe(4);
    expect(linkField(root).disabled).toBe(true);
    expect(fileInput(root).disabled).toBe(true);
    library.hold.release();
    await vi.waitFor(() => expect(root.querySelectorAll(".tile")).toHaveLength(4));

    expect(library.calls.map((call) => call.address)).toEqual([1, 2, 3, 4].map(pageImage));
    expect(order(root)).toEqual(["seite-1.jpg", "seite-2.jpg", "seite-3.jpg", "seite-4.jpg"]);
    expect(pdfPanel(root).hidden).toBe(true);
    expect(pdfPanel(root).querySelector("progress")).toBeNull();
    expect(errorText(root)).toBe("");
  });

  test("jeder Abruf geht https, ohne Cookies und Referrer, und keiner an den Server von read2me", async () => {
    const server = installServer();
    const library = installLibrary(libraryManifest(3), 3);
    const root = await openPage();
    server.calls.length = 0;

    await loadLink(root, BOOK_LINK);
    await takeLink(root);

    expect(library.calls).toHaveLength(4);
    for (const call of library.calls) {
      expect(call.address.startsWith("https://")).toBe(true);
      expect(call.init).toEqual({ credentials: "omit", referrerPolicy: "no-referrer" });
    }
    expect(server.calls).toEqual([]);
  });

  test("zuschneiden, drehen, entfernen und hochladen gehen wie bei Fotos", async () => {
    const server = installServer();
    installLibrary(libraryManifest(3), 3);
    const root = await openPage();
    await loadLink(root, BOOK_LINK);
    await takeLink(root);

    control(root, "Seite 1 drehen").click();
    control(root, "Seite 2 entfernen").click();
    submit(root);

    await vi.waitFor(() => expect(window.location.hash).toBe("#/books/neu-1"));
    expect(server.titles).toEqual(["Der Mond"]);
    const sent = server.uploads.flatMap((upload) => upload.pages);
    expect(sent.map((page) => page.origin)).toEqual(["seite-1.jpg", "seite-3.jpg"]);
    expect(sent[0].drawing.size).toEqual({ width: 1920, height: 1440 });
    expect(sent.every((page) => page.type === "image/jpeg")).toBe(true);
    // Texte aus Bibliotheken gibt es nicht; es wird nichts nachgereicht.
    expect(server.patches).toEqual([]);
  });

  test("Bilder anderer Typen werden mit der passenden Endung übernommen", async () => {
    installServer();
    const library = installLibrary(libraryManifest(2), 2);
    library.answers.set(pageImage(1), () => bytes("image/png"));
    library.answers.set(pageImage(2), () => bytes("image/webp"));
    const root = await openPage();

    await loadLink(root, BOOK_LINK);
    await takeLink(root);

    expect(order(root)).toEqual(["seite-1.png", "seite-2.webp"]);
  });

  test("eine Seite, die nicht lädt, zu groß ist oder kein Bild ist, wird übersprungen und gemeldet", async () => {
    installServer();
    const library = installLibrary(libraryManifest(5), 5);
    library.answers.set(pageImage(2), () => new Response("weg", { status: 404 }));
    library.answers.set(pageImage(3), () => bytes("image/jpeg", 15 * 1024 * 1024 + 1));
    library.answers.set(pageImage(4), () => bytes("text/html"));
    const root = await openPage();
    await loadLink(root, BOOK_LINK);

    await takeLink(root);

    expect(order(root)).toEqual(["seite-1.jpg", "seite-5.jpg"]);
    expect(errorText(root)).toBe("3 Seiten ließen sich nicht laden und wurden übersprungen (Seite 2, 3, 4).");
  });

  test("meldet eine einzelne Seite in der Einzahl", async () => {
    installServer();
    const library = installLibrary(libraryManifest(3), 3);
    library.answers.set(pageImage(2), () => new Response("weg", { status: 500 }));
    const root = await openPage();
    await loadLink(root, BOOK_LINK);

    await takeLink(root);

    expect(errorText(root)).toBe("Eine Seite ließ sich nicht laden und wurde übersprungen (Seite 2).");
    expect(root.querySelectorAll(".tile")).toHaveLength(2);
  });

  test("lädt keine Seite, bleibt das Werk zum nächsten Versuch bereit", async () => {
    installServer();
    installLibrary(libraryManifest(2), 0);
    const root = await openPage();
    await loadLink(root, BOOK_LINK);

    await takeLink(root);

    expect(root.querySelectorAll(".tile")).toHaveLength(0);
    expect(errorText(root)).toContain("Es wurde nichts übernommen.");
    expect(pdfPanel(root).hidden).toBe(false);
    expect(buttonByText(root, "Übernehmen").disabled).toBe(false);
  });

  test("ein Bild mit einer Adresse ohne https wird übersprungen, ohne abgerufen zu werden", async () => {
    installServer();
    const manifest = libraryManifest(2) as {
      items: { items: { items: { body: { id: string } }[] }[] }[];
    };
    manifest.items[0].items[0].items[0].body.id = "http://lib.example/p1.jpg";
    const library = installLibrary(manifest, 2);
    const root = await openPage();
    await loadLink(root, BOOK_LINK);
    library.calls.length = 0;

    await takeLink(root);

    expect(order(root)).toEqual(["seite-2.jpg"]);
    expect(library.calls.map((call) => call.address)).toEqual([pageImage(2)]);
  });

  describe("lange Werke", () => {
    test("ein Werk, das hineinpasst, wird ganz übernommen, ohne Bereich", async () => {
      installServer();
      const library = installLibrary(libraryManifest(60), 60);
      const root = await openPage();

      await loadLink(root, BOOK_LINK);

      expect(pdfPanel(root).querySelector<HTMLElement>(".pdf-range")!.hidden).toBe(true);
      await takeLink(root);
      expect(root.querySelectorAll(".tile")).toHaveLength(60);
      expect(library.calls).toHaveLength(61);
    });

    test("ein längeres bietet den Bereich an, vorbelegt ab Seite 1", async () => {
      installServer();
      installLibrary(libraryManifest(61), 61);
      const root = await openPage();

      await loadLink(root, BOOK_LINK);

      expect(pdfPanel(root).querySelector<HTMLElement>(".pdf-range")!.hidden).toBe(false);
      expect([fieldOf(root, "pdf-from").value, fieldOf(root, "pdf-to").value]).toEqual(["1", "60"]);
      expect(pdfPanel(root).textContent).toContain("Platz für 60");
    });

    test("übernommen wird genau der Bereich, in der Reihenfolge des Werks", async () => {
      installServer();
      const library = installLibrary(libraryManifest(100), 100);
      const root = await openPage();
      await loadLink(root, BOOK_LINK);
      library.calls.length = 0;

      setField(fieldOf(root, "pdf-from"), "41");
      setField(fieldOf(root, "pdf-to"), "43");
      await takeLink(root);

      expect(library.calls.map((call) => call.address)).toEqual([41, 42, 43].map(pageImage));
      expect(order(root)).toEqual(["seite-41.jpg", "seite-42.jpg", "seite-43.jpg"]);
    });

    test("mehr Seiten, als im Editor Platz haben, lassen sich nicht wählen", async () => {
      installServer();
      installLibrary(libraryManifest(100), 100);
      const root = await openPage();
      await choose(root, Array.from({ length: 20 }, (_, index) => photo(`f${index}.jpg`)));
      await loadLink(root, BOOK_LINK);
      const from = fieldOf(root, "pdf-from");
      const to = fieldOf(root, "pdf-to");
      expect([from.value, to.value]).toEqual(["1", "40"]);

      setField(to, "100");
      expect([from.value, to.value]).toEqual(["1", "40"]);

      setField(from, "30");
      setField(to, "100");
      expect([from.value, to.value]).toEqual(["30", "69"]);

      setField(from, "500");
      expect([from.value, to.value]).toEqual(["100", "100"]);
    });

    test("ein Buch ohne freien Platz nimmt nichts mehr", async () => {
      installServer();
      installLibrary(libraryManifest(3), 3);
      const root = await openPage();
      await choose(root, Array.from({ length: 60 }, (_, index) => photo(`f${index}.jpg`)));

      await loadLink(root, BOOK_LINK);

      expect(pdfPanel(root).textContent).toContain("Das Buch hat schon 60 Seiten.");
      expect(buttonByText(root, "Übernehmen").disabled).toBe(true);
    });
  });

  test("Seiten aus einer Bibliothek, einem PDF und Fotos stehen im selben Editor", async () => {
    installServer();
    installLibrary(libraryManifest(2), 2);
    pdfMock.open = null;
    const root = await openPage();
    await choose(root, [photo("a.jpg")]);
    await loadLink(root, BOOK_LINK);
    await takeLink(root);
    await choosePdf(root, fakePdf(1));
    await takePdf(root);

    expect(order(root)).toEqual(["a.jpg", "seite-1.jpg", "seite-2.jpg", "seite-1.jpg"]);
  });

  test("ein PDF und ein Link teilen sich die Tafel: Was neu geöffnet wird, ersetzt das andere", async () => {
    installServer();
    installLibrary(libraryManifest(7), 7);
    const root = await openPage();
    const pdf = fakePdf(3, { 1: "Text" });
    await choosePdf(root, pdf);
    expect(pdfPanel(root).textContent).toContain("Das PDF hat 3 Seiten.");
    expect(textOption(root).hidden).toBe(false);

    await loadLink(root, BOOK_LINK);

    expect(pdf.destroyed).toBe(1);
    expect(pdfPanel(root).textContent).toContain("Das Werk hat 7 Seiten.");
    expect(textOption(root).hidden).toBe(true);
    expect(pdfPanel(root).querySelector<HTMLElement>(".link-terms")!.hidden).toBe(false);

    await choosePdf(root, fakePdf(2));

    expect(pdfPanel(root).textContent).toContain("Das PDF hat 2 Seiten.");
    expect(pdfPanel(root).querySelector<HTMLElement>(".link-terms")!.hidden).toBe(true);
    await takePdf(root);
    expect(order(root)).toEqual(["seite-1.jpg", "seite-2.jpg"]);
  });

  test("verlässt man die Seite beim Laden, kommt nichts mehr hinein", async () => {
    installServer();
    const library = installLibrary(libraryManifest(3), 3);
    const root = await openPage();
    await loadLink(root, BOOK_LINK);
    library.hold = gate();
    buttonByText(root, "Übernehmen").click();
    await vi.waitFor(() => expect(library.calls.length).toBeGreaterThan(1));

    root.replaceChildren();
    library.hold.release();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(root.querySelectorAll(".tile")).toHaveLength(0);
  });
});
