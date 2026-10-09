import "../styles/home.css";
import { ApiError, getBook, recognizePage, updatePage } from "../lib/api";
import type { BookWithPages, Page } from "../lib/api";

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

/** Die Buch-ID aus `#/books/{book_id}`, sonst `null`. */
export function bookIdFromHash(hash: string): string | null {
  const match = /^#\/books\/([^/?#]+)$/.exec(hash);
  if (match === null) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** Ein leeres Feld wird als `null` gespeichert. */
function textOrNull(value: string): string | null {
  return value.trim() === "" ? null : value;
}

/** Eine Seitenkarte samt dem, was der Sammellauf von ihr braucht. */
interface Card {
  element: HTMLElement;
  /** Gespeicherter Vorlesetext ist `null` und das Feld leer. */
  isEmpty(): boolean;
  /** Erkennt den Text, speichert ihn mit der gespeicherten Frage und zeigt ihn im Feld. */
  recognizeAndSave(): Promise<"recognized" | "no-text" | "failed">;
}

function pageCard(page: Page): Card {
  let saved = page;
  const id = `page-${page.id}`;
  const text = h("textarea", { id: `${id}-text`, name: "text", rows: "4" });
  text.value = page.text ?? "";
  const question = h("textarea", { id: `${id}-question`, name: "question", rows: "2" });
  question.value = page.question ?? "";
  const status = h("span", { class: "hint", role: "status" });
  const save = h("button", { type: "submit", class: "btn primary" }, "Speichern");
  const recognize = h("button", { type: "button", class: "btn" }, "Text erkennen");

  const form = h(
    "form",
    { class: "page-card" },
    h("img", {
      class: "page-image",
      src: `/media/books/${encodeURIComponent(page.book_id)}/${page.index}_480.webp`,
      width: String(page.width),
      height: String(page.height),
      alt: `Seite ${page.index + 1}`,
      loading: "lazy",
    }),
    h(
      "div",
      { class: "fields" },
      h("label", { for: `${id}-text` }, `Vorlesetext, Seite ${page.index + 1}`),
      text,
      h("div", { class: "actions" }, recognize),
      h("label", { for: `${id}-question` }, `Mitmach-Frage, Seite ${page.index + 1}`),
      question,
      h("div", { class: "actions" }, save, status),
    ),
  );
  recognize.addEventListener("click", () => {
    if (text.value.trim() !== "" && !window.confirm("Der vorhandene Text wird ersetzt. Fortfahren?")) {
      return;
    }
    recognize.disabled = true;
    recognize.textContent = "Erkenne …";
    status.className = "hint";
    status.textContent = "";
    recognizePage(page.id).then(
      (recognized) => {
        if (recognized === "") {
          status.textContent = "Kein Text gefunden.";
        } else {
          text.value = recognized;
        }
        recognize.disabled = false;
        recognize.textContent = "Text erkennen";
      },
      () => {
        status.className = "error";
        status.textContent = "Die Texterkennung hat nicht geklappt.";
        recognize.disabled = false;
        recognize.textContent = "Text erkennen";
      },
    );
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    save.disabled = true;
    status.className = "hint";
    status.textContent = "";
    updatePage(page.id, {
      text: textOrNull(text.value),
      question: textOrNull(question.value),
    }).then(
      (stored) => {
        saved = stored;
        text.value = stored.text ?? "";
        question.value = stored.question ?? "";
        status.textContent = "Gespeichert";
        save.disabled = false;
      },
      () => {
        status.className = "error";
        status.textContent = "Das Speichern hat nicht geklappt.";
        save.disabled = false;
      },
    );
  });
  return {
    element: form,
    isEmpty: () => saved.text === null && text.value.trim() === "",
    async recognizeAndSave() {
      try {
        const recognized = await recognizePage(page.id);
        if (recognized === "") {
          return "no-text";
        }
        // Der Lauf fasst nur leere Seiten an: Wurde inzwischen etwas getippt, bleibt es.
        if (!this.isEmpty()) {
          return "no-text";
        }
        saved = await updatePage(page.id, { text: recognized, question: saved.question });
        text.value = saved.text ?? "";
        return "recognized";
      } catch {
        return "failed";
      }
    },
  };
}

function summary(recognized: number, noText: number, failed: number, canceled: boolean): string {
  const counts =
    `${recognized} ${recognized === 1 ? "Seite" : "Seiten"} erkannt, ` +
    `${noText} ohne Text, ${failed} fehlgeschlagen.`;
  return canceled ? `Abgebrochen. ${counts}` : counts;
}

/** Der Knopf „Alle leeren Seiten erkennen“ mit Fortschritt und „Abbrechen“. */
function bulkControls(cards: Card[]): HTMLElement {
  const start = h("button", { type: "button", class: "btn" }, "Alle leeren Seiten erkennen");
  const cancel = h("button", { type: "button", class: "btn" }, "Abbrechen");
  cancel.hidden = true;
  const status = h("span", { class: "hint", role: "status" });
  let canceled = false;

  cancel.addEventListener("click", () => {
    canceled = true;
    cancel.disabled = true;
  });
  start.addEventListener("click", () => {
    void (async () => {
      const queue = cards.filter((card) => card.isEmpty());
      if (queue.length === 0) {
        status.textContent = "Keine leeren Seiten.";
        return;
      }
      start.disabled = true;
      cancel.hidden = false;
      cancel.disabled = false;
      canceled = false;
      const counts = { recognized: 0, "no-text": 0, failed: 0 };
      // Nacheinander, nie parallel; „Abbrechen“ wirkt nach der laufenden Seite.
      for (const [position, card] of queue.entries()) {
        if (canceled) {
          break;
        }
        status.textContent = `Seite ${position + 1} von ${queue.length}`;
        counts[await card.recognizeAndSave()] += 1;
      }
      status.textContent = summary(counts.recognized, counts["no-text"], counts.failed, canceled);
      cancel.hidden = true;
      start.disabled = false;
    })();
  });
  return h("div", { class: "actions bulk" }, start, cancel, status);
}

export function mount(root: HTMLElement): void {
  // Alle späteren Änderungen gehen in diesen Behälter (siehe home.ts).
  const view = h("main", { class: "screen book" });
  root.replaceChildren(view);

  const back = h("a", { class: "btn", href: "#/" }, "Zurück zu den Büchern");
  const bookId = bookIdFromHash(window.location.hash);

  function showError(message: string): void {
    view.replaceChildren(h("p", { class: "error", role: "alert" }, message), back);
  }

  function showBook(book: BookWithPages): void {
    view.replaceChildren(
      h("div", { class: "toolbar" }, back),
      h("h1", {}, book.title),
    );
    if (book.pages.length === 0) {
      view.append(h("p", { class: "hint" }, "Dieses Buch hat noch keine Seiten."));
      return;
    }
    const cards = book.pages.map(pageCard);
    view.append(bulkControls(cards), h("div", { class: "pages" }, ...cards.map((c) => c.element)));
  }

  const notFound = "Dieses Buch gibt es nicht, oder du bist nicht angemeldet.";
  if (bookId === null) {
    showError(notFound);
    return;
  }
  view.replaceChildren(h("p", { class: "hint", role: "status" }, "Lädt …"));
  getBook(bookId).then(showBook, (error: unknown) =>
    showError(
      error instanceof ApiError && error.status === 404
        ? notFound
        : "Das Buch konnte nicht geladen werden.",
    ),
  );
}
