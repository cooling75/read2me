import { bookIdFromHash, mount as mountBook } from "./pages/book";
import { mount as mountHome } from "./pages/home";
import { mount as mountImport } from "./pages/import";
import { mount as mountRead, tokenFromPath } from "./pages/read";

export function render(root: HTMLElement): void {
  root.textContent = "read2me";
}

/**
 * Wählt die Seite anhand der Adresse (docs/SPEC.md, Frontend-Adressen).
 */
export function route(
  root: HTMLElement,
  { pathname, hash }: Pick<Location, "pathname" | "hash"> = window.location,
): void {
  if (pathname === "/") {
    if (hash === "" || hash === "#" || hash === "#/") {
      mountHome(root);
      return;
    }
    if (hash === "#/import") {
      mountImport(root);
      return;
    }
    if (bookIdFromHash(hash) !== null) {
      mountBook(root);
      return;
    }
  }
  if (tokenFromPath(pathname) !== null) {
    mountRead(root);
    return;
  }
  render(root);
}

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  route(root);
  window.addEventListener("hashchange", () => route(root));
}
