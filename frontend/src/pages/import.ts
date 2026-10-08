import "../styles/home.css";
import "../styles/import.css";
import { ApiError, createBook, deleteBook, listBooks, uploadPages } from "../lib/api";
import type { Book } from "../lib/api";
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
  const summary = h("p", { class: "hint", role: "status" });
  const tiles = h("ol", { class: "tiles" });
  const error = h("p", { class: "error", role: "alert" });
  const submit = h("button", { type: "submit", class: "btn primary" }, "Buch hochladen");
  const fields = h(
    "fieldset",
    { class: "import-fields" },
    h("div", {}, h("label", { for: "book-title" }, "Titel"), title),
    h("div", {}, h("label", { for: "book-files" }, "Fotos der Seiten"), files),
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

  function refreshSummary(): void {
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

  function addItem(file: File, thumb: Thumbnail): void {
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

  async function addFiles(chosen: File[]): Promise<void> {
    preparing = true;
    files.disabled = true;
    submit.disabled = true;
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
        addItem(file, thumb);
      } catch {
        unreadable += 1;
      }
    }
    preparing = false;
    files.disabled = false;
    submit.disabled = false;
    const notes: string[] = [];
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

  async function upload(name: string): Promise<void> {
    const pages = [...items];
    const stopped = (): boolean => cancelled || !active();
    cancelled = false;
    error.textContent = "";
    setUploading(true);
    showProgress(0, pages.length);

    let created: Book | null = null;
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
        await uploadPages(created.id, images);
        showProgress(start + batch.length, pages.length);
      }
      complete = !stopped();
    } catch (cause) {
      failure = describeFailure(cause);
    }
    window.removeEventListener("pagehide", abandon);

    if (complete && created !== null) {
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
    if (preparing || uploading) {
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
