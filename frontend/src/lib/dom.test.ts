import { describe, expect, test } from "vitest";
import { h } from "./dom";

const sources = import.meta.glob("../**/*.ts", { query: "?raw", import: "default", eager: true });

describe("h", () => {
  test("setzt jedes Attribut aus attrs, auch class, aria-label und data-*", () => {
    const element = h("button", { class: "weiter", "aria-label": "Weiter", "data-page": "4" });
    expect(element.getAttribute("class")).toBe("weiter");
    expect(element.getAttribute("aria-label")).toBe("Weiter");
    expect(element.getAttribute("data-page")).toBe("4");
  });

  test("Texte werden zu Textknoten, nie zu Elementen", () => {
    const element = h("p", {}, "<b>x</b>");
    expect(Array.from(element.childNodes).some((node) => node instanceof Element)).toBe(false);
    expect(element.textContent).toBe("<b>x</b>");
  });

  test("Knoten und Texte stehen in der Reihenfolge der Argumente", () => {
    const first = h("span");
    const last = h("em");
    const element = h("div", {}, "vorne", first, "Mitte", last);
    expect(element.childNodes).toHaveLength(4);
    expect(element.childNodes[0].textContent).toBe("vorne");
    expect(element.childNodes[1]).toBe(first);
    expect(element.childNodes[2].textContent).toBe("Mitte");
    expect(element.childNodes[3]).toBe(last);
  });

  test("ohne attrs hat das Element keine Attribute", () => {
    expect(h("p").attributes).toHaveLength(0);
  });

  test("kein Modul unter frontend/src/ außer lib/dom.ts definiert eine eigene Funktion h", () => {
    const definitions = Object.keys(sources).filter((path) => /^(export )?function h</m.test(sources[path]));
    expect(definitions).toEqual(["./dom.ts"]);
  });
});
