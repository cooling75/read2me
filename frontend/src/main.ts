import { bookIdFromHash, mount as mountBook } from "./pages/book";
import { mount as mountHome } from "./pages/home";

export function render(root: HTMLElement): void {
  root.textContent = "read2me";
}

/**
 * Wählt die Seite anhand der Adresse (docs/SPEC.md, Frontend-Adressen).
 * Noch nicht eingetragen: `/#/import` (AP-3) und `/invite/{token}` (AP-6);
 * solange zeigen sie den Platzhalter.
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
    if (bookIdFromHash(hash) !== null) {
      mountBook(root);
      return;
    }
  }
  render(root);
}

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  route(root);
  window.addEventListener("hashchange", () => route(root));
}
