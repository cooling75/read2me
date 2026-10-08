import "../styles/read.css";
import type { BookWithPages, Page } from "../lib/api";
import { pickWidth, preloadBook, revokeAll } from "../lib/preload";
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
  let latest: { page: number; peers: number } | null = null;
  let connected = false;
  let onKey: ((event: KeyboardEvent) => void) | null = null;

  const end = (reason: string) => {
    if (ended) {
      return;
    }
    ended = true;
    if (onKey !== null) {
      document.removeEventListener("keydown", onKey);
    }
    revokeAll(urls);
    urls = [];
    showEnd(root, reason);
  };

  const loading = h("progress", { max: "1", value: "0", "aria-label": "Buch wird geladen" });
  root.replaceChildren(
    h("main", { class: "end" }, h("p", {}, "Das Buch wird geladen …"), loading),
  );

  let invite: Invite;
  let book: BookWithPages;
  try {
    invite = await getJson<Invite>("/api/invite", token);
    book = await getJson<BookWithPages>(`/api/books/${encodeURIComponent(invite.book_id)}`, token);
  } catch {
    end("invalid_token");
    return;
  }

  const onMessage = (message: ServerMessage) => {
    if (message.type === "state") {
      latest = { page: message.page, peers: message.peers };
      view?.setState(latest);
    } else if (message.type === "point") {
      view?.showPoint(message);
    } else if (message.type === "wave") {
      view?.showWave();
    }
  };

  const sync: Sync = connectSync({
    sessionId: invite.session_id,
    token,
    onMessage,
    onConnection: (value) => {
      connected = value;
      view?.setConnected(value);
    },
    onEnd: end,
  });

  try {
    urls = await preloadBook(book.pages, token, pickWidth(), (done, total) => {
      loading.value = total === 0 ? 1 : done / total;
    });
  } catch {
    sync.leave();
    end("load_failed");
    return;
  }
  if (ended) {
    revokeAll(urls);
    urls = [];
    return;
  }

  view = buildView(root, invite.role, book, urls, {
    turn: (page) => sync.send({ type: "turn", page }),
    point: (point) => sync.send({ type: "point", ...point }),
    wave: () => sync.send({ type: "wave" }),
    leave: () => {
      sync.leave();
      end("closed");
    },
  });
  onKey = view.onKey;
  if (onKey !== null) {
    document.addEventListener("keydown", onKey);
  }
  view.setConnected(connected);
  if (latest !== null) {
    view.setState(latest);
  }
}

interface Actions {
  turn: (page: number) => void;
  point: (point: Point) => void;
  wave: () => void;
  leave: () => void;
}

interface View {
  setState: (state: { page: number; peers: number }) => void;
  setConnected: (connected: boolean) => void;
  showPoint: (point: Point) => void;
  showWave: () => void;
  onKey: ((event: KeyboardEvent) => void) | null;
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
    root.replaceChildren(h("main", { class: "child" }, art, exit, hint));
    setPage(0);
    return {
      setState: ({ page }) => setPage(Math.min(page, pages.length - 1)),
      setConnected: (connected) => {
        hint.hidden = connected;
      },
      showPoint,
      showWave,
      onKey: null,
    };
  }

  const text = h("p", { class: "story" });
  const askText = h("span");
  const ask = h("div", { class: "ask" }, h("span", {}, h("b", {}, "Mitmachen"), askText));
  const counter = h("span", { class: "counter" });
  const previous = h("button", { class: "turn", type: "button" }, "← Zurück");
  const next = h("button", { class: "turn next", type: "button" }, "Weiter →");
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
      h("header", { class: "bar" }, h("span", { class: "title" }, book.title), pill),
      art,
      h("section", { class: "text" }, text, ask),
      h("footer", { class: "controls" }, previous, counter, next),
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
  };
  render(0);

  return {
    setState: ({ page, peers }) => {
      render(Math.min(page, pages.length - 1));
      pill.classList.toggle("live", peers > 1);
      pillLabel.data = peers > 1 ? "Live" : "Wartet auf Zuhörer";
    },
    setConnected: (connected) => {
      hint.hidden = connected;
    },
    showPoint,
    showWave,
    onKey: (event) => {
      if (event.key === "ArrowRight" || event.key === " ") {
        event.preventDefault();
        go(1);
      } else if (event.key === "ArrowLeft") {
        go(-1);
      }
    },
  };
}
