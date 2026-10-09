import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAX_PDF_BYTES,
  PdfError,
  RENDER_WIDTH,
  decoderSource,
  dropPageNumbers,
  extractText,
  formatParagraphs,
  joinLines,
  joinPair,
  mergeSplitParagraphs,
  openPdf,
  toLines,
  toParagraphs,
} from "./pdf";
import type { TextPiece } from "./pdf";

/** Ein Textstück; `y` ist die Höhe auf der Seite (PDF: nach oben wachsend). */
function piece(str: string, y: number, hasEOL = true): TextPiece {
  return { str, transform: [1, 0, 0, 1, 0, y], hasEOL };
}

/** Zeilen im Abstand von 12, von oben nach unten. */
function column(...lines: string[]): TextPiece[] {
  return lines.map((line, index) => piece(line, 700 - index * 12));
}

describe("Zeilen (hasEOL)", () => {
  test("eine Zeile endet beim Stück mit hasEOL und setzt sich aus den Stücken davor zusammen", () => {
    const lines = toLines([
      piece("Der ", 700, false),
      piece("Mond", 700, false),
      piece(" scheint.", 700, true),
      piece("Es ist Nacht.", 688, true),
    ]);

    expect(lines).toEqual([
      { text: "Der Mond scheint.", y: 700 },
      { text: "Es ist Nacht.", y: 688 },
    ]);
  });

  test("ein Rest ohne hasEOL am Ende bleibt eine Zeile; leere Zeilen entfallen", () => {
    const lines = toLines([piece("  ", 710, true), piece("Eins", 700, true), piece("Zwei", 688, false)]);

    expect(lines.map((line) => line.text)).toEqual(["Eins", "Zwei"]);
  });

  test("Anfang und Ende jeder Zeile werden von Leerraum befreit", () => {
    expect(toLines([piece("  Eins \t", 700)]).map((line) => line.text)).toEqual(["Eins"]);
  });
});

describe("Absätze nach dem senkrechten Abstand", () => {
  test("gleichmäßiger Abstand ergibt einen Absatz", () => {
    expect(toParagraphs(toLines(column("a", "b", "c", "d")))).toEqual([["a", "b", "c", "d"]]);
  });

  test("ein Abstand über dem 1,5-Fachen des Medians beginnt einen Absatz", () => {
    const lines = [
      { text: "a", y: 700 },
      { text: "b", y: 688 },
      { text: "c", y: 676 },
      { text: "d", y: 657 }, // 19 > 1,5 · 12
      { text: "e", y: 645 },
    ];

    expect(toParagraphs(lines)).toEqual([["a", "b", "c"], ["d", "e"]]);
  });

  test("genau das 1,5-Fache beginnt keinen Absatz", () => {
    const lines = [
      { text: "a", y: 700 },
      { text: "b", y: 688 },
      { text: "c", y: 670 }, // 18 = 1,5 · 12
      { text: "d", y: 658 },
    ];

    expect(toParagraphs(lines)).toEqual([["a", "b", "c", "d"]]);
  });

  test("der Median zählt, nicht der Mittelwert: wenige große Lücken verschieben ihn nicht", () => {
    const lines = [
      { text: "a", y: 700 },
      { text: "b", y: 688 },
      { text: "c", y: 676 },
      { text: "d", y: 664 },
      { text: "e", y: 600 }, // große Lücke, würde den Mittelwert auf über 25 heben
      { text: "f", y: 536 },
      { text: "g", y: 524 },
    ];

    // Mit dem Mittelwert (28) wäre 18 kein Absatz; mit dem Median 12 ist jede Lücke > 18 einer.
    expect(toParagraphs(lines)).toEqual([["a", "b", "c", "d"], ["e"], ["f", "g"]]);
  });

  test("die Richtung spielt keine Rolle", () => {
    const lines = [
      { text: "a", y: 100 },
      { text: "b", y: 112 },
      { text: "c", y: 124 },
      { text: "d", y: 152 },
    ];

    expect(toParagraphs(lines)).toEqual([["a", "b", "c"], ["d"]]);
  });

  test("eine einzelne Zeile und keine Zeile gehen ohne Fehler", () => {
    expect(toParagraphs([])).toEqual([]);
    expect(toParagraphs([{ text: "a", y: 1 }])).toEqual([["a"]]);
  });
});

describe("Regel 2: Zeilen verbinden", () => {
  test("Zeilen eines Absatzes werden mit einem Leerzeichen verbunden", () => {
    expect(joinLines(["Der Mond", "scheint", "hell."])).toBe("Der Mond scheint hell.");
  });

  test("endet eine Zeile auf -, folgt die nächste ohne Leerzeichen", () => {
    expect(joinPair("E-", "Mail")).toBe("E-Mail");
    expect(joinLines(["Hallo Garten-", "Zwerg"])).toBe("Hallo Garten-Zwerg");
  });

  test("beginnt sie mit einem Kleinbuchstaben, entfällt der Strich", () => {
    expect(joinLines(["Garten-", "zwerg"])).toBe("Gartenzwerg");
    expect(joinLines(["Wunder-", "schön"])).toBe("Wunderschön");
  });

  test("ein Umlaut als Kleinbuchstabe zählt; eine Ziffer nicht", () => {
    expect(joinPair("Grün-", "änderung")).toBe("Grünänderung");
    expect(joinPair("Seite 4-", "5")).toBe("Seite 4-5");
  });

  test("eine einzelne Zeile bleibt, wie sie ist", () => {
    expect(joinLines(["Nur eine."])).toBe("Nur eine.");
  });
});

describe("Regel 3: Seitenzahlen", () => {
  test("Absätze aus nur Ziffern entfallen", () => {
    expect(dropPageNumbers(["Text.", "17", "Mehr Text."])).toEqual(["Text.", "Mehr Text."]);
  });

  test("Ziffern mit anderem Text daneben bleiben", () => {
    expect(dropPageNumbers(["17 Katzen", "Seite 3", "3."])).toEqual(["17 Katzen", "Seite 3", "3."]);
  });
});

describe("Regel 4: getrennte Absätze", () => {
  test("ohne Satzende und mit Kleinbuchstaben am Anfang des nächsten werden sie verbunden", () => {
    expect(mergeSplitParagraphs(["Der Mond schien auf", "den Hof."])).toEqual([
      "Der Mond schien auf den Hof.",
    ]);
  });

  test("auch hier gilt der Trennstrich nach Regel 2", () => {
    expect(mergeSplitParagraphs(["Der Garten-", "zwerg lachte."])).toEqual([
      "Der Gartenzwerg lachte.",
    ]);
  });

  test.each([".", "!", "?", "…", ":", "“", "”", '"', "«", "»"])(
    "nach %s bleiben die Absätze getrennt",
    (end) => {
      expect(mergeSplitParagraphs([`Satz${end}`, "weiter"])).toEqual([`Satz${end}`, "weiter"]);
    },
  );

  test("beginnt der nächste Absatz mit einem Großbuchstaben, bleiben sie getrennt", () => {
    expect(mergeSplitParagraphs(["Der Mond schien auf", "Den Hof."])).toEqual([
      "Der Mond schien auf",
      "Den Hof.",
    ]);
  });

  test("mehrere getrennte Stücke ergeben nacheinander einen Absatz", () => {
    expect(mergeSplitParagraphs(["eins", "zwei", "drei. Vier"])).toEqual(["eins zwei drei. Vier"]);
  });
});

describe("Regel 5: Ergebnis", () => {
  test("genau ein Zeilenumbruch trennt die Absätze", () => {
    expect(formatParagraphs(["Eins.", "Zwei."])).toBe("Eins.\nZwei.");
  });

  test("ohne Text ist das Ergebnis leer", () => {
    expect(formatParagraphs([])).toBe("");
    expect(extractText([])).toBe("");
    expect(extractText([piece("   ", 700)])).toBe("");
  });
});

describe("extractText im Ganzen", () => {
  test("Seite mit zwei Absätzen, Trennstrich und Seitenzahl", () => {
    const pieces = [
      piece("Der Garten-", 700),
      piece("zwerg stand im Beet", 688),
      piece("und lachte.", 676),
      piece("Am Abend kam der Mond.", 652),
      piece("Dann schlief er ein.", 640),
      piece("12", 40),
    ];

    expect(extractText(pieces)).toBe(
      "Der Gartenzwerg stand im Beet und lachte.\nAm Abend kam der Mond. Dann schlief er ein.",
    );
  });

  test("eine Seite nur mit Seitenzahl hat keinen Text", () => {
    expect(extractText([piece("3", 40)])).toBe("");
  });
});

// ---------- PDF.js ----------

const pdfjs = vi.hoisted(() => {
  const state = {
    loaded: 0,
    workerSrc: undefined as string | undefined,
    options: undefined as Record<string, unknown> | undefined,
    destroyed: 0,
    failWith: null as Error | null,
    pages: [] as { width: number; height: number; text: unknown[] }[],
    cleanups: 0,
    rendered: [] as { width: number; height: number }[],
    order: [] as string[],
  };
  return state;
});

vi.mock("pdfjs-dist", () => {
  pdfjs.loaded += 1;
  return {
    GlobalWorkerOptions: {
      set workerSrc(value: string) {
        pdfjs.workerSrc = value;
      },
      get workerSrc() {
        return pdfjs.workerSrc ?? "";
      },
    },
    getDocument: (options: Record<string, unknown>) => {
      pdfjs.options = options;
      return {
        promise:
          pdfjs.failWith !== null
            ? Promise.reject(pdfjs.failWith)
            : Promise.resolve({
                numPages: pdfjs.pages.length,
                getPage: async (number: number) => {
                  const spec = pdfjs.pages[number - 1];
                  return {
                    getViewport: ({ scale }: { scale: number }) => ({
                      width: spec.width * scale,
                      height: spec.height * scale,
                    }),
                    render: ({ viewport }: { viewport: { width: number; height: number } }) => {
                      pdfjs.order.push(`render ${number}`);
                      pdfjs.rendered.push(viewport);
                      return { promise: Promise.resolve() };
                    },
                    getTextContent: async () => ({
                      items: [{ type: "beginMarkedContent" }, ...spec.text],
                    }),
                    cleanup: () => {
                      pdfjs.order.push(`cleanup ${number}`);
                      pdfjs.cleanups += 1;
                    },
                  };
                },
              }),
        destroy: async () => {
          pdfjs.destroyed += 1;
        },
      };
    },
  };
});

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "/assets/pdf.worker.test.mjs" }));
vi.mock("pdfjs-dist/wasm/openjpeg.wasm?url", () => ({ default: "/assets/openjpeg.test.wasm" }));
vi.mock("pdfjs-dist/wasm/jbig2.wasm?url", () => ({ default: "/assets/jbig2.test.wasm" }));

function pdfFile(size = 10): File {
  return new File([new Uint8Array(size)], "scan.pdf", { type: "application/pdf" });
}

beforeEach(() => {
  pdfjs.workerSrc = undefined;
  pdfjs.options = undefined;
  pdfjs.destroyed = 0;
  pdfjs.failWith = null;
  pdfjs.pages = [{ width: 600, height: 800, text: [] }];
  pdfjs.cleanups = 0;
  pdfjs.rendered = [];
  pdfjs.order = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openPdf", () => {
  test("PDF.js wird erst beim Öffnen geladen, nicht beim Einbinden des Moduls", async () => {
    // Das Modul ist oben schon importiert, `pdfjs-dist` aber noch nicht: Die Fabrik des
    // Ersatzes lief bis hierher nicht.
    expect(pdfjs.loaded).toBe(0);

    await openPdf(pdfFile());

    expect(pdfjs.loaded).toBe(1);
  });

  test("die Startseite, die Leseansicht und die Importseite laden PDF.js nie von selbst", async () => {
    vi.resetModules();
    const before = pdfjs.loaded;

    await Promise.all([
      import("../pages/home"),
      import("../pages/read"),
      import("../pages/book"),
      import("../pages/import"),
      import("../main"),
    ]);

    expect(pdfjs.loaded).toBe(before);
  });

  test("getDocument bekommt isEvalSupported: false, und der Worker kommt aus dem eigenen Build", async () => {
    await openPdf(pdfFile());

    expect(pdfjs.options).toMatchObject({ isEvalSupported: false });
    expect(pdfjs.workerSrc).toBe("/assets/pdf.worker.test.mjs");
  });

  test("getDocument bekommt keine Adresse für Schriften, CMaps oder anderes", async () => {
    await openPdf(pdfFile());

    expect(Object.keys(pdfjs.options ?? {}).sort()).toEqual([
      "BinaryDataFactory",
      "data",
      "isEvalSupported",
    ]);
  });

  test("die Decoder für JPEG 2000 und JBIG2 kommen aus dem eigenen Build", async () => {
    const fetched: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      fetched.push(String(input));
      return new Response(new Uint8Array([0, 97, 115, 109]));
    });
    await openPdf(pdfFile());
    const Source = pdfjs.options?.BinaryDataFactory as ReturnType<typeof decoderSource>;
    const source = new Source();

    const openjpeg = await source.fetch({ kind: "wasmUrl", filename: "openjpeg.wasm" });
    await source.fetch({ kind: "wasmUrl", filename: "jbig2.wasm" });

    expect(openjpeg).toEqual(new Uint8Array([0, 97, 115, 109]));
    expect(fetched).toEqual(["/assets/openjpeg.test.wasm", "/assets/jbig2.test.wasm"]);
  });

  test("meldet die Seitenzahl", async () => {
    pdfjs.pages = Array.from({ length: 7 }, () => ({ width: 600, height: 800, text: [] }));

    expect((await openPdf(pdfFile())).pageCount).toBe(7);
  });

  test("ein PDF über 200 MiB wird abgelehnt, ohne PDF.js zu laden", async () => {
    const before = pdfjs.loaded;
    const big = pdfFile();
    Object.defineProperty(big, "size", { value: MAX_PDF_BYTES + 1 });

    await expect(openPdf(big)).rejects.toMatchObject({ reason: "too-large" });
    expect(pdfjs.loaded).toBe(before);
  });

  test("genau 200 MiB sind erlaubt", async () => {
    const edge = pdfFile();
    Object.defineProperty(edge, "size", { value: MAX_PDF_BYTES });

    await expect(openPdf(edge)).resolves.toBeDefined();
  });

  test("ein PDF mit Passwort wird abgelehnt", async () => {
    const error = new Error("No password given");
    error.name = "PasswordException";
    pdfjs.failWith = error;

    const failure = await openPdf(pdfFile()).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(PdfError);
    expect(failure).toMatchObject({ reason: "password" });
  });

  test("eine unlesbare Datei wird abgelehnt", async () => {
    const error = new Error("Invalid PDF structure.");
    error.name = "InvalidPDFException";
    pdfjs.failWith = error;

    await expect(openPdf(pdfFile())).rejects.toMatchObject({ reason: "unreadable" });
  });

  test("ein PDF ohne Seiten gilt als unlesbar und wird wieder freigegeben", async () => {
    pdfjs.pages = [];

    await expect(openPdf(pdfFile())).rejects.toMatchObject({ reason: "unreadable" });
    expect(pdfjs.destroyed).toBe(1);
  });

  test("destroy gibt das PDF frei", async () => {
    const pdf = await openPdf(pdfFile());

    await pdf.destroy();

    expect(pdfjs.destroyed).toBe(1);
  });
});

describe("Text einer Seite", () => {
  test("Textstücke werden aufbereitet; Markierungen ohne Text werden übergangen", async () => {
    pdfjs.pages = [
      {
        width: 600,
        height: 800,
        text: [
          { str: "Der Garten-", transform: [1, 0, 0, 1, 0, 700], hasEOL: true },
          { str: "zwerg lachte.", transform: [1, 0, 0, 1, 0, 688], hasEOL: true },
        ],
      },
    ];

    expect(await (await openPdf(pdfFile())).text(1)).toBe("Der Gartenzwerg lachte.");
  });

  test("eine Seite ohne Text liefert den leeren Text", async () => {
    expect(await (await openPdf(pdfFile())).text(1)).toBe("");
  });

  test("nach jeder Seite räumt cleanup auf", async () => {
    const pdf = await openPdf(pdfFile());

    await pdf.text(1);

    expect(pdfjs.cleanups).toBe(1);
  });
});

describe("Rendern", () => {
  let encoded: { type: string | undefined; quality: unknown }[];

  beforeEach(() => {
    encoded = [];
    const context = { fillStyle: "", fillRect: () => undefined };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
      type?: string,
      quality?: unknown,
    ) {
      encoded.push({ type, quality });
      callback(new Blob(["jpeg"], { type }));
    });
  });

  test("die Seite wird auf 1920 Pixel Breite gerendert und als JPEG mit Qualität 0,9 gespeichert", async () => {
    pdfjs.pages = [{ width: 600, height: 800, text: [] }];
    const pdf = await openPdf(pdfFile());

    const blob = await pdf.render(1);

    expect(pdfjs.rendered).toEqual([{ width: RENDER_WIDTH, height: 2560 }]);
    expect(encoded).toEqual([{ type: "image/jpeg", quality: 0.9 }]);
    expect(blob.type).toBe("image/jpeg");
  });

  test("auch eine breite Seite wird auf 1920 Pixel gebracht", async () => {
    pdfjs.pages = [{ width: 4000, height: 3000, text: [] }];

    await (await openPdf(pdfFile())).render(1);

    expect(pdfjs.rendered).toEqual([{ width: RENDER_WIDTH, height: 1440 }]);
  });

  test("nach jeder Seite räumt cleanup auf, und die nächste beginnt erst danach", async () => {
    pdfjs.pages = [
      { width: 600, height: 800, text: [] },
      { width: 600, height: 800, text: [] },
    ];
    const pdf = await openPdf(pdfFile());

    await pdf.render(1);
    await pdf.render(2);

    expect(pdfjs.order).toEqual(["render 1", "cleanup 1", "render 2", "cleanup 2"]);
  });
});

describe("decoderSource", () => {
  const Source = decoderSource({ "openjpeg.wasm": "/assets/openjpeg.wasm" });

  test("liefert nichts anderes: keine anderen Dateien, keine Schriften, keine CMaps", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const source = new Source();

    for (const request of [
      { kind: "wasmUrl", filename: "qcms_bg.wasm" },
      { kind: "wasmUrl", filename: "toString" },
      { kind: "standardFontDataUrl", filename: "FoxitSans.pfb" },
      { kind: "cMapUrl", filename: "Adobe-Japan1-UCS2.bcmap" },
      { kind: "cMapUrl", filename: "openjpeg.wasm" },
    ]) {
      await expect(source.fetch(request)).rejects.toThrow();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("eine fehlgeschlagene Antwort wird zum Fehler", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 404 }));

    await expect(new Source().fetch({ kind: "wasmUrl", filename: "openjpeg.wasm" })).rejects.toThrow();
  });
});
