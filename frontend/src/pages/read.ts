import "../styles/read.css";
import type { Book, BookWithPages, Page } from "../lib/api";
import { fetchImage, pickWidth, preloadBook, revokeAll } from "../lib/preload";
import { connectSync } from "../lib/ws";
import type { ServerMessage, Sync } from "../lib/ws";

interface Invite {
  session_id: string;
  book_id: string;
  role: "reader" | "listener";
}

type Point = { x: number; y: number };

const END_MESSAGES: Record<string, string> = {
  session_closed: "Das Vorlesen ist zu Ende.",
  invalid_token: "Dieser Link ist nicht mehr gültig.",
  expired_token: "Dieser Link ist abgelaufen.",
  closed: "Du hast das Vorlesen verlassen.",
  load_failed: "Das Buch konnte nicht geladen werden.",
};

const SPOT_MS = 1700;
const HEART_MS = 1500;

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

/** Der Token aus `/invite/{token}`, sonst `null`. */
export function tokenFromPath(pathname: string): string | null {
  const match = /^\/invite\/([^/]+)$/.exec(pathname);
  return match === null ? null : decodeURIComponent(match[1]);
}

/**
 * Das Rechteck, das ein Bild mit dem Seitenverhältnis `ratio` in einer Fläche `box` einnimmt,
 * wenn es ganz sichtbar bleibt (`object-fit: contain`).
 */
export function contentRect(
  box: { width: number; height: number },
  ratio: number,
): { left: number; top: number; width: number; height: number } {
  if (box.width / box.height > ratio) {
    const width = box.height * ratio;
    return { left: (box.width - width) / 2, top: 0, width, height: box.height };
  }
  const height = box.width / ratio;
  return { left: 0, top: (box.height - height) / 2, width: box.width, height };
}

async function getJson<T>(path: string, token: string): Promise<T> {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export function mount(root: HTMLElement): void {
  const token = tokenFromPath(window.location.pathname);
  if (token === null) {
    showEnd(root, "invalid_token");
    return;
  }
  root.replaceChildren();
  root.className = "read";
  void run(root, token);
}

function showEnd(root: HTMLElement, reason: string): void {
  root.replaceChildren(
    h(
      "main",
      { class: "end" },
      h("p", {}, END_MESSAGES[reason] ?? END_MESSAGES.session_closed),
    ),
  );
}

async function run(root: HTMLElement, token: string): Promise<void> {
  let urls: string[] = [];
  let ended = false;
  let view: View | null = null;
  let latest: StateMessage | null = null;
  let connected = false;
  let onKey: ((event: KeyboardEvent) => void) | null = null;
  /** Das Buch, das gerade angezeigt oder geladen wird. */
  let target = "";
  /** Zählt die Ladevorgänge; ein älterer gibt sein Ergebnis wieder frei (der neueste gewinnt). */
  let generation = 0;

  const detach = () => {
    if (onKey !== null) {
      document.removeEventListener("keydown", onKey);
      onKey = null;
    }
    view?.destroy();
    view = null;
    revokeAll(urls);
    urls = [];
  };

  const end = (reason: string) => {
    if (ended) {
      return;
    }
    ended = true;
    generation += 1;
    detach();
    showEnd(root, reason);
  };

  let sync: Sync | null = null;

  const load = async (bookId: string, first: boolean): Promise<void> => {
    const mine = ++generation;
    target = bookId;
    detach();
    const loading = h("progress", { max: "1", value: "0", "aria-label": "Buch wird geladen" });
    root.replaceChildren(
      h("main", { class: "end" }, h("p", {}, "Das Buch wird geladen …"), loading),
    );

    let book: BookWithPages;
    let loaded: string[];
    let stage = "invalid_token";
    try {
      book = await getJson<BookWithPages>(`/api/books/${encodeURIComponent(bookId)}`, token);
      if (mine !== generation) {
        return;
      }
      stage = "load_failed";
      loaded = await preloadBook(book.pages, token, pickWidth(), (done, total) => {
        loading.value = total === 0 ? 1 : done / total;
      });
    } catch {
      if (mine === generation) {
        sync?.leave();
        end(first ? stage : "load_failed");
      }
      return;
    }
    if (mine !== generation) {
      revokeAll(loaded);
      return;
    }

    urls = loaded;
    view = buildView(root, role, book, urls, {
      turn: (page) => sync?.send({ type: "turn", page }),
      point: (point) => sync?.send({ type: "point", ...point }),
      wave: () => sync?.send({ type: "wave" }),
      shelf: () => sync?.send({ type: "shelf" }),
      open: (id) => sync?.send({ type: "open", book_id: id }),
      wish: (id) => sync?.send({ type: "wish", book_id: id }),
      leave: () => {
        sync?.leave();
        end("closed");
      },
      token,
    });
    onKey = view.onKey;
    if (onKey !== null) {
      document.addEventListener("keydown", onKey);
    }
    view.setConnected(connected);
    if (latest !== null) {
      view.setState(latest);
    }
  };

  root.replaceChildren(
    h("main", { class: "end" }, h("p", {}, "Das Buch wird geladen …"), h("progress", { max: "1", value: "0" })),
  );

  let invite: Invite;
  try {
    invite = await getJson<Invite>("/api/invite", token);
  } catch {
    end("invalid_token");
    return;
  }
  const role = invite.role;
  target = invite.book_id;

  const onMessage = (message: ServerMessage) => {
    if (message.type === "state") {
      latest = message;
      if (message.book_id !== target) {
        void load(message.book_id, false);
      } else {
        view?.setState(message);
      }
    } else if (message.type === "point") {
      view?.showPoint(message);
    } else if (message.type === "wave") {
      view?.showWave();
    } else if (message.type === "wish") {
      view?.showWish(message.book_id);
    }
  };

  sync = connectSync({
    sessionId: invite.session_id,
    token,
    onMessage,
    onConnection: (value) => {
      connected = value;
      view?.setConnected(value);
    },
    onEnd: end,
  });

  await load(invite.book_id, true);
}

type StateMessage = Extract<ServerMessage, { type: "state" }>;

interface Actions {
  turn: (page: number) => void;
  point: (point: Point) => void;
  wave: () => void;
  shelf: () => void;
  open: (bookId: string) => void;
  wish: (bookId: string) => void;
  leave: () => void;
  token: string;
}

interface View {
  setState: (state: { page: number; peers: number; shelf: boolean }) => void;
  setConnected: (connected: boolean) => void;
  showPoint: (point: Point) => void;
  showWave: () => void;
  showWish: (bookId: string) => void;
  /** Gibt die Titelbilder des Regals frei. */
  destroy: () => void;
  onKey: ((event: KeyboardEvent) => void) | null;
}

interface Shelf {
  element: HTMLElement;
  setOpen: (open: boolean) => void;
  showWish: (bookId: string) => void;
  destroy: () => void;
}

/** Das Regal beider Rollen: Titelbilder aus `GET /api/shelf`, Titel nur als Text. */
function buildShelf(
  reader: boolean,
  currentId: string,
  actions: Pick<Actions, "open" | "wish" | "token">,
): Shelf {
  const status = h("p", { class: "shelf-status", role: "status" });
  const note = h("p", { class: "shelf-note", role: "status" });
  note.hidden = true;
  const grid = h("ul", { class: "shelf-grid" });
  const readButton = h("button", { class: "shelf-read", type: "button" });
  readButton.hidden = true;
  const back = h("button", { class: "shelf-back", type: "button" }, "Zurück zum Buch");
  back.addEventListener("click", () => actions.open(currentId));
  const bar = h("div", { class: "shelf-actions" }, readButton, back);
  const element = h(
    "section",
    { class: "shelf", "aria-label": "Bücherregal" },
    h("h2", {}, "Bücherregal"),
    note,
    status,
    grid,
  );
  if (reader) {
    element.append(bar);
  }
  element.hidden = true;

  let generation = 0;
  let books: Book[] = [];
  let covers: string[] = [];
  let selected: string | null = null;
  let wished: string | null = null;
  const tiles = new Map<string, HTMLElement>();

  const titleOf = (id: string) => books.find((book) => book.id === id)?.title ?? "";

  const showHearts = () => {
    for (const [id, tile] of tiles) {
      tile.classList.toggle("wished", id === wished);
      const heart = tile.querySelector<HTMLElement>(".shelf-heart");
      if (heart !== null) {
        heart.hidden = id !== wished;
      }
    }
    if (reader && wished !== null && books.some((book) => book.id === wished)) {
      note.textContent = `Gewünscht: ${titleOf(wished)}`;
      note.hidden = false;
    }
  };

  const select = (id: string) => {
    selected = id;
    for (const [bookId, tile] of tiles) {
      tile.classList.toggle("selected", bookId === id);
      tile.setAttribute("aria-pressed", String(bookId === id));
    }
    // Der Hinweis gilt bis zur nächsten Wahl.
    note.hidden = true;
    readButton.textContent = `„${titleOf(id)}“ lesen`;
    readButton.hidden = false;
  };

  readButton.addEventListener("click", () => {
    if (selected !== null) {
      actions.open(selected);
    }
  });

  const build = (book: Book): HTMLElement => {
    const picture = h("img", { class: "shelf-cover", alt: "" });
    const heart = h("span", { class: "shelf-heart", "aria-label": "Gewünscht" }, "♥");
    heart.hidden = true;
    const children: (Node | string)[] = [
      h("span", { class: "shelf-frame" }, picture, heart),
      h("span", { class: "shelf-title" }, book.title),
    ];
    if (book.id === currentId) {
      children.push(h("span", { class: "shelf-badge" }, "Gerade gelesen"));
    }
    const tile = reader
      ? h("button", { class: "shelf-tile", type: "button", "aria-pressed": "false" }, ...children)
      : h("div", { class: "shelf-tile" }, ...children);
    tile.addEventListener("click", () => (reader ? select(book.id) : actions.wish(book.id)));
    tiles.set(book.id, tile);
    return tile;
  };

  const load = async (mine: number) => {
    status.textContent = "Das Regal wird geladen …";
    status.hidden = false;
    let list: Book[];
    try {
      list = await getJson<Book[]>("/api/shelf", actions.token);
    } catch {
      if (mine === generation) {
        status.textContent = "Das Regal konnte nicht geladen werden.";
      }
      return;
    }
    if (mine !== generation) {
      return;
    }
    books = list;
    status.hidden = list.length > 0;
    if (list.length === 0) {
      status.textContent = "Im Regal steht noch kein Buch.";
    }
    grid.replaceChildren(...list.map((book) => h("li", {}, build(book))));
    showHearts();
    await Promise.all(
      list.map(async (book) => {
        try {
          const url = await fetchImage(
            `/media/books/${encodeURIComponent(book.id)}/0_480.webp`,
            actions.token,
          );
          if (mine !== generation) {
            URL.revokeObjectURL(url);
            return;
          }
          covers.push(url);
          tiles.get(book.id)?.querySelector<HTMLImageElement>(".shelf-cover")?.setAttribute("src", url);
        } catch {
          // Ohne Titelbild bleibt der Titel als Text.
        }
      }),
    );
  };

  const clear = () => {
    generation += 1;
    revokeAll(covers);
    covers = [];
    books = [];
    tiles.clear();
    grid.replaceChildren();
    selected = null;
    wished = null;
    note.hidden = true;
    readButton.hidden = true;
  };

  return {
    element,
    setOpen: (open) => {
      if (open === !element.hidden) {
        return;
      }
      clear();
      element.hidden = !open;
      if (open) {
        void load(generation);
      }
    },
    showWish: (bookId) => {
      if (element.hidden) {
        return;
      }
      wished = bookId;
      showHearts();
    },
    destroy: clear,
  };
}

function buildView(
  root: HTMLElement,
  role: Invite["role"],
  book: BookWithPages,
  urls: string[],
  actions: Actions,
): View {
  const pages: Page[] = book.pages;
  const reader = role === "reader";
  let current = 0;

  const image = h("img", { class: "picture", alt: "" });
  const art = h("div", { class: reader ? "art tappable" : "art" }, image);
  const hint = h("p", { class: "hint", role: "status" }, "Verbindung unterbrochen – verbinde neu …");
  hint.hidden = true;

  /** Das Rechteck des Bilds innerhalb von `art`, in Pixeln. */
  const imageRect = () => {
    const page = pages[current];
    const box = art.getBoundingClientRect();
    return contentRect(box, page.width / page.height);
  };

  const place = (element: HTMLElement, x: number, y: number) => {
    const rect = imageRect();
    element.style.left = `${rect.left + x * rect.width}px`;
    element.style.top = `${rect.top + y * rect.height}px`;
  };

  const shelf = buildShelf(reader, book.id, actions);

  const flash = (element: HTMLElement, ms: number) => {
    art.append(element);
    setTimeout(() => element.remove(), ms);
  };

  const showPoint = ({ x, y }: Point) => {
    const spot = h("div", { class: "spot" });
    place(spot, x, y);
    flash(spot, SPOT_MS);
  };

  const showWave = () => {
    const heart = h("div", { class: "heart" }, "♥");
    place(heart, 0.2 + Math.random() * 0.6, 0.4 + Math.random() * 0.4);
    flash(heart, HEART_MS);
  };

  const setPage = (index: number) => {
    current = index;
    const page = pages[index];
    image.src = urls[index];
    art.style.setProperty("--ratio", `${page.width} / ${page.height}`);
  };

  if (!reader) {
    const exit = h("button", { class: "exit", type: "button" }, "Beenden");
    exit.addEventListener("click", (event) => {
      event.stopPropagation();
      actions.leave();
    });
    art.addEventListener("click", () => actions.wave());
    root.replaceChildren(h("main", { class: "child" }, art, exit, shelf.element, hint));
    setPage(0);
    return {
      setState: ({ page, shelf: open }) => {
        setPage(Math.min(page, pages.length - 1));
        shelf.setOpen(open === true);
      },
      setConnected: (connected) => {
        hint.hidden = connected;
      },
      showPoint,
      showWave,
      showWish: shelf.showWish,
      destroy: shelf.destroy,
      onKey: null,
    };
  }

  const text = h("p", { class: "story" });
  const askText = h("span");
  const ask = h("div", { class: "ask" }, h("span", {}, h("b", {}, "Mitmachen"), askText));
  const counter = h("span", { class: "counter" });
  const previous = h("button", { class: "turn", type: "button" }, "← Zurück");
  const next = h("button", { class: "turn next", type: "button" }, "Weiter →");
  const shelfButton = h("button", { class: "bar-shelf", type: "button" }, "Bücherregal");
  shelfButton.addEventListener("click", () => actions.shelf());
  const nextBook = h("button", { class: "next-book", type: "button" }, "Nächstes Buch aussuchen");
  nextBook.addEventListener("click", () => actions.shelf());
  nextBook.hidden = true;
  const pill = h("span", { class: "pill" }, h("i", { class: "led" }), "Wartet auf Zuhörer");
  const pillLabel = pill.lastChild as Text;

  const go = (delta: number) => {
    const target = current + delta;
    if (target >= 0 && target < pages.length) {
      actions.turn(target);
    }
  };
  previous.addEventListener("click", () => go(-1));
  next.addEventListener("click", () => go(1));
  art.addEventListener("click", (event) => {
    const rect = imageRect();
    const box = art.getBoundingClientRect();
    const x = (event.clientX - box.left - rect.left) / rect.width;
    const y = (event.clientY - box.top - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) {
      return;
    }
    showPoint({ x, y });
    actions.point({ x, y });
  });

  root.replaceChildren(
    h(
      "main",
      { class: "reader" },
      h("header", { class: "bar" }, h("span", { class: "title" }, book.title), shelfButton, pill),
      art,
      h("section", { class: "text" }, text, ask, nextBook),
      h("footer", { class: "controls" }, previous, counter, next),
      shelf.element,
      hint,
    ),
  );

  const render = (index: number) => {
    setPage(index);
    const page = pages[index];
    text.textContent = page.text ?? "";
    text.hidden = page.text === null || page.text === "";
    askText.textContent = page.question ?? "";
    ask.hidden = page.question === null || page.question === "";
    counter.textContent = `${index + 1} / ${pages.length}`;
    previous.disabled = index === 0;
    next.disabled = index === pages.length - 1;
    nextBook.hidden = index !== pages.length - 1;
  };
  render(0);

  return {
    setState: ({ page, peers, shelf: open }) => {
      render(Math.min(page, pages.length - 1));
      shelf.setOpen(open === true);
      pill.classList.toggle("live", peers > 1);
      pillLabel.data = peers > 1 ? "Live" : "Wartet auf Zuhörer";
    },
    setConnected: (connected) => {
      hint.hidden = connected;
    },
    showPoint,
    showWave,
    showWish: shelf.showWish,
    destroy: shelf.destroy,
    onKey: (event) => {
      // Bei offenem Regal wäre turn malformed (Sync-Regel 20).
      if (!shelf.element.hidden) {
        return;
      }
      if (event.key === "ArrowRight" || event.key === " ") {
        event.preventDefault();
        go(1);
      } else if (event.key === "ArrowLeft") {
        go(-1);
      }
    },
  };
}
