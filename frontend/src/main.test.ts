import { expect, test } from "vitest";
import { render } from "./main";

test("render schreibt den Namen in das Wurzelelement", () => {
  const root = document.createElement("div");
  render(root);
  expect(root.textContent).toBe("read2me");
});
