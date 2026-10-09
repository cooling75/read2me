import { afterEach, describe, expect, test, vi } from "vitest";
import {
  MAX_IMAGE_BYTES,
  isInCopyright,
  loadImage,
  loadManifest,
  parseLibraryLink,
  parseManifest,
} from "./iiif";

const BSB = "https://api.digitale-sammlungen.de/iiif/presentation/v2/bsb11111111/manifest";
const HEIDELBERG = "https://digi.ub.uni-heidelberg.de/diglit/iiif/kinder1900/manifest.json";
const ARCHIVE = "https://iiif.archive.org/iiif/3/mein_buch-1/manifest.json";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseLibraryLink", () => {
  test.each([
    ["https://www.digitale-sammlungen.de/de/view/bsb11111111", BSB],
    ["https://www.digitale-sammlungen.de/en/view/bsb11111111?page=,1", BSB],
    ["https://www.digitale-sammlungen.de/de/view/bsb11111111/0005#anker", BSB],
    ["https://www.digitale-sammlungen.de/de/view/bsb11111111/", BSB],
    [BSB, BSB],
    ["https://digi.ub.uni-heidelberg.de/diglit/kinder1900", HEIDELBERG],
    ["https://digi.ub.uni-heidelberg.de/diglit/kinder1900/0005/image,info?x=1", HEIDELBERG],
    [HEIDELBERG, HEIDELBERG],
    ["https://archive.org/details/mein_buch-1", ARCHIVE],
    ["https://archive.org/details/mein_buch-1/page/n5/mode/2up?q=hase", ARCHIVE],
    [ARCHIVE, ARCHIVE],
    ["  https://archive.org/details/mein_buch-1  ", ARCHIVE],
  ])("erkennt %s", (link, manifestUrl) => {
    expect(parseLibraryLink(link)?.manifestUrl).toBe(manifestUrl);
  });

  test("nennt Bibliothek und Kennung", () => {
    expect(parseLibraryLink("https://archive.org/details/mein_buch-1")).toMatchObject({
      library: "Internet Archive",
      id: "mein_buch-1",
    });
  });

  test("eine Kennung darf Punkte enthalten, aber nicht damit beginnen", () => {
    expect(parseLibraryLink("https://archive.org/details/a.b")?.id).toBe("a.b");
    expect(parseLibraryLink("https://archive.org/details/...")).toBeNull();
    expect(parseLibraryLink("https://archive.org/details/.hidden")).toBeNull();
    expect(parseLibraryLink("https://archive.org/details/-x")).toBeNull();
  });

  test.each([
    ["http statt https", "http://archive.org/details/abc"],
    ["fremder Host", "https://example.com/details/abc"],
    ["Host mit passendem Ende", "https://fakearchive.org/details/abc"],
    ["Host mit passendem Anfang", "https://archive.org.example.net/details/abc"],
    ["Unterdomäne", "https://www.archive.org/details/abc"],
    ["Benutzer", "https://user@archive.org/details/abc"],
    ["Benutzer und Passwort", "https://user:pw@archive.org/details/abc"],
    ["Benutzer vor einem anderen Host", "https://archive.org@example.com/details/abc"],
    ["Port", "https://archive.org:8443/details/abc"],
    ["Backslash als Trick", "https://example.com\\@archive.org/details/abc"],
    ["Kennung nur aus Punkten", "https://archive.org/details/.."],
    ["Kennung fehlt", "https://archive.org/details/"],
    ["falscher Pfad", "https://archive.org/search?query=abc"],
    ["falsche Sprache", "https://www.digitale-sammlungen.de/fr/view/bsb1"],
    ["falsche Version beim Manifest", "https://iiif.archive.org/iiif/2/abc/manifest.json"],
    ["kein Manifest", "https://iiif.archive.org/iiif/3/abc/info.json"],
    ["Prozentzeichen in der Kennung", "https://archive.org/details/a%2Fb"],
    ["ohne Schema", "archive.org/details/abc"],
    ["leer", ""],
    ["kein Link", "ein Buch"],
  ])("lehnt ab: %s", (_name, link) => {
    expect(parseLibraryLink(link)).toBeNull();
  });
});

// ---------- Manifeste, selbst geschrieben ----------

/** Version 3 mit Image API 3: zwei Seiten, die zweite breiter als 1920. */
function manifest3(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const canvas = (n: number, width: number, service: unknown) => ({
    id: `https://lib.example/canvas/${n}`,
    type: "Canvas",
    width,
    height: 2000,
    items: [
      {
        type: "AnnotationPage",
        items: [
          {
            type: "Annotation",
            motivation: "painting",
            body: {
              id: `https://lib.example/img/${n}/full/max/0/default.jpg`,
              type: "Image",
              width,
              height: 2000,
              service,
            },
          },
        ],
      },
    ],
  });
  return {
    "@context": "http://iiif.io/api/presentation/3/context.json",
    type: "Manifest",
    label: { en: ["The Moon"], de: ["Der Mond"] },
    rights: "https://creativecommons.org/publicdomain/mark/1.0/",
    requiredStatement: {
      label: { en: ["Attribution"] },
      value: { en: ["Provided by Example Library"], de: ["Bereitgestellt von der Beispielbibliothek"] },
    },
    items: [
      canvas(1, 1500, [{ id: "https://lib.example/iiif/p1/", type: "ImageService3" }]),
      canvas(2, 3000, [{ id: "https://lib.example/iiif/p2", type: "ImageService3" }]),
    ],
    ...extra,
  };
}

/** Version 2 mit Image API 2. */
function manifest2(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const canvas = (n: number, width: number, service: unknown) => ({
    "@id": `https://lib.example/canvas/${n}`,
    "@type": "sc:Canvas",
    width,
    height: 2000,
    images: [
      {
        "@type": "oa:Annotation",
        motivation: "sc:painting",
        resource: {
          "@id": `https://lib.example/img/${n}.jpg`,
          "@type": "dctypes:Image",
          width,
          height: 2000,
          service,
        },
      },
    ],
  });
  return {
    "@context": "http://iiif.io/api/presentation/2/context.json",
    "@type": "sc:Manifest",
    label: [
      { "@language": "en", "@value": "The Moon" },
      { "@language": "de", "@value": "Der Mond" },
    ],
    license: "https://creativecommons.org/publicdomain/mark/1.0/",
    attribution: "Digitalisiert von der Beispielbibliothek",
    sequences: [
      {
        "@type": "sc:Sequence",
        canvases: [
          canvas(1, 1500, {
            "@context": "http://iiif.io/api/image/2/context.json",
            "@id": "https://lib.example/iiif/p1",
          }),
          canvas(2, 3000, {
            "@context": "http://iiif.io/api/image/2/context.json",
            "@id": "https://lib.example/iiif/p2/",
          }),
        ],
      },
    ],
    ...extra,
  };
}

describe("parseManifest", () => {
  test("Version 3: Seiten, Titel, Rechte und Hinweis", () => {
    const result = parseManifest(manifest3());

    expect(result.title).toBe("Der Mond");
    expect(result.rights).toBe("https://creativecommons.org/publicdomain/mark/1.0/");
    expect(result.notice).toBe("Bereitgestellt von der Beispielbibliothek");
    expect(result.pages).toEqual([
      { url: "https://lib.example/iiif/p1/full/max/0/default.jpg", width: 1500 },
      { url: "https://lib.example/iiif/p2/full/1920,/0/default.jpg", width: 3000 },
    ]);
  });

  test("Version 2: Seiten, Titel, Rechte und Hinweis", () => {
    const result = parseManifest(manifest2());

    expect(result.title).toBe("Der Mond");
    expect(result.rights).toBe("https://creativecommons.org/publicdomain/mark/1.0/");
    expect(result.notice).toBe("Digitalisiert von der Beispielbibliothek");
    expect(result.pages).toEqual([
      { url: "https://lib.example/iiif/p1/full/full/0/default.jpg", width: 1500 },
      { url: "https://lib.example/iiif/p2/full/1920,/0/default.jpg", width: 3000 },
    ]);
  });

  test("die Breite genau 1920 ist nicht breiter", () => {
    const data = manifest2();
    const canvases = (data.sequences as { canvases: { images: { resource: { width: number } }[] }[] }[])[0]
      .canvases;
    canvases[0].images[0].resource.width = 1920;
    canvases[1].images[0].resource.width = 1921;

    const urls = parseManifest(data).pages.map((page) => page.url.split("/full/")[1]);

    expect(urls).toEqual(["full/0/default.jpg", "1920,/0/default.jpg"]);
  });

  test("Image API 3 erkennt man auch am Kontext, Image API 2 sonst", () => {
    const data = manifest3();
    const items = data.items as { items: { items: { body: { service: unknown } }[] }[] }[];
    items[0].items[0].items[0].body.service = [
      { "@id": "https://lib.example/iiif/a", "@context": "http://iiif.io/api/image/3/context.json" },
    ];
    items[1].items[0].items[0].body.service = [{ id: "https://lib.example/iiif/b", type: "ImageService2" }];
    (items[1] as unknown as { width: number }).width = 100;
    (items[1].items[0].items[0].body as unknown as { width: number }).width = 100;

    const urls = parseManifest(data).pages.map((page) => page.url);

    expect(urls).toEqual([
      "https://lib.example/iiif/a/full/max/0/default.jpg",
      "https://lib.example/iiif/b/full/full/0/default.jpg",
    ]);
  });

  test("ohne Image-Service gilt die Bildadresse aus dem Manifest", () => {
    const data = manifest2();
    const canvases = (data.sequences as { canvases: { images: { resource: { service?: unknown } }[] }[] }[])[0]
      .canvases;
    delete canvases[0].images[0].resource.service;

    expect(parseManifest(data).pages[0].url).toBe("https://lib.example/img/1.jpg");
  });

  test("ohne Breite im Bild gilt die des Canvas, ohne beide `full`", () => {
    const data = manifest3();
    const items = data.items as { width?: number; items: { items: { body: { width?: number } }[] }[] }[];
    delete items[1].items[0].items[0].body.width;
    expect(parseManifest(data).pages[1].url).toContain("/full/1920,/");

    delete items[1].width;
    expect(parseManifest(data).pages[1]).toEqual({
      url: "https://lib.example/iiif/p2/full/max/0/default.jpg",
      width: null,
    });
  });

  test("ein Canvas ohne Bild bleibt eine Seite, damit die Zählung stimmt", () => {
    const data = manifest3();
    (data.items as unknown[]).splice(1, 0, { id: "https://lib.example/canvas/leer", type: "Canvas" });

    const pages = parseManifest(data).pages;

    expect(pages).toHaveLength(3);
    expect(pages[1]).toEqual({ url: "", width: null });
    expect(pages[2].url).toContain("/iiif/p2/");
  });

  test("nimmt das erste Bild eines Canvas", () => {
    const data = manifest2();
    const canvases = (data.sequences as { canvases: { images: unknown[] }[] }[])[0].canvases;
    canvases[0].images.push({ resource: { "@id": "https://lib.example/zweites.jpg" } });

    expect(parseManifest(data).pages[0].url).toContain("/iiif/p1/");
  });

  describe("Sprachen", () => {
    test("Deutsch, sonst Englisch, sonst der erste Wert", () => {
      expect(parseManifest(manifest3({ label: { en: ["B"], de: ["A"] } })).title).toBe("A");
      expect(parseManifest(manifest3({ label: { fr: ["C"], en: ["B"] } })).title).toBe("B");
      expect(parseManifest(manifest3({ label: { fr: ["C"], it: ["D"] } })).title).toBe("C");
      expect(parseManifest(manifest3({ label: { none: ["E"] } })).title).toBe("E");
      expect(parseManifest(manifest3({ label: { "de-AT": ["F"], en: ["B"] } })).title).toBe("F");
    });

    test("Version 2: Zeichenkette, Liste, Liste mit @language", () => {
      expect(parseManifest(manifest2({ label: "Nur Text" })).title).toBe("Nur Text");
      expect(parseManifest(manifest2({ label: ["Erster", "Zweiter"] })).title).toBe("Erster");
      expect(
        parseManifest(
          manifest2({
            label: [
              { "@language": "fr", "@value": "C" },
              { "@language": "en", "@value": "B" },
            ],
          }),
        ).title,
      ).toBe("B");
      expect(parseManifest(manifest2({ label: { "@value": "Objekt" } })).title).toBe("Objekt");
    });

    test("leere Werte zählen nicht", () => {
      expect(parseManifest(manifest3({ label: { de: ["  "], en: ["B"] } })).title).toBe("B");
      expect(parseManifest(manifest3({ label: undefined })).title).toBe("");
    });
  });

  test("`license` und `attribution` gelten auch in Version 3 und `rights` geht vor", () => {
    const data = manifest3({ license: "https://alt.example/", rights: undefined });
    expect(parseManifest(data).rights).toBe("https://alt.example/");
    expect(parseManifest(manifest3({ license: "https://alt.example/" })).rights).toBe(
      "https://creativecommons.org/publicdomain/mark/1.0/",
    );
    expect(
      parseManifest(manifest3({ requiredStatement: undefined, attribution: "Alt" })).notice,
    ).toBe("Alt");
  });

  test("der Titel wird auf 200 Zeichen gekürzt, nach Zeichen und nicht nach Code-Einheiten", () => {
    const long = "😀".repeat(250);
    const title = parseManifest(manifest3({ label: { de: [long] } })).title;

    expect([...title]).toHaveLength(200);
    expect(parseManifest(manifest3({ label: { de: ["a\n  b\tc"] } })).title).toBe("a b c");
  });

  test("HTML bleibt Text und wird weder entfernt noch gedeutet", () => {
    const html = '<img src=x onerror="alert(1)"><b>fett</b>';
    const result = parseManifest(
      manifest3({ label: { de: [html] }, requiredStatement: { value: { de: [html] } } }),
    );

    expect(result.title).toBe(html);
    expect(result.notice).toBe(html);
  });

  test.each([
    ["kein Objekt", "text"],
    ["null", null],
    ["leeres Objekt", {}],
    ["Version 3 ohne Canvas", { items: [] }],
    ["Version 2 ohne Canvas", { sequences: [{ canvases: [] }] }],
    ["Version 2 ohne Sequenz", { sequences: [] }],
  ])("wirft bei: %s", (_name, data) => {
    expect(() => parseManifest(data)).toThrow();
  });

  test("ein Manifest mit seltsamen Werten wirft nicht, sondern ergibt leere Seiten", () => {
    const result = parseManifest({ label: 5, items: [null, 7, { items: "x" }] });

    expect(result.title).toBe("");
    expect(result.pages).toEqual([
      { url: "", width: null },
      { url: "", width: null },
      { url: "", width: null },
    ]);
  });
});

// ---------- Abrufen ----------

function stubFetch(respond: (address: string) => Response) {
  const fetchMock = vi.fn(async (address: string) => respond(address));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function image(size: number, type = "image/jpeg", headers: Record<string, string> = {}): Response {
  return new Response(new Uint8Array(size), { headers: { "content-type": type, ...headers } });
}

describe("loadManifest", () => {
  test("ruft ohne Cookies und ohne Referrer ab", async () => {
    const fetchMock = stubFetch(() => Response.json(manifest3()));

    const result = await loadManifest(ARCHIVE);

    expect(result.pages).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledWith(ARCHIVE, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  });

  test("lehnt http ab, ohne abzurufen", async () => {
    const fetchMock = stubFetch(() => Response.json(manifest3()));

    await expect(loadManifest("http://archive.org/x.json")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("wirft bei einem Fehlerstatus und bei etwas, das kein Manifest ist", async () => {
    stubFetch(() => new Response("nein", { status: 500 }));
    await expect(loadManifest(ARCHIVE)).rejects.toThrow();

    stubFetch(() => new Response("<html>"));
    await expect(loadManifest(ARCHIVE)).rejects.toThrow();

    stubFetch(() => Response.json({ items: [] }));
    await expect(loadManifest(ARCHIVE)).rejects.toThrow();
  });
});

describe("loadImage", () => {
  const ADDRESS = "https://lib.example/iiif/p1/full/max/0/default.jpg";

  test("ruft ohne Cookies und ohne Referrer ab und liefert Bild und Endung", async () => {
    const fetchMock = stubFetch(() => image(10, "image/webp"));

    const loaded = await loadImage(ADDRESS);

    expect(loaded.extension).toBe("webp");
    expect(loaded.blob.type).toBe("image/webp");
    expect(loaded.blob.size).toBe(10);
    expect(fetchMock).toHaveBeenCalledWith(ADDRESS, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  });

  test.each([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["IMAGE/JPEG; charset=binary", "jpg"],
  ])("nimmt %s", async (type, extension) => {
    stubFetch(() => image(1, type));
    expect((await loadImage(ADDRESS)).extension).toBe(extension);
  });

  test.each(["image/gif", "image/svg+xml", "text/html", "application/pdf", ""])(
    "lehnt den Typ „%s“ ab",
    async (type) => {
      stubFetch(() => image(1, type));
      await expect(loadImage(ADDRESS)).rejects.toThrow();
    },
  );

  test("15 MiB gehen durch, ein Byte mehr nicht", async () => {
    stubFetch(() => image(MAX_IMAGE_BYTES));
    expect((await loadImage(ADDRESS)).blob.size).toBe(MAX_IMAGE_BYTES);

    stubFetch(() => image(MAX_IMAGE_BYTES + 1));
    await expect(loadImage(ADDRESS)).rejects.toThrow();
  });

  test("eine angekündigte Größe über 15 MiB genügt zur Ablehnung", async () => {
    stubFetch(() => image(1, "image/jpeg", { "content-length": String(MAX_IMAGE_BYTES + 1) }));
    await expect(loadImage(ADDRESS)).rejects.toThrow();
  });

  test("lehnt http und eine leere Adresse ab, ohne abzurufen", async () => {
    const fetchMock = stubFetch(() => image(1));

    await expect(loadImage("http://lib.example/a.jpg")).rejects.toThrow();
    await expect(loadImage("")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("wirft bei einem Fehlerstatus", async () => {
    stubFetch(() => new Response("weg", { status: 404, headers: { "content-type": "image/jpeg" } }));
    await expect(loadImage(ADDRESS)).rejects.toThrow();
  });
});

describe("isInCopyright", () => {
  test("erkennt „In Copyright“ von rightsstatements.org samt Varianten", () => {
    for (const rights of [
      "https://rightsstatements.org/vocab/InC/1.0/",
      "http://rightsstatements.org/vocab/InC/1.0/",
      "http://rightsstatements.org/page/InC/1.0/?language=de",
      "https://rightsstatements.org/vocab/InC-EDU/1.0/",
      "https://rightsstatements.org/vocab/InC-OW-EU/1.0/",
      "  https://rightsstatements.org/vocab/InC-RUU/1.0/  ",
    ]) {
      expect(isInCopyright(rights), rights).toBe(true);
    }
  });

  test("gemeinfreie, freie oder fehlende Angaben und ähnliche Adressen sind keine Warnung wert", () => {
    for (const rights of [
      "",
      "https://creativecommons.org/publicdomain/mark/1.0/",
      "http://creativecommons.org/publicdomain/zero/1.0/",
      "https://creativecommons.org/licenses/by/4.0/",
      "https://rightsstatements.org/vocab/NoC-NC/1.0/",
      "https://rightsstatements.org/vocab/InCorrect/1.0/",
      "https://rightsstatements.org.example.net/vocab/InC/1.0/",
      "https://example.net/rightsstatements.org/vocab/InC/1.0/",
      "In Copyright",
    ]) {
      expect(isInCopyright(rights), rights).toBe(false);
    }
  });
});
