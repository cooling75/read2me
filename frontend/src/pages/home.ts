import "../styles/home.css";
import {
  ApiError,
  closeSession,
  createSession,
  deleteBook,
  importBooks,
  listBooks,
  login,
  logout,
} from "../lib/api";
import type { Book, CreatedSession, ImportResult } from "../lib/api";
import { h } from "../lib/dom";
import { checkForUpdate, isNewerMajor, ownVersion, releaseUrl } from "../lib/version";

const SESSION_KEY = "read2me.session";

function readStoredSession(): CreatedSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    const value: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof value === "object" && value !== null) {
      const { session_id, reader_url, invite_url } = value as Partial<CreatedSession>;
      if (
        typeof session_id === "string" &&
        typeof reader_url === "string" &&
        typeof invite_url === "string"
      ) {
        return { session_id, reader_url, invite_url };
      }
    }
  } catch {
    // Nicht lesbar: so behandeln, als gäbe es keine gemerkte Sitzung.
  }
  return null;
}

function storeSession(session: CreatedSession | null): void {
  try {
    if (session === null) {
      sessionStorage.removeItem(SESSION_KEY);
    } else {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // Ohne Speicher gehen die Links beim Neuladen verloren; angezeigt werden sie trotzdem.
  }
}

function replaceQuestion(count: number): string {
  const deleted =
    count === 1 ? "Das vorhandene Buch wird gelöscht" : `Alle ${count} Bücher werden gelöscht`;
  return `${deleted} und durch die Sicherung ersetzt. Laufende Sitzungen enden. Fortfahren?`;
}

function importedMessage(result: ImportResult, replace: boolean): string {
  const count = result.books.length;
  const imported = `${count === 1 ? "1 Buch" : `${count} Bücher`} eingespielt.`;
  return replace ? `${imported} ${result.removed} vorhandene gelöscht.` : imported;
}

function importFailure(cause: unknown): string {
  if (cause instanceof ApiError && cause.status === 413) {
    return "Die Sicherung ist zu groß.";
  }
  if (cause instanceof ApiError && cause.status === 422) {
    return `Die Datei ist keine gültige Sicherung von read2me. ${cause.detail}`.trim();
  }
  return "Das Einspielen hat nicht geklappt.";
}

/** Teilt über das Teilen-Menü des Geräts, sonst über die Zwischenablage. */
async function shareLink(url: string): Promise<string> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ url });
      return "";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return "";
      }
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "Link kopiert";
  } catch {
    return "Kopieren nicht möglich. Bitte den Link markieren und selbst kopieren.";
  }
}

export function mount(root: HTMLElement): void {
  // Alle späteren Änderungen gehen in diesen Behälter. Wechselt der Nutzer die Seite,
  // schreibt eine noch laufende Antwort so ins Leere statt in die neue Seite.
  const view = h("main", { class: "screen home" });
  root.replaceChildren(view);

  let session = readStoredSession();

  // Die Version und der Hinweis auf eine neuere stehen unter der Buchliste. Der Behälter bleibt
  // über alle Neuzeichnungen derselbe, damit der Hinweis auch dann ankommt, wenn die Antwort
  // erst nach dem nächsten showShelf da ist.
  const version = ownVersion();
  const versionNote = h("div", {}, h("p", { class: "hint" }, `read2me ${version}`));
  let updateChecked = false;

  function brand(): HTMLElement {
    return h(
      "header",
      { class: "brand" },
      h("span", { class: "kicker" }, "Gemeinsam vorlesen"),
      h("h1", {}, "read2me"),
    );
  }

  function showLoading(): void {
    view.replaceChildren(brand(), h("p", { class: "hint", role: "status" }, "Lädt …"));
  }

  function showFailure(): void {
    const retry = h("button", { type: "button", class: "btn" }, "Noch einmal versuchen");
    retry.addEventListener("click", () => void load());
    view.replaceChildren(
      brand(),
      h("p", { class: "error", role: "alert" }, "Die Bücher konnten nicht geladen werden."),
      retry,
    );
  }

  function showLogin(): void {
    const token = h("input", {
      id: "owner-token",
      type: "password",
      name: "password",
      autocomplete: "current-password",
      required: "",
    });
    // Ohne Benutzernamen legen viele Passwort-Manager keinen Eintrag an.
    const username = h("input", {
      type: "text",
      name: "username",
      autocomplete: "username",
      value: "read2me",
      class: "visually-hidden",
      tabindex: "-1",
      "aria-hidden": "true",
    });
    const error = h("p", { class: "error", role: "alert" });
    const submit = h("button", { type: "submit", class: "btn primary" }, "Anmelden");
    const form = h(
      "form",
      { class: "login" },
      h("label", { for: "owner-token" }, "Token"),
      username,
      token,
      error,
      submit,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submit.disabled = true;
      error.textContent = "";
      login(token.value).then(
        () => {
          token.value = "";
          return load();
        },
        (cause: unknown) => {
          submit.disabled = false;
          error.textContent =
            cause instanceof ApiError && cause.status === 404
              ? "Dieser Token stimmt nicht."
              : "Die Anmeldung ist gerade nicht möglich.";
        },
      );
    });
    view.replaceChildren(brand(), form);
  }

  function linkRow(kind: "invite" | "reader", label: string, url: string): HTMLElement {
    const status = h("span", { class: "hint", role: "status" });
    const share = h("button", { type: "button", class: "btn" }, "Teilen");
    share.addEventListener("click", () => {
      void shareLink(url).then((message) => {
        status.textContent = message;
      });
    });
    const actions = h("div", { class: "actions" }, share);
    if (kind === "reader") {
      actions.append(
        h("a", { class: "btn", href: url, target: "_blank", rel: "noopener" }, "Öffnen"),
      );
    }
    return h(
      "div",
      { class: "link", "data-link": kind },
      h("h3", {}, label),
      h("p", { class: "url" }, url),
      actions,
      status,
    );
  }

  function sessionPanel(books: Book[], current: CreatedSession): HTMLElement {
    const end = h("button", { type: "button", class: "btn danger" }, "Sitzung beenden");
    end.addEventListener("click", () => {
      end.disabled = true;
      closeSession(current.session_id).then(
        () => {
          storeSession(null);
          session = null;
          showShelf(books);
        },
        () => showShelf(books, "Die Sitzung konnte nicht beendet werden."),
      );
    });
    return h(
      "section",
      { class: "session" },
      h("h2", {}, "Laufende Sitzung"),
      linkRow("invite", "Für das Kind", current.invite_url),
      linkRow("reader", "Zum Vorlesen", current.reader_url),
      end,
    );
  }

  function bookCard(books: Book[], book: Book): HTMLElement {
    const cover =
      book.page_count > 0
        ? h("img", {
            class: "cover-image",
            src: `/media/books/${encodeURIComponent(book.id)}/0_480.webp`,
            alt: "",
            loading: "lazy",
          })
        : h("div", { class: "cover-image placeholder" }, "Noch keine Seiten");

    const actions = h("div", { class: "actions" });
    // Solange eine Sitzung gemerkt ist, zeigt die Seite deren Links statt dieses Knopfs.
    if (session === null) {
      const start = h("button", { type: "button", class: "btn primary" }, "Sitzung starten");
      start.addEventListener("click", () => {
        start.disabled = true;
        createSession(book.id).then(
          (created) => {
            session = created;
            storeSession(created);
            showShelf(books);
          },
          () => showShelf(books, "Die Sitzung konnte nicht gestartet werden."),
        );
      });
      actions.append(start);
    }
    actions.append(
      h(
        "a",
        { class: "btn", href: `#/books/${encodeURIComponent(book.id)}` },
        "Texte bearbeiten",
      ),
    );
    const remove = h("button", { type: "button", class: "btn danger" }, "Löschen");
    remove.addEventListener("click", () => {
      if (!window.confirm(`„${book.title}“ mit allen Seiten löschen?`)) {
        return;
      }
      remove.disabled = true;
      deleteBook(book.id).then(
        () => load(),
        () => showShelf(books, "Das Buch konnte nicht gelöscht werden."),
      );
    });
    actions.append(remove);

    return h(
      "li",
      { class: "cover" },
      cover,
      h(
        "div",
        { class: "meta" },
        h("strong", {}, book.title),
        h("span", {}, book.page_count === 1 ? "1 Seite" : `${book.page_count} Seiten`),
      ),
      actions,
    );
  }

  function updateNote(newer: string): HTMLElement {
    const note = h(
      "p",
      { class: "hint" },
      `Version ${newer} ist erschienen. `,
      h(
        "a",
        { class: "btn", href: releaseUrl(newer), target: "_blank", rel: "noopener noreferrer" },
        "Was ist neu?",
      ),
    );
    if (isNewerMajor(newer, version)) {
      note.append(" Neue Hauptversion: vor dem Update die Hinweise lesen.");
    }
    return note;
  }

  // Wie die Versionszeile bleibt der Abschnitt „Sicherung“ über alle Neuzeichnungen derselbe:
  // Ein laufendes Einspielen und seine Meldung überstehen so ein neu gezeichnetes Regal.
  let bookCount = 0;

  function backupSection(): HTMLElement {
    const file = h("input", { id: "backup-file", type: "file", accept: ".zip,application/zip" });
    const replace = h("input", { id: "backup-replace", type: "checkbox" });
    const restore = h("button", { type: "button", class: "btn primary" }, "Einspielen");
    const status = h("p", { class: "hint", role: "status" });
    let busy = false;

    function say(text: string, failed = false): void {
      status.className = failed ? "error" : "hint";
      status.textContent = text;
    }

    function refresh(): void {
      file.disabled = busy;
      replace.disabled = busy;
      restore.disabled = busy || (file.files?.length ?? 0) === 0;
    }

    file.addEventListener("change", refresh);
    restore.addEventListener("click", () => {
      const chosen = file.files?.[0];
      if (chosen === undefined) {
        return;
      }
      const replacing = replace.checked;
      // Ohne vorhandene Bücher löscht das Ersetzen nichts; dann gibt es nichts zu fragen.
      if (replacing && bookCount > 0 && !window.confirm(replaceQuestion(bookCount))) {
        return;
      }
      busy = true;
      refresh();
      say("Wird eingespielt …");
      importBooks(chosen, replacing)
        .then(
          (result) => {
            if (replacing) {
              // Mit den Büchern sind auch ihre Sitzungen beendet.
              storeSession(null);
              session = null;
            }
            file.value = "";
            replace.checked = false;
            say(importedMessage(result, replacing));
            return load();
          },
          (cause: unknown) => say(importFailure(cause), true),
        )
        // Erst nach dem Neuladen frei: Die Zahl in der Rückfrage soll zur Liste passen.
        .finally(() => {
          busy = false;
          refresh();
        });
    });
    refresh();

    return h(
      "section",
      { class: "backup" },
      h("h2", {}, "Sicherung"),
      h("a", { class: "btn", href: "/api/export", download: "" }, "Alle Bücher sichern"),
      h(
        "div",
        { class: "restore" },
        h("label", { for: "backup-file" }, "Sicherung einspielen"),
        file,
        h("label", { class: "option", for: "backup-replace" }, replace, "Vorhandene Bücher ersetzen"),
        restore,
        status,
      ),
    );
  }

  const backup = backupSection();

  /** Fragt einmal je Aufruf der Seite; die Antwort blockiert nichts und kommt später dazu. */
  function startUpdateCheck(): void {
    if (updateChecked) {
      return;
    }
    updateChecked = true;
    let storage: Storage | null = null;
    try {
      storage = localStorage;
    } catch {
      // Gesperrt: ohne Speicher fragt die Seite nicht.
    }
    void checkForUpdate(version, {
      fetch: (url, init) => fetch(url, init),
      storage,
      now: Date.now(),
    }).then((newer) => {
      if (newer !== null) {
        versionNote.append(updateNote(newer));
      }
    });
  }

  function showShelf(books: Book[], message = ""): void {
    bookCount = books.length;
    const signOut = h("button", { type: "button", class: "btn" }, "Abmelden");
    signOut.addEventListener("click", () => {
      signOut.disabled = true;
      logout().then(
        () => load(),
        () => showShelf(books, "Das Abmelden hat nicht geklappt."),
      );
    });

    const shelf = h("section", { class: "shelf" }, h("h2", {}, "Bücher"));
    if (books.length === 0) {
      shelf.append(h("p", { class: "hint" }, "Noch keine Bücher."));
    } else {
      shelf.append(h("ul", { class: "covers" }, ...books.map((book) => bookCard(books, book))));
    }
    shelf.append(h("a", { class: "btn primary", href: "#/import" }, "Buch importieren"));

    view.replaceChildren(brand(), h("div", { class: "toolbar" }, signOut));
    if (message !== "") {
      view.append(h("p", { class: "error", role: "alert" }, message));
    }
    if (session !== null) {
      view.append(sessionPanel(books, session));
    }
    view.append(shelf, backup, versionNote);
  }

  async function load(): Promise<void> {
    try {
      showShelf(await listBooks());
      startUpdateCheck();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        showLogin();
      } else {
        showFailure();
      }
    }
  }

  showLoading();
  void load();
}
