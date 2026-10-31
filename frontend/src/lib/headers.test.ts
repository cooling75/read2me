import { describe, expect, test } from "vitest";
import { findHeaders, hasHeaders, lineKey, removeHeaders } from "./headers";

describe("lineKey", () => {
  test("Seitenzahl, Trennzeichen und Schreibweise fallen weg", () => {
    const key = "der kleine drache";
    expect(lineKey("Der kleine Drache 12")).toBe(key);
    expect(lineKey("13 · Der kleine Drache")).toBe(key);
    expect(lineKey("DER KLEINE DRACHE")).toBe(key);
    expect(lineKey("– 14 – Der   kleine\tDrache | ")).toBe(key);
  });

  test("ein leerer oder zu langer Schlüssel ergibt null", () => {
    expect(lineKey("12 · – ")).toBeNull();
    expect(lineKey("a".repeat(60))).toBe("a".repeat(60));
    expect(lineKey("a".repeat(61))).toBeNull();
  });
});

describe("findHeaders", () => {
  test("findet eine Zeile, die auf drei Seiten oben oder unten steht", () => {
    const found = findHeaders([
      "Der kleine Drache 12\nEs war einmal.",
      "Etwas anderes.\n13 · Der kleine Drache",
      "DER KLEINE DRACHE\nNoch mehr Text.\n\n",
      "Ohne Kopfzeile.",
    ]);
    expect(found).toEqual([{ key: "der kleine drache", line: "Der kleine Drache 12", pages: 3 }]);
  });

  test("meldet nichts bei nur zwei Seiten", () => {
    expect(findHeaders(["Titel\nA", "B\nTitel", "C"])).toEqual([]);
  });

  test("meldet nichts für Zeilen mitten im Text", () => {
    const text = (n: number) => `Anfang ${"x".repeat(n)}\nTitel\nEnde ${"y".repeat(n)}`;
    expect(findHeaders([text(1), text(2), text(3), text(4)])).toEqual([]);
  });

  test("meldet nichts bei Schlüsseln über 60 Zeichen", () => {
    const long = "Ein sehr langer Satz, der sich auf jeder Seite wiederholt und kein Titel ist.";
    expect(long.length).toBeGreaterThan(60);
    expect(findHeaders([long, long, long])).toEqual([]);
  });

  test("eine Seite zählt einmal, auch wenn der Schlüssel oben und unten steht", () => {
    const page = "Titel\nText\nTitel 3";
    expect(findHeaders([page, page])).toEqual([]);
    expect(findHeaders([page, page, page])).toEqual([{ key: "titel", line: "Titel", pages: 3 }]);
  });

  test("eine Seite mit nur einer Zeile zählt ebenfalls einmal", () => {
    expect(findHeaders(["Titel", "Titel", "Titel", null, ""])).toEqual([
      { key: "titel", line: "Titel", pages: 3 },
    ]);
  });

  test("sortiert nach Seitenzahl absteigend, bei Gleichstand nach erstem Vorkommen", () => {
    const found = findHeaders([
      "Eins\nA",
      "Zwei\nA",
      "Zwei\nB\nEins",
      "Zwei\nEins",
      "Zwei\nDrei",
      "Drei\nX",
      "Drei\nX\nEins",
    ]);
    expect(found.map((header) => [header.key, header.pages])).toEqual([
      ["eins", 4],
      ["zwei", 4],
      ["drei", 3],
    ]);
  });
});

describe("removeHeaders", () => {
  const keys = ["titel"];

  test("entfernt nur am Anfang und Ende und lässt den Rest unverändert", () => {
    const text = "Titel 4\n\n  Erste Zeile \nTitel\n\nLetzte Zeile\n3 Titel";
    expect(removeHeaders(text, keys)).toBe("  Erste Zeile \nTitel\n\nLetzte Zeile");
  });

  test("entfernt mehrere passende Zeilen hintereinander", () => {
    expect(removeHeaders("Titel\n\nTitel 2\nText\nTitel\nTitel", keys)).toBe("Text");
  });

  test("leere Zeilen am Anfang und Ende fallen weg, auch ohne Treffer", () => {
    expect(removeHeaders("\n\nText\n\nMehr\n\n", keys)).toBe("Text\n\nMehr");
  });

  test("bleibt nichts übrig, ist das Ergebnis null", () => {
    expect(removeHeaders("Titel\nTitel 2\n", keys)).toBeNull();
    expect(removeHeaders("Titel", keys)).toBeNull();
    expect(removeHeaders("\n\n", keys)).toBeNull();
  });

  test("andere Schlüssel bleiben stehen", () => {
    expect(removeHeaders("Anderes\nText\nTitel", keys)).toBe("Anderes\nText");
  });
});

describe("hasHeaders", () => {
  test("prüft nur erste und letzte nicht leere Zeile", () => {
    expect(hasHeaders("\nTitel 1\nText\n", ["titel"])).toBe(true);
    expect(hasHeaders("Text\nTitel\nText", ["titel"])).toBe(false);
    expect(hasHeaders("", ["titel"])).toBe(false);
  });
});
