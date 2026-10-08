import "../styles/home.css";
import { ApiError, getBook, updatePage } from "../lib/api";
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

function pageCard(page: Page): HTMLElement {
  const id = `page-${page.id}`;
  const text = h("textarea", { id: `${id}-text`, name: "text", rows: "4" });
  text.value = page.text ?? "";
  const question = h("textarea", { id: `${id}-question`, name: "question", rows: "2" });
  question.value = page.question ?? "";
  const status = h("span", { class: "hint", role: "status" });
  const save = h("button", { type: "submit", class: "btn primary" }, "Speichern");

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
      h("label", { for: `${id}-question` }, `Mitmach-Frage, Seite ${page.index + 1}`),
      question,
      h("div", { class: "actions" }, save, status),
    ),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    save.disabled = true;
    status.className = "hint";
    status.textContent = "";
    updatePage(page.id, {
      text: textOrNull(text.value),
      question: textOrNull(question.value),
    }).then(
      (saved) => {
        text.value = saved.text ?? "";
        question.value = saved.question ?? "";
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
  return form;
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
    view.append(h("div", { class: "pages" }, ...book.pages.map(pageCard)));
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
