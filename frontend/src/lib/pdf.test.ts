import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAX_PDF_BYTES,
  PdfError,
  RENDER_WIDTH,
  cleanTitle,
  decoderSource,
  dropPageNumbers,
  extractText,
  formatParagraphs,
  joinLines,
  joinPair,
  mergeSplitParagraphs,
  openPdf,
  titleFromFilename,
  titleFromMetadata,
  titleFromPieces,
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
    /** Was `getMetadata` liefert; `Error` lässt es scheitern. */
    metadata: { info: {}, metadata: null } as unknown,
    /** Lässt `getTextContent` scheitern. */
    failText: null as Error | null,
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
                getMetadata: async () => {
                  if (pdfjs.metadata instanceof Error) {
                    throw pdfjs.metadata;
                  }
                  return pdfjs.metadata;
                },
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
                    getTextContent: async () => {
                      if (pdfjs.failText !== null) {
                        throw pdfjs.failText;
                      }
                      return {
                        items: [{ type: "beginMarkedContent" }, ...spec.text],
                      };
                    },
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

function pdfFile(size = 10, name = "scan.pdf"): File {
  return new File([new Uint8Array(size)], name, { type: "application/pdf" });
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
  pdfjs.metadata = { info: {}, metadata: null };
  pdfjs.failText = null;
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

/** Ein Textstück mit Schriftgröße `size` (die Matrix trägt sie in `c` und `d`). */
function sized(str: string, size: number): TextPiece {
  return { str, transform: [size, 0, 0, size, 0, 700], hasEOL: true };
}

describe("Titel aus Seite 1", () => {
  test("die größte Schrift ergibt den Titel, ein kleineres erstes Stück wie „NEU“ gehört nicht dazu", () => {
    expect(titleFromPieces([sized("NEU", 12), sized("Der Gruselpusel", 40), sized("Text", 14)])).toBe(
      "Der Gruselpusel",
    );
  });

  test("ein Titel über zwei Zeilen: alle Stücke ab 90 % der größten Größe, mit Leerzeichen verbunden", () => {
    const pieces = [
      sized("Mein erstes Naturbuch:", 40),
      sized("Der Igel", 37),
      sized("Eine Geschichte", 35.9),
    ];

    expect(titleFromPieces(pieces)).toBe("Mein erstes Naturbuch: Der Igel");
  });

  test("die Größe ist die Länge der Spalte (c, d) der Matrix, auch bei gedrehtem Text", () => {
    const rotated: TextPiece = { str: "Gedreht", transform: [0, 40, -40, 0, 0, 0], hasEOL: true };

    expect(titleFromPieces([sized("klein", 12), rotated])).toBe("Gedreht");
  });

  test("leere Stücke zählen weder für die Größe noch für den Titel", () => {
    expect(titleFromPieces([sized("   ", 90), sized("", 90), sized("Der Mond", 30)])).toBe("Der Mond");
  });

  test("Leerraum wird zu einem Leerzeichen", () => {
    expect(titleFromPieces([sized("  Der   ", 30), sized("\t Mond ", 30)])).toBe("Der Mond");
  });

  test("keine Textstücke ergeben null", () => {
    expect(titleFromPieces([])).toBeNull();
    expect(titleFromPieces([sized(" ", 30)])).toBeNull();
  });

  test("mehr als 80 Zeichen ergeben null, genau 80 sind erlaubt", () => {
    expect(titleFromPieces([sized("a".repeat(81), 30)])).toBeNull();
    expect(titleFromPieces([sized("a".repeat(80), 30)])).toBe("a".repeat(80));
  });
});

describe("Titel aus den Metadaten", () => {
  test("info.Title kommt vor dc:title", () => {
    expect(titleFromMetadata("Der Igel", "Der Hase")).toBe("Der Igel");
  });

  test("ohne info.Title gilt dc:title", () => {
    expect(titleFromMetadata(undefined, "Der Hase")).toBe("Der Hase");
    expect(titleFromMetadata("", "Der Hase")).toBe("Der Hase");
    expect(titleFromMetadata(null, "Der Hase")).toBe("Der Hase");
  });

  test("ein unbrauchbarer info.Title lässt dc:title gelten", () => {
    expect(titleFromMetadata("Dokument.docx", "Der Hase")).toBe("Der Hase");
  });

  test.each([
    "Bericht.pdf",
    "Bericht.doc",
    "Bericht.docx",
    "Bericht.odt",
    "Bericht.rtf",
    "Bericht.txt",
    "Bericht.pages",
    "Bericht.indd",
    "Bericht.ppt",
    "Bericht.pptx",
    "Bericht.PDF",
    "Microsoft Word - Bericht",
    "untitled",
    "Untitled",
    "UNBENANNT",
    "Unbenannt",
    "Ohne Titel",
    "ohne  titel",
  ])("„%s“ ist unbrauchbar", (title) => {
    expect(titleFromMetadata(title, undefined)).toBeNull();
  });

  test("Titel, die nur so anfangen oder enden, sind brauchbar", () => {
    expect(titleFromMetadata("Untitled Story", undefined)).toBe("Untitled Story");
    expect(titleFromMetadata("Microsoft", undefined)).toBe("Microsoft");
    expect(titleFromMetadata("Das pdf Buch", undefined)).toBe("Das pdf Buch");
  });

  test("Werte, die keine Texte sind, ergeben null", () => {
    expect(titleFromMetadata(42, { Title: "x" })).toBeNull();
    expect(titleFromMetadata(undefined, undefined)).toBeNull();
  });
});

describe("Titel aus dem Dateinamen", () => {
  test.each([
    ["der_kleine_drache.pdf", "der kleine drache"],
    ["der-kleine-drache.pdf", "der kleine drache"],
    ["Der Hase - Teil 1.pdf", "Der Hase - Teil 1"],
    ["der_hase-teil_1.pdf", "der hase-teil 1"],
    ["Mond.PDF", "Mond"],
    ["Der Mond.pdf.pdf", "Der Mond.pdf"],
    ["  Der   Mond  .pdf", "Der Mond"],
  ])("%s ergibt „%s“", (filename, expected) => {
    expect(titleFromFilename(filename)).toBe(expected);
  });

  test("ohne Endung .pdf bleibt der Name, wie er ist", () => {
    expect(titleFromFilename("Der Mond.docx")).toBe("Der Mond.docx");
  });

  test("ein unbrauchbarer Name ergibt null", () => {
    expect(titleFromFilename("1.pdf")).toBeNull();
    expect(titleFromFilename("x.pdf")).toBeNull();
    expect(titleFromFilename(".pdf")).toBeNull();
    expect(titleFromFilename(`${"a".repeat(81)}.pdf`)).toBeNull();
  });
});

describe("gemeinsame Regeln für Titel", () => {
  test("mindestens zwei Buchstaben, Ziffern und Zeichen zählen nicht", () => {
    expect(cleanTitle("A")).toBeNull();
    expect(cleanTitle("A 1 !")).toBeNull();
    expect(cleanTitle("12 345")).toBeNull();
    expect(cleanTitle("Ab")).toBe("Ab");
    expect(cleanTitle("Ä Ö")).toBe("Ä Ö");
    expect(cleanTitle("A 1 b")).toBe("A 1 b");
  });

  test("Leerraum wird zu einem Leerzeichen, Anfang und Ende werden gekürzt", () => {
    expect(cleanTitle("  Der\tgroße \n\n Hase  ")).toBe("Der große Hase");
  });

  test("die Länge zählt nach dem Zusammenfassen des Leerraums", () => {
    expect(cleanTitle(`${"a".repeat(40)}      ${"b".repeat(39)}`)).toBe(
      `${"a".repeat(40)} ${"b".repeat(39)}`,
    );
  });

  test("etwas anderes als ein Text ergibt null", () => {
    expect(cleanTitle(undefined)).toBeNull();
    expect(cleanTitle(null)).toBeNull();
    expect(cleanTitle(7)).toBeNull();
  });
});

describe("suggestTitle", () => {
  function pageOne(...text: TextPiece[]): void {
    pdfjs.pages = [{ width: 600, height: 800, text }];
  }

  test("die größte Schrift auf Seite 1 kommt vor Metadaten und Dateiname", async () => {
    pageOne(sized("NEU", 12), sized("Der Gruselpusel", 40));
    pdfjs.metadata = { info: { Title: "Der Gruselpusel - einfach vorlesen!" }, metadata: null };

    const pdf = await openPdf(pdfFile(10, "gruselpusel.pdf"));

    expect(await pdf.suggestTitle()).toBe("Der Gruselpusel");
  });

  test("Seite 1 ohne Text: info.Title", async () => {
    pdfjs.metadata = { info: { Title: "Der Igel" }, metadata: { get: () => "Der Hase" } };

    expect(await (await openPdf(pdfFile(10, "x_y.pdf"))).suggestTitle()).toBe("Der Igel");
  });

  test("ohne info.Title: dc:title aus den XMP-Metadaten", async () => {
    const asked: string[] = [];
    pdfjs.metadata = {
      info: {},
      metadata: {
        get: (name: string) => {
          asked.push(name);
          return "Der Hase";
        },
      },
    };

    expect(await (await openPdf(pdfFile())).suggestTitle()).toBe("Der Hase");
    expect(asked).toEqual(["dc:title"]);
  });

  test("Seite 1 mit einem Ergebnis über 80 Zeichen: weiter mit den Metadaten", async () => {
    pageOne(sized("a".repeat(81), 40));
    pdfjs.metadata = { info: { Title: "Der Igel" }, metadata: null };

    expect(await (await openPdf(pdfFile())).suggestTitle()).toBe("Der Igel");
  });

  test("unbrauchbare Metadaten: der Dateiname ohne .pdf", async () => {
    pdfjs.metadata = { info: { Title: "Microsoft Word - Scan.docx" }, metadata: null };

    expect(await (await openPdf(pdfFile(10, "der_kleine_drache.pdf"))).suggestTitle()).toBe(
      "der kleine drache",
    );
  });

  test("ohne brauchbare Quelle: null", async () => {
    expect(await (await openPdf(pdfFile(10, "1.pdf"))).suggestTitle()).toBeNull();
  });

  test("wirft nicht, wenn Seite 1 sich nicht lesen lässt: weiter mit den Metadaten", async () => {
    pdfjs.failText = new Error("kaputt");
    pdfjs.metadata = { info: { Title: "Der Igel" }, metadata: null };

    expect(await (await openPdf(pdfFile())).suggestTitle()).toBe("Der Igel");
  });

  test("wirft nicht, wenn die Metadaten sich nicht lesen lassen: weiter mit dem Dateinamen", async () => {
    pdfjs.metadata = new Error("kaputt");

    expect(await (await openPdf(pdfFile(10, "der_igel.pdf"))).suggestTitle()).toBe("der igel");
  });

  test("wirft nicht, wenn nichts sich lesen lässt", async () => {
    pdfjs.failText = new Error("kaputt");
    pdfjs.metadata = new Error("kaputt");

    expect(await (await openPdf(pdfFile(10, "1.pdf"))).suggestTitle()).toBeNull();
  });

  test("Metadaten, die null oder kein Objekt sind, werfen nicht", async () => {
    pdfjs.metadata = { info: null, metadata: null };

    expect(await (await openPdf(pdfFile(10, "der_igel.pdf"))).suggestTitle()).toBe("der igel");
  });

  test("nach Seite 1 räumt cleanup auf, auch wenn das Lesen scheitert", async () => {
    pdfjs.failText = new Error("kaputt");

    await (await openPdf(pdfFile())).suggestTitle();

    expect(pdfjs.cleanups).toBe(1);
  });

  test("es geht kein Abruf an einen Server und nichts in die Konsole", async () => {
    pageOne(sized("Der Gruselpusel", 40));
    const fetched = vi.spyOn(globalThis, "fetch");
    const logged = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];
    pdfjs.metadata = new Error("kaputt");

    await (await openPdf(pdfFile())).suggestTitle();

    expect(fetched).not.toHaveBeenCalled();
    for (const spy of logged) {
      expect(spy).not.toHaveBeenCalled();
    }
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
