export function render(root: HTMLElement): void {
  root.textContent = "read2me";
}

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  render(root);
}
