import "../styles/home.css";
import "../styles/import.css";
import { ApiError, createBook, deleteBook, listBooks, updatePage, uploadPages } from "../lib/api";
import type { Book, BookWithPages } from "../lib/api";
import {
  FULL_CROP,
  THUMB_LIMIT,
  adjustCrop,
  makeThumbnail,
  renderEdited,
  renderUpload,
  rotateClockwise,
  unedited,
} from "../lib/crop";
import type { Edit, Handle, Size, Thumbnail } from "../lib/crop";
import { LIBRARIES, isInCopyright, loadImage, loadManifest, parseLibraryLink } from "../lib/iiif";
import type { Manifest } from "../lib/iiif";
import { MAX_PDF_BYTES, PdfError, openPdf } from "../lib/pdf";
import type { PdfDocument } from "../lib/pdf";

/** Stapelgröße nach docs/ap/AP-3; drei Bilder in voller Größe passen in die 50 MiB je Anfrage. */
const BATCH_SIZE = 3;
/** Obergrenze je Buch nach docs/SPEC.md. */
const MAX_PAGES = 60;
const TITLE_MAX = 200;
const PREVIEW_LIMIT: Size = { width: 360, height: 360 };
/** Schrittweite der Pfeiltasten, als Anteil des Bildes. */
const KEY_STEP = 0.02;
/** Beim Ziehen: Abstand zum Rand, ab dem die Seite mitscrollt, und Tempo je Bild. */
const EDGE_ZONE = 80;
const SCROLL_STEP = 16;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const CORNERS: Record<Exclude<Handle, "move">, string> = {
  nw: "Ecke oben links",
  ne: "Ecke oben rechts",
  sw: "Ecke unten links",
  se: "Ecke unten rechts",
};

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value);
  }
  element.append(...children);
  return element;
}

interface Item {
  file: File;
  /** Vorlesetext aus dem PDF; bleibt an der Seite, bis sie hochgeladen oder entfernt wird. */
  text: string | null;
  thumb: Thumbnail;
  edit: Edit;
  tile: HTMLLIElement;
  number: HTMLElement;
  handle: HTMLButtonElement;
  crop: HTMLButtonElement;
  rotate: HTMLButtonElement;
  remove: HTMLButtonElement;
  preview: HTMLCanvasElement | null;
}

function describePdfFailure(error: unknown): string {
  if (error instanceof PdfError && error.reason === "password") {
    return "Das PDF ist mit einem Passwort geschützt. Das kann read2me nicht öffnen.";
  }
  if (error instanceof PdfError && error.reason === "too-large") {
    return `Das PDF ist größer als ${MAX_PDF_BYTES / 1024 / 1024} MiB.`;
  }
  return "Das PDF ließ sich nicht lesen.";
}

const UNKNOWN_LINK = `Dieser Link gehört zu keiner Bibliothek, die read2me kennt. Bekannt sind: ${LIBRARIES.map(
  (library) => library.name,
).join(", ")}.`;

/** Seiten mit kostenlosen Bilderbüchern. Dort als PDF laden, dann „Aus einem PDF“. */
const PICTURE_BOOK_SITES = [
  { name: "bilingual-picturebooks.org", home: "https://www.bilingual-picturebooks.org/" },
  { name: "einfachvorlesen.de", home: "https://www.einfachvorlesen.de/" },
] as const;
const PICTURE_BOOKS_HINT =
  "Kostenlose Bilderbücher gibt es zum Beispiel hier. Dort das Buch als PDF herunterladen " +
  "oder drucken und „Als PDF speichern“, dann oben wählen. Diese Bücher sind nicht " +
  "gemeinfrei; es gelten die Bedingungen der jeweiligen Seite.";

const PROTECTED_WORK =
  "Achtung: Die Bibliothek kennzeichnet dieses Werk als urheberrechtlich geschützt („In Copyright“). " +
  "read2me ist nur für gemeinfreie Werke gedacht.";
const PROTECTED_CONFIRM =
  "Die Bibliothek kennzeichnet dieses Werk als urheberrechtlich geschützt. Trotzdem übernehmen?";

/** Eine Zahl aus einem Eingabefeld; `fallback`, wenn das Feld leer oder keine Zahl ist. */
function numberOr(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/**
 * Der Bereich „Seiten von … bis …“ nach „Lange Werke“ (docs/SPEC.md): zwischen 1 und der
 * Seitenzahl des Werks, höchstens `space` Seiten.
 */
function clampRange(count: number, space: number, from: number, to: number): [number, number] {
  const first = Math.min(Math.max(from, 1), count);
  const last = Math.min(Math.max(to, first), count, first + space - 1);
  return [first, last];
}

function describeFailure(error: unknown): string {
  if (error instanceof ApiError && error.status === 413) {
    return "Das Buch ist für den Server zu groß.";
  }
  if (error instanceof ApiError && error.status === 422) {
    return "Der Server konnte eines der Fotos nicht lesen.";
  }
  return "Das Hochladen hat nicht geklappt.";
}

export function mount(root: HTMLElement): void {
  // Alle späteren Änderungen gehen in diesen Behälter (siehe home.ts). Zugleich zeigt er,
  // ob der Nutzer noch auf dieser Seite ist: Ein anderer Aufruf von `mount` ersetzt ihn.
  const view = h("main", { class: "screen import" });
  root.replaceChildren(view);
  const active = (): boolean => root.contains(view);

  const items: Item[] = [];
  let preparing = false;
  let uploading = false;
  let cancelled = false;

  const back = h("a", { class: "btn", href: "#/" }, "Zurück zu den Büchern");

  // ---------- Formular ----------

  const title = h("input", {
    id: "book-title",
    type: "text",
    name: "title",
    maxlength: String(TITLE_MAX),
    autocomplete: "off",
    required: "",
  });
  const files = h("input", {
    id: "book-files",
    type: "file",
    name: "files",
    accept: "image/*",
    multiple: "",
  });
  const pdfInput = h("input", {
    id: "book-pdf",
    type: "file",
    name: "pdf",
    accept: "application/pdf",
  });
  const pdfStatus = h("p", { class: "pdf-status", "aria-live": "polite" });
  // Rechte und Hinweis der Bibliothek; nur beim Import über einen Link sichtbar, nur als Text.
  const linkRights = h("p", { class: "pdf-status" });
  const linkNotice = h("p", { class: "pdf-status" });
  // Nur, wenn die Bibliothek das Werk als geschützt kennzeichnet („In Copyright“).
  const linkWarning = h("p", { class: "link-warning" }, PROTECTED_WORK);
  linkWarning.hidden = true;
  const linkTerms = h("div", { class: "link-terms" }, linkWarning, linkRights, linkNotice);
  linkTerms.hidden = true;
  // Der Bereich „Seiten von … bis …“ gilt nach „Lange Werke“ auch für den Import über einen
  // Link (AP-14); er kennt nur Seitenzahl und freien Platz, nichts vom Werk. Das Feld und der
  // Knopf „Übernehmen“ gehören beiden Wegen; die Tafel zieht zu dem um, der sie gerade braucht.
  const rangeFrom = h("input", { id: "pdf-from", type: "number", inputmode: "numeric", step: "1" });
  const rangeTo = h("input", { id: "pdf-to", type: "number", inputmode: "numeric", step: "1" });
  const range = h(
    "div",
    { class: "pdf-range" },
    h("label", { for: "pdf-from" }, "Seiten von"),
    rangeFrom,
    h("label", { for: "pdf-to" }, "bis"),
    rangeTo,
  );
  const pdfText = h("input", { id: "pdf-text", type: "checkbox", checked: "" });
  const pdfTextOption = h(
    "label",
    { class: "pdf-option", for: "pdf-text" },
    pdfText,
    "Text aus dem PDF als Vorlesetext übernehmen",
  );
  const take = h("button", { type: "button", class: "btn primary" }, "Übernehmen");
  const pdfPanel = h(
    "div",
    { class: "pdf-panel" },
    pdfStatus,
    linkTerms,
    range,
    pdfTextOption,
    take,
  );
  pdfPanel.hidden = true;
  const linkInput = h("input", {
    id: "book-link",
    type: "text",
    name: "link",
    inputmode: "url",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
  });
  const linkLoad = h("button", { type: "button", class: "btn" }, "Laden");
  const linkField = h(
    "div",
    { class: "link-field" },
    h("label", { for: "book-link" }, "Link zum Buch"),
    h("div", { class: "link-row" }, linkInput, linkLoad),
    h(
      "p",
      { class: "pdf-status" },
      "Nur gemeinfreie Werke. Die Bibliothek nennt die Rechte; sie stehen hier, sobald das Buch geladen ist.",
    ),
  );
  const library = h(
    "div",
    { class: "library" },
    h("p", { class: "library-title" }, "Aus einer Bibliothek"),
    h(
      "p",
      { class: "pdf-status" },
      `Den Link aus der Ansicht einer Bibliothek einfügen: ${LIBRARIES.map(
        (known) => known.name,
      ).join(", ")}.`,
    ),
    linkField,
  );
  const summary = h("p", { class: "hint", role: "status" });
  const tiles = h("ol", { class: "tiles" });
  const error = h("p", { class: "error", role: "alert" });
  const submit = h("button", { type: "submit", class: "btn primary" }, "Buch hochladen");
  const pdfSources = h(
    "div",
    { class: "pdf-sources" },
    h("p", { class: "pdf-status" }, PICTURE_BOOKS_HINT),
    h(
      "div",
      { class: "source-links" },
      ...PICTURE_BOOK_SITES.map((site) =>
        h("a", { class: "btn", href: site.home, target: "_blank", rel: "noopener noreferrer" }, site.name),
      ),
    ),
  );
  const pdfField = h(
    "div",
    {},
    h("label", { for: "book-pdf" }, "Aus einem PDF"),
    pdfInput,
    pdfSources,
  );
  const fields = h(
    "fieldset",
    { class: "import-fields" },
    h("div", {}, h("label", { for: "book-title" }, "Titel"), title),
    h("div", {}, h("label", { for: "book-files" }, "Fotos der Seiten"), files),
    pdfField,
    pdfPanel,
    library,
    summary,
    tiles,
    submit,
  );

  const progress = h("progress", { max: "1", value: "0" });
  const progressText = h("p", { class: "hint", role: "status" });
  const cancel = h("button", { type: "button", class: "btn" }, "Abbrechen");
  const progressBox = h("div", { class: "progress" }, progress, progressText, cancel);
  progressBox.hidden = true;

  const form = h("form", { class: "import-form" }, fields, error, progressBox);

  let pdf: { doc: PdfDocument; hasText: boolean } | null = null;
  let link: Manifest | null = null;

  /** Was gerade übernommen wird, sperrt die Eingabefelder. */
  function setBusy(on: boolean): void {
    preparing = on;
    files.disabled = on;
    pdfInput.disabled = on;
    linkInput.disabled = on;
    linkLoad.disabled = on;
    take.disabled = on;
    submit.disabled = on;
  }

  /** Seitenzahl des Werks, das gerade zur Übernahme bereitliegt. */
  function openCount(): number {
    return pdf?.doc.pageCount ?? link?.pages.length ?? 0;
  }

  /** Welche Seiten des Werks gewählt sind, ab 1. */
  function selectedRange(): [number, number] {
    const count = openCount();
    const space = MAX_PAGES - items.length;
    if (count <= space) {
      return [1, count];
    }
    return clampRange(
      count,
      space,
      numberOr(rangeFrom.value, 1),
      numberOr(rangeTo.value, space),
    );
  }

  /** Zeigt den Bereich nur, wenn das Werk nicht ganz hineinpasst; das Feld folgt dem freien Platz. */
  function refreshRange(): void {
    if (pdf === null && link === null) {
      return;
    }
    const count = openCount();
    const space = MAX_PAGES - items.length;
    const pages = `${pdf === null ? "Das Werk" : "Das PDF"} hat ${count} ${count === 1 ? "Seite" : "Seiten"}.`;
    range.hidden = count <= space;
    take.disabled = preparing || space <= 0;
    if (space <= 0) {
      pdfStatus.textContent = `${pages} Das Buch hat schon ${MAX_PAGES} Seiten.`;
      return;
    }
    if (count <= space) {
      pdfStatus.textContent = pages;
      return;
    }
    const [first, last] = selectedRange();
    rangeFrom.min = "1";
    rangeFrom.max = String(count);
    rangeTo.min = String(first);
    rangeTo.max = String(Math.min(count, first + space - 1));
    rangeFrom.value = String(first);
    rangeTo.value = String(last);
    pdfStatus.textContent = `${pages} Im Buch ist noch Platz für ${space}. Bitte den Bereich wählen.`;
  }

  function refreshSummary(): void {
    refreshRange();
    if (preparing) {
      return;
    }
    const count = items.length;
    summary.textContent =
      count === 0
        ? "Noch keine Fotos gewählt."
        : `${count} ${count === 1 ? "Seite" : "Seiten"} (höchstens ${MAX_PAGES})`;
  }

  /** Nummer und Beschriftungen folgen der Reihenfolge. */
  function renumber(): void {
    items.forEach((item, index) => {
      const position = index + 1;
      item.number.textContent = String(position);
      item.handle.setAttribute("aria-label", `Seite ${position} verschieben`);
      item.crop.setAttribute("aria-label", `Seite ${position} zuschneiden`);
      item.rotate.setAttribute("aria-label", `Seite ${position} drehen`);
      item.remove.setAttribute("aria-label", `Seite ${position} entfernen`);
      item.preview?.setAttribute("aria-label", `Vorschau Seite ${position}`);
    });
  }

  function renderPreview(item: Item): void {
    const next = renderEdited(
      item.thumb.canvas,
      item.thumb.width,
      item.thumb.height,
      item.edit,
      PREVIEW_LIMIT,
    );
    next.className = "tile-image";
    next.setAttribute("role", "img");
    next.setAttribute("aria-label", `Vorschau Seite ${items.indexOf(item) + 1}`);
    if (item.preview === null) {
      item.tile.firstElementChild?.prepend(next);
    } else {
      item.preview.replaceWith(next);
    }
    item.preview = next;
  }

  // ---------- Reihenfolge ----------

  /** Setzt `item` an die Stelle `index`; die Kacheln dazwischen rücken auf. */
  function placeItem(item: Item, index: number): void {
    const from = items.indexOf(item);
    if (from < 0 || from === index || index < 0 || index >= items.length) {
      return;
    }
    const target = items[index];
    items.splice(from, 1);
    items.splice(index, 0, item);
    tiles.insertBefore(item.tile, from < index ? target.tile.nextSibling : target.tile);
    renumber();
  }

  function itemAt(x: number, y: number): Item | null {
    for (const item of items) {
      const rect = item.tile.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return item;
      }
    }
    return null;
  }

  function startReorder(item: Item, event: PointerEvent): void {
    if (uploading || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    event.preventDefault();
    item.tile.classList.add("dragging");
    let pointerX = event.clientX;
    let pointerY = event.clientY;

    const follow = (): void => {
      const target = itemAt(pointerX, pointerY);
      if (target !== null && target !== item) {
        placeItem(item, items.indexOf(target));
      }
    };
    // Die Seite scrollt mit, solange der Finger am Rand liegt; sonst käme man bei vielen
    // Seiten nicht bis zum Ziel.
    let frame = 0;
    const autoScroll = (): void => {
      if (pointerY < EDGE_ZONE) {
        window.scrollBy(0, -SCROLL_STEP);
      } else if (pointerY > window.innerHeight - EDGE_ZONE) {
        window.scrollBy(0, SCROLL_STEP);
      }
      follow();
      frame = requestAnimationFrame(autoScroll);
    };
    const onMove = (moved: PointerEvent): void => {
      pointerX = moved.clientX;
      pointerY = moved.clientY;
      follow();
    };
    const onEnd = (): void => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onEnd);
      document.removeEventListener("pointercancel", onEnd);
      item.tile.classList.remove("dragging");
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onEnd);
    document.addEventListener("pointercancel", onEnd);
    frame = requestAnimationFrame(autoScroll);
  }

  // ---------- Zuschnitt ----------

  function openCropper(item: Item, opener: HTMLElement): void {
    const edit: Edit = { rotation: item.edit.rotation, crop: { ...item.edit.crop } };

    const renderStage = (): HTMLCanvasElement => {
      const canvas = renderEdited(
        item.thumb.canvas,
        item.thumb.width,
        item.thumb.height,
        { rotation: edit.rotation, crop: { ...FULL_CROP } },
        THUMB_LIMIT,
      );
      canvas.className = "crop-image";
      return canvas;
    };

    const shade = h("div", { class: "crop-shade" });
    const box = h(
      "div",
      { class: "crop-box" },
      ...(Object.keys(CORNERS) as (keyof typeof CORNERS)[]).map((corner) => {
        const handle = h("button", {
          type: "button",
          class: "crop-handle",
          "data-handle": corner,
          "aria-label": CORNERS[corner],
        });
        handle.addEventListener("keydown", (event) => {
          const arrow = ARROWS[event.key];
          if (arrow === undefined) {
            return;
          }
          event.preventDefault();
          edit.crop = adjustCrop(edit.crop, corner, arrow[0] * KEY_STEP, arrow[1] * KEY_STEP);
          placeBox();
        });
        return handle;
      }),
    );
    let image = renderStage();
    const frame = h(
      "div",
      { class: "crop-frame" },
      image,
      h("div", { class: "crop-mask" }, shade),
      box,
    );

    function placeBox(): void {
      const { x, y, width, height } = edit.crop;
      for (const element of [box, shade]) {
        element.style.left = `${x * 100}%`;
        element.style.top = `${y * 100}%`;
        element.style.width = `${width * 100}%`;
        element.style.height = `${height * 100}%`;
      }
    }

    function layoutStage(): void {
      frame.style.setProperty("--ratio", String(image.width / image.height));
      placeBox();
    }

    function redrawStage(): void {
      const next = renderStage();
      image.replaceWith(next);
      image = next;
      layoutStage();
    }

    box.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) {
        return;
      }
      const rect = frame.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        return;
      }
      event.preventDefault();
      const grabbed = (event.target as HTMLElement).closest<HTMLElement>("[data-handle]");
      const handle = (grabbed?.dataset.handle ?? "move") as Handle;
      const origin = { ...edit.crop };
      const startX = event.clientX;
      const startY = event.clientY;
      const onMove = (moved: PointerEvent): void => {
        edit.crop = adjustCrop(
          origin,
          handle,
          (moved.clientX - startX) / rect.width,
          (moved.clientY - startY) / rect.height,
        );
        placeBox();
      };
      const onEnd = (): void => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onEnd);
        document.removeEventListener("pointercancel", onEnd);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    });

    const behind = [...view.children];
    const dialog = h("div", {
      class: "cropper",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": `Seite ${items.indexOf(item) + 1} zuschneiden`,
    });

    function close(apply: boolean): void {
      dialog.remove();
      for (const element of behind) {
        element.toggleAttribute("inert", false);
      }
      if (apply) {
        item.edit = edit;
        renderPreview(item);
      }
      opener.focus();
    }

    const rotate = h("button", { type: "button", class: "btn" }, "Drehen");
    rotate.addEventListener("click", () => {
      const turned = rotateClockwise(edit);
      edit.rotation = turned.rotation;
      edit.crop = turned.crop;
      redrawStage();
    });
    const reset = h("button", { type: "button", class: "btn" }, "Zuschnitt zurücksetzen");
    reset.addEventListener("click", () => {
      edit.crop = { ...FULL_CROP };
      placeBox();
    });
    const abort = h("button", { type: "button", class: "btn" }, "Abbrechen");
    abort.addEventListener("click", () => close(false));
    const done = h("button", { type: "button", class: "btn primary" }, "Fertig");
    done.addEventListener("click", () => close(true));
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        close(false);
      }
    });

    dialog.append(
      h("div", { class: "crop-stage" }, frame),
      h("div", { class: "actions" }, rotate, reset, abort, done),
    );
    // Solange der Dialog offen ist, soll nichts dahinter Fokus oder Antippen bekommen.
    for (const element of behind) {
      element.toggleAttribute("inert", true);
    }
    view.append(dialog);
    layoutStage();
    done.focus();
  }

  // ---------- Kacheln ----------

  function addItem(file: File, thumb: Thumbnail, text: string | null): void {
    const number = h("span", { class: "tile-number" });
    const handle = h("button", { type: "button", class: "tile-handle", title: "Ziehen" }, "⠿");
    const crop = h("button", { type: "button", class: "btn icon", title: "Zuschneiden" }, "✂");
    const rotate = h("button", { type: "button", class: "btn icon", title: "Drehen" }, "⟳");
    const remove = h("button", { type: "button", class: "btn icon danger", title: "Entfernen" }, "✕");
    const tile = h(
      "li",
      { class: "tile" },
      h("div", { class: "tile-thumb" }, handle, number),
      h("div", { class: "tile-actions" }, crop, rotate, remove),
    );
    const item: Item = {
      file,
      text,
      thumb,
      edit: unedited(),
      tile,
      number,
      handle,
      crop,
      rotate,
      remove,
      preview: null,
    };

    handle.addEventListener("pointerdown", (event) => startReorder(item, event));
    handle.addEventListener("keydown", (event) => {
      const arrow = ARROWS[event.key];
      if (arrow === undefined || uploading) {
        return;
      }
      event.preventDefault();
      placeItem(item, items.indexOf(item) + (arrow[0] + arrow[1]));
      handle.focus();
    });
    crop.addEventListener("click", () => openCropper(item, crop));
    rotate.addEventListener("click", () => {
      item.edit = rotateClockwise(item.edit);
      renderPreview(item);
    });
    remove.addEventListener("click", () => {
      const index = items.indexOf(item);
      items.splice(index, 1);
      tile.remove();
      renumber();
      refreshSummary();
      (items[index] ?? items[index - 1])?.remove.focus();
    });

    items.push(item);
    tiles.append(tile);
    renderPreview(item);
    renumber();
  }

  /** `texts` gehören index-weise zu `chosen`; ohne Eintrag hat die Seite keinen Text. */
  async function addFiles(
    chosen: File[],
    texts: (string | null)[] = [],
    notes: string[] = [],
  ): Promise<void> {
    setBusy(true);
    error.textContent = "";
    let unreadable = 0;
    let skipped = 0;
    for (const [index, file] of chosen.entries()) {
      if (items.length >= MAX_PAGES) {
        skipped += 1;
        continue;
      }
      summary.textContent = `Foto ${index + 1} von ${chosen.length} wird vorbereitet …`;
      try {
        const thumb = await makeThumbnail(file);
        if (!active()) {
          return;
        }
        addItem(file, thumb, texts[index] ?? null);
      } catch {
        unreadable += 1;
      }
    }
    setBusy(false);
    if (unreadable > 0) {
      notes.push(
        unreadable === 1
          ? "Ein Foto ließ sich nicht lesen."
          : `${unreadable} Fotos ließen sich nicht lesen.`,
      );
    }
    if (skipped > 0) {
      notes.push(
        `Ein Buch hat höchstens ${MAX_PAGES} Seiten. ${
          skipped === 1 ? "Ein Foto wurde" : `${skipped} Fotos wurden`
        } nicht übernommen.`,
      );
    }
    error.textContent = notes.join(" ");
    refreshSummary();
  }

  files.addEventListener("change", () => {
    // Zuerst kopieren: Das Zurücksetzen des Felds leert auch die Liste, die es zeigt.
    const chosen = [...(files.files ?? [])];
    files.value = "";
    if (chosen.length > 0) {
      void addFiles(chosen);
    }
  });

  // ---------- PDF ----------

  async function closePdf(): Promise<void> {
    const open = pdf;
    pdf = null;
    pdfPanel.hidden = true;
    await open?.doc.destroy().catch(() => undefined);
  }

  function closeLink(): void {
    link = null;
    pdfPanel.hidden = true;
  }

  async function openChosenPdf(file: File): Promise<void> {
    setBusy(true);
    error.textContent = "";
    summary.textContent = "Das PDF wird geöffnet …";
    await closePdf();
    closeLink();
    let doc: PdfDocument;
    try {
      doc = await openPdf(file);
    } catch (cause) {
      if (active()) {
        setBusy(false);
        error.textContent = describePdfFailure(cause);
        refreshSummary();
      }
      return;
    }
    if (!active()) {
      void doc.destroy();
      return;
    }
    // Ob das PDF Text hat, entscheidet über die Checkbox; die Suche endet bei der ersten Seite mit Text.
    let hasText = false;
    for (let number = 1; number <= doc.pageCount && !hasText && active(); number += 1) {
      summary.textContent = `Seite ${number} von ${doc.pageCount} wird auf Text geprüft …`;
      try {
        hasText = (await doc.text(number)) !== "";
      } catch {
        // Eine Seite, deren Text sich nicht lesen lässt, zählt als Seite ohne Text.
      }
    }
    if (!active()) {
      void doc.destroy();
      return;
    }
    pdf = { doc, hasText };
    pdfField.after(pdfPanel);
    linkTerms.hidden = true;
    pdfText.checked = true;
    pdfTextOption.hidden = !hasText;
    rangeFrom.value = "";
    rangeTo.value = "";
    pdfPanel.hidden = false;
    setBusy(false);
    refreshSummary();
  }

  async function takePdf(): Promise<void> {
    const open = pdf;
    if (open === null || preparing || uploading) {
      return;
    }
    const [first, last] = selectedRange();
    const total = last - first + 1;
    const withText = open.hasText && pdfText.checked;
    setBusy(true);
    error.textContent = "";
    const bar = h("progress", { max: String(total), value: "0" });
    pdfStatus.after(bar);
    const rendered: File[] = [];
    const texts: (string | null)[] = [];
    try {
      for (let number = first; number <= last; number += 1) {
        const done = number - first;
        bar.value = done;
        pdfStatus.textContent = `Seite ${done + 1} von ${total} wird aus dem PDF gelesen …`;
        const image = await open.doc.render(number);
        let text: string | null = null;
        if (withText) {
          try {
            text = (await open.doc.text(number)) || null;
          } catch {
            // Ohne lesbaren Text bleibt die Seite ohne Vorlesetext.
          }
        }
        if (!active()) {
          return;
        }
        rendered.push(new File([image], `seite-${number}.jpg`, { type: "image/jpeg" }));
        texts.push(text);
      }
    } catch {
      bar.remove();
      if (active()) {
        setBusy(false);
        error.textContent = "Eine Seite ließ sich nicht aus dem PDF lesen. Es wurde nichts übernommen.";
        refreshSummary();
      }
      return;
    }
    bar.remove();
    await closePdf();
    await addFiles(rendered, texts);
  }

  // ---------- Bibliothek ----------

  async function loadLink(): Promise<void> {
    if (preparing || uploading) {
      return;
    }
    error.textContent = "";
    const book = parseLibraryLink(linkInput.value);
    if (book === null) {
      error.textContent = UNKNOWN_LINK;
      return;
    }
    setBusy(true);
    summary.textContent = `Das Buch wird bei der Bibliothek geladen (${book.library}) …`;
    await closePdf();
    closeLink();
    let manifest: Manifest;
    try {
      manifest = await loadManifest(book.manifestUrl);
    } catch {
      if (active()) {
        setBusy(false);
        error.textContent = "Das Buch ließ sich bei der Bibliothek nicht laden.";
        refreshSummary();
      }
      return;
    }
    if (!active()) {
      return;
    }
    link = manifest;
    if (title.value.trim() === "") {
      title.value = manifest.title;
    }
    linkRights.textContent = `Rechte: ${manifest.rights || "Das Manifest nennt keine."}`;
    linkNotice.textContent = `Hinweis: ${manifest.notice || "Das Manifest nennt keinen."}`;
    linkWarning.hidden = !isInCopyright(manifest.rights);
    linkTerms.hidden = false;
    pdfTextOption.hidden = true;
    rangeFrom.value = "";
    rangeTo.value = "";
    library.append(pdfPanel);
    pdfPanel.hidden = false;
    setBusy(false);
    refreshSummary();
  }

  async function takeLink(): Promise<void> {
    const open = link;
    if (open === null || preparing || uploading) {
      return;
    }
    if (isInCopyright(open.rights) && !window.confirm(PROTECTED_CONFIRM)) {
      return;
    }
    const [first, last] = selectedRange();
    const total = last - first + 1;
    setBusy(true);
    error.textContent = "";
    const bar = h("progress", { max: String(total), value: "0" });
    pdfStatus.after(bar);
    const loaded: File[] = [];
    const failed: number[] = [];
    for (let number = first; number <= last; number += 1) {
      const done = number - first;
      bar.value = done;
      pdfStatus.textContent = `Seite ${done + 1} von ${total} wird bei der Bibliothek geladen …`;
      try {
        const image = await loadImage(open.pages[number - 1].url);
        if (!active()) {
          return;
        }
        loaded.push(
          new File([image.blob], `seite-${number}.${image.extension}`, { type: image.blob.type }),
        );
      } catch {
        if (!active()) {
          return;
        }
        failed.push(number);
      }
    }
    bar.remove();
    const skipped =
      failed.length === 0
        ? []
        : [
            `${failed.length === 1 ? "Eine Seite ließ" : `${failed.length} Seiten ließen`} sich nicht laden und ${
              failed.length === 1 ? "wurde" : "wurden"
            } übersprungen (Seite ${failed.join(", ")}).`,
          ];
    if (loaded.length === 0) {
      setBusy(false);
      error.textContent = `${skipped.join(" ")} Es wurde nichts übernommen.`;
      refreshSummary();
      return;
    }
    closeLink();
    await addFiles(loaded, [], skipped);
  }

  linkLoad.addEventListener("click", () => void loadLink());
  linkInput.addEventListener("keydown", (event) => {
    // Enter im Linkfeld lädt das Buch, es schickt nicht das Formular ab.
    if (event.key === "Enter") {
      event.preventDefault();
      void loadLink();
    }
  });

  pdfInput.addEventListener("change", () => {
    const chosen = pdfInput.files?.[0];
    pdfInput.value = "";
    if (chosen !== undefined) {
      void openChosenPdf(chosen);
    }
  });
  take.addEventListener("click", () => void (link === null ? takePdf() : takeLink()));
  rangeFrom.addEventListener("change", refreshRange);
  rangeTo.addEventListener("change", refreshRange);

  // ---------- Hochladen ----------

  function showProgress(done: number, total: number, next = 0): void {
    progress.max = total;
    progress.value = done;
    if (next === 0) {
      progressText.textContent = `${done} von ${total} Seiten hochgeladen`;
    } else {
      const first = done + 1;
      const last = done + next;
      progressText.textContent = `Seite ${first === last ? first : `${first}–${last}`} von ${total} wird hochgeladen …`;
    }
  }

  function setUploading(on: boolean): void {
    uploading = on;
    fields.disabled = on;
    progressBox.hidden = !on;
    cancel.disabled = false;
  }

  /**
   * Speichert die Texte aus dem PDF nacheinander. Die Seiten in der Antwort des letzten
   * Stapels stehen in `index`-Reihenfolge und entsprechen den Einträgen des Editors.
   * Gibt zurück, bei wie vielen Seiten der Text fehlt.
   */
  async function saveTexts(pages: Item[], latest: BookWithPages | null): Promise<number> {
    const wanted = pages.flatMap((page, position) =>
      page.text === null ? [] : [{ position, text: page.text }],
    );
    if (wanted.length === 0) {
      return 0;
    }
    const stored = [...(latest?.pages ?? [])].sort((a, b) => a.index - b.index);
    if (stored.length !== pages.length) {
      return wanted.length;
    }
    let missing = 0;
    for (const { position, text } of wanted) {
      try {
        await updatePage(stored[position].id, { text, question: null });
      } catch {
        missing += 1;
      }
    }
    return missing;
  }

  /** Das Buch steht, nur Texte fehlen: Die Seite bleibt stehen und führt zum Buch. */
  function showMissingTexts(bookId: string, missing: number): void {
    error.replaceChildren(
      missing === 1
        ? "Das Buch ist angelegt, aber bei einer Seite fehlt der Text aus dem PDF. "
        : `Das Buch ist angelegt, aber bei ${missing} Seiten fehlen die Texte aus dem PDF. `,
      h("a", { href: `#/books/${encodeURIComponent(bookId)}` }, "Zum Buch"),
    );
    setUploading(false);
    // Das Buch gibt es schon; ein zweites Hochladen würde es doppeln.
    fields.disabled = true;
  }

  async function upload(name: string): Promise<void> {
    const pages = [...items];
    const stopped = (): boolean => cancelled || !active();
    cancelled = false;
    error.textContent = "";
    setUploading(true);
    showProgress(0, pages.length);

    let created: Book | null = null;
    let latest: BookWithPages | null = null;
    let complete = false;
    let failure = "";
    // Schließt der Tab mitten im Hochladen, bleibt sonst ein halbes Buch zurück.
    const abandon = (): void => {
      if (created !== null && !complete) {
        deleteBook(created.id, { keepalive: true }).catch(() => undefined);
      }
    };
    window.addEventListener("pagehide", abandon);
    try {
      created = await createBook(name);
      for (let start = 0; start < pages.length && !stopped(); start += BATCH_SIZE) {
        const batch = pages.slice(start, start + BATCH_SIZE);
        showProgress(start, pages.length, batch.length);
        const images: Blob[] = [];
        for (const page of batch) {
          images.push(await renderUpload(page.file, page.edit));
        }
        if (stopped()) {
          break;
        }
        latest = await uploadPages(created.id, images);
        showProgress(start + batch.length, pages.length);
      }
      complete = !stopped();
    } catch (cause) {
      failure = describeFailure(cause);
    }
    window.removeEventListener("pagehide", abandon);

    if (complete && created !== null) {
      const missing = await saveTexts(pages, latest);
      if (missing > 0) {
        if (active()) {
          showMissingTexts(created.id, missing);
        }
        return;
      }
      window.location.hash = `#/books/${encodeURIComponent(created.id)}`;
      return;
    }

    // Abgebrochen oder gescheitert: Das angelegte Buch verschwindet wieder.
    let removed = true;
    if (created !== null) {
      try {
        await deleteBook(created.id);
      } catch (cause) {
        // 404 heißt: Es ist schon weg.
        removed = cause instanceof ApiError && cause.status === 404;
      }
    }
    if (!active()) {
      return;
    }
    const message = failure !== "" ? failure : "Abgebrochen. Es wurde kein Buch angelegt.";
    error.textContent = removed
      ? message
      : `${message} Das halb angelegte Buch ließ sich nicht entfernen. Bitte auf der Startseite löschen.`;
    setUploading(false);
  }

  cancel.addEventListener("click", () => {
    cancelled = true;
    cancel.disabled = true;
    // Der laufende Stapel wird noch zu Ende hochgeladen; dann räumt `upload` auf.
    progressText.textContent = "Wird abgebrochen …";
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (preparing || uploading || fields.disabled) {
      return;
    }
    const name = title.value.trim();
    if (name === "") {
      error.textContent = "Bitte einen Titel eingeben.";
      title.focus();
      return;
    }
    if (items.length === 0) {
      error.textContent = "Bitte mindestens ein Foto wählen.";
      return;
    }
    void upload(name);
  });

  function showForm(): void {
    view.replaceChildren(
      h("div", { class: "toolbar" }, back),
      h("h1", {}, "Buch importieren"),
      form,
    );
    refreshSummary();
  }

  function showFailure(): void {
    const retry = h("button", { type: "button", class: "btn" }, "Noch einmal versuchen");
    retry.addEventListener("click", () => void check());
    view.replaceChildren(
      h("p", { class: "error", role: "alert" }, "Die Seite konnte nicht geladen werden."),
      retry,
    );
  }

  /** Ohne Owner-Cookie antwortet `GET /api/books` mit 404; dann gibt es hier nichts zu tun. */
  async function check(): Promise<void> {
    view.replaceChildren(h("p", { class: "hint", role: "status" }, "Lädt …"));
    try {
      await listBooks();
    } catch (cause) {
      if (!active()) {
        return;
      }
      if (cause instanceof ApiError && cause.status === 404) {
        window.location.replace("#/");
      } else {
        showFailure();
      }
      return;
    }
    if (active()) {
      showForm();
    }
  }

  void check();
}
