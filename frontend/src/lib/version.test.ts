import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CHECK_INTERVAL_MS,
  LATEST_RELEASE_API,
  UPDATE_KEY,
  checkForUpdate,
  isNewer,
  isNewerMajor,
  isReleaseVersion,
  ownVersion,
  releaseUrl,
} from "./version";
import type { CheckEnv, Fetch } from "./version";

const NOW = Date.UTC(2026, 10, 1, 12, 0, 0);

afterEach(() => {
  vi.unstubAllEnvs();
  localStorage.clear();
});

function release(tag: unknown): Response {
  return Response.json({ tag_name: tag, name: "irgendein Name" });
}

/** Ein `fetch`, das der Reihe nach die Antworten gibt; die letzte gilt für jede weitere Anfrage. */
function replies(...answers: (Response | Error)[]) {
  let call = 0;
  return vi.fn<Fetch>(() => {
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer.clone());
  });
}

function env(fetch: CheckEnv["fetch"], at = NOW, storage: CheckEnv["storage"] = localStorage) {
  return { fetch, storage, now: at };
}

/** Ein Speicher, wie ihn ein Browser im privaten Modus oder mit gesperrten Daten liefert. */
function brokenStorage(broken: "get" | "set" | "both"): CheckEnv["storage"] {
  const fail = () => {
    throw new DOMException("gesperrt", "SecurityError");
  };
  return {
    getItem: broken === "set" ? () => null : fail,
    setItem: broken === "get" ? () => undefined : fail,
  };
}

describe("eigene Version", () => {
  test("ohne gebaute Version heißt sie dev", () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "");
    expect(ownVersion()).toBe("dev");
  });

  test("sonst ist es die gebaute Version", () => {
    vi.stubEnv("VITE_READ2ME_VERSION", "1.2.0");
    expect(ownVersion()).toBe("1.2.0");
  });
});

describe("Vergleich", () => {
  test("X.Y.Z wird genau erkannt", () => {
    expect(isReleaseVersion("1.2.0")).toBe(true);
    expect(isReleaseVersion("10.20.30")).toBe(true);
    for (const text of ["dev", "", "1.2", "v1.2.0", "1.2.0-rc1", "1.2.0.1", " 1.2.0", "1.2.0\n"]) {
      expect(isReleaseVersion(text), JSON.stringify(text)).toBe(false);
    }
  });

  test("Zahl für Zahl, nicht als Text", () => {
    expect(isNewer("1.3.0", "1.2.0")).toBe(true);
    expect(isNewer("1.2.1", "1.2.0")).toBe(true);
    expect(isNewer("2.0.0", "1.99.99")).toBe(true);
    expect(isNewer("1.10.0", "1.9.0")).toBe(true);
    expect(isNewer("1.2.10", "1.2.9")).toBe(true);
  });

  test("gleiche und ältere Versionen sind nicht neuer", () => {
    expect(isNewer("1.2.0", "1.2.0")).toBe(false);
    expect(isNewer("1.1.9", "1.2.0")).toBe(false);
    expect(isNewer("0.9.0", "1.0.0")).toBe(false);
    expect(isNewer("1.9.0", "1.10.0")).toBe(false);
  });

  test("etwas, das keine Version ist, ist nie neuer", () => {
    expect(isNewer("dev", "1.2.0")).toBe(false);
    expect(isNewer("1.3.0", "dev")).toBe(false);
  });

  test("neue Hauptversion nur bei größerer erster Zahl", () => {
    expect(isNewerMajor("2.0.0", "1.2.0")).toBe(true);
    expect(isNewerMajor("1.3.0", "1.2.0")).toBe(false);
    expect(isNewerMajor("1.2.0", "2.0.0")).toBe(false);
    expect(isNewerMajor("2.0.0", "dev")).toBe(false);
  });

  test("die Adresse des Releases bildet die Seite selbst", () => {
    expect(releaseUrl("1.3.0")).toBe("https://github.com/cooling75/read2me/releases/tag/v1.3.0");
  });
});

describe("Prüfung auf eine neue Version", () => {
  test("bei dev geht keine Anfrage hinaus und nichts wird gespeichert", async () => {
    const fetch = replies(release("v9.0.0"));
    await expect(checkForUpdate("dev", env(fetch))).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem(UPDATE_KEY)).toBeNull();
  });

  test("die Anfrage nutzt Adresse, credentials, referrerPolicy und Header der SPEC", async () => {
    const fetch = replies(release("v1.2.0"));
    await checkForUpdate("1.2.0", env(fetch));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      "https://api.github.com/repos/cooling75/read2me/releases/latest",
      {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/vnd.github+json" },
      },
    );
    expect(LATEST_RELEASE_API).toBe(
      "https://api.github.com/repos/cooling75/read2me/releases/latest",
    );
  });

  test("v1.3.0 bei eigener 1.2.0 ist eine neuere Version, v2.0.0 auch", async () => {
    await expect(checkForUpdate("1.2.0", env(replies(release("v1.3.0"))))).resolves.toBe("1.3.0");
    localStorage.clear();
    await expect(checkForUpdate("1.2.0", env(replies(release("v2.0.0"))))).resolves.toBe("2.0.0");
  });

  test("gleiche oder ältere Version zeigt nichts an", async () => {
    await expect(checkForUpdate("1.2.0", env(replies(release("v1.2.0"))))).resolves.toBeNull();
    localStorage.clear();
    await expect(checkForUpdate("1.2.0", env(replies(release("v1.1.5"))))).resolves.toBeNull();
  });

  test.each([
    ["ohne v", "1.3.0"],
    ["nur zwei Zahlen", "v1.3"],
    ["mit Zusatz", "v1.3.0-rc1"],
    ["mit Leerraum", "v1.3.0 "],
    ["mit Zeilenumbruch", "v1.3.0\n"],
    ["ein Wort", "latest"],
    ["eine Zahl", 130],
    ["nichts", null],
    ["HTML", '<img src=x onerror="alert(1)">'],
    ["HTML hinter einer Version", "v1.3.0<script>alert(1)</script>"],
  ])("tag_name in anderer Form (%s) zeigt nichts an", async (_name, tag) => {
    await expect(checkForUpdate("1.2.0", env(replies(release(tag))))).resolves.toBeNull();
    expect(document.body.children).toHaveLength(0);
  });

  test("eine Antwort ohne tag_name oder in anderer Form zeigt nichts an", async () => {
    for (const body of [{}, [], "v1.3.0", 5, null]) {
      localStorage.clear();
      const answer = Response.json(body);
      await expect(checkForUpdate("1.2.0", env(replies(answer)))).resolves.toBeNull();
    }
  });

  test.each([
    ["404", new Response("{}", { status: 404 })],
    ["Limit von GitHub", Response.json({ tag_name: "v9.0.0" }, { status: 403 })],
    ["Limit mit 429", Response.json({ tag_name: "v9.0.0" }, { status: 429 })],
    ["Serverfehler", Response.json({ tag_name: "v9.0.0" }, { status: 500 })],
    ["Netzfehler", new TypeError("Failed to fetch")],
    ["kaputtes JSON", new Response("{nicht json", { status: 200 })],
    ["leere Antwort", new Response("", { status: 200 })],
  ])("%s zeigt nichts an", async (_name, answer) => {
    await expect(checkForUpdate("1.2.0", env(replies(answer)))).resolves.toBeNull();
  });

  test("wirft nie, auch wenn fetch selbst wirft", async () => {
    const fetch = vi.fn(() => {
      throw new Error("sofort");
    });
    await expect(checkForUpdate("1.2.0", env(fetch))).resolves.toBeNull();
  });
});

describe("höchstens eine Anfrage in 24 Stunden", () => {
  test("innerhalb von 24 Stunden geht keine zweite Anfrage hinaus", async () => {
    const fetch = replies(release("v1.3.0"));
    await checkForUpdate("1.2.0", env(fetch, NOW));
    await checkForUpdate("1.2.0", env(fetch, NOW + CHECK_INTERVAL_MS - 1));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("nach 24 Stunden fragt die Seite wieder", async () => {
    const fetch = replies(release("v1.3.0"), release("v1.4.0"));
    await checkForUpdate("1.2.0", env(fetch, NOW));
    await expect(checkForUpdate("1.2.0", env(fetch, NOW + CHECK_INTERVAL_MS))).resolves.toBe(
      "1.4.0",
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test("auch nach einem Fehler folgt die nächste Anfrage erst nach 24 Stunden", async () => {
    const offline = replies(new TypeError("Failed to fetch"));
    await checkForUpdate("1.2.0", env(offline, NOW));
    const later = replies(release("v1.3.0"));
    await expect(checkForUpdate("1.2.0", env(later, NOW + 60_000))).resolves.toBeNull();
    expect(later).not.toHaveBeenCalled();
    await expect(checkForUpdate("1.2.0", env(later, NOW + CHECK_INTERVAL_MS))).resolves.toBe(
      "1.3.0",
    );
  });

  test.each([404, 403, 500])("auch nach Status %i", async (status) => {
    await checkForUpdate("1.2.0", env(replies(new Response("{}", { status })), NOW));
    const later = replies(release("v1.3.0"));
    await checkForUpdate("1.2.0", env(later, NOW + 1000));
    expect(later).not.toHaveBeenCalled();
  });

  test("innerhalb der 24 Stunden bleibt der Hinweis, ohne dass gefragt wird", async () => {
    await checkForUpdate("1.2.0", env(replies(release("v1.3.0")), NOW));
    const fetch = replies(release("v9.9.9"));
    await expect(checkForUpdate("1.2.0", env(fetch, NOW + 3_600_000))).resolves.toBe("1.3.0");
    expect(fetch).not.toHaveBeenCalled();
  });

  test("hat der Owner inzwischen aktualisiert, verschwindet der Hinweis", async () => {
    await checkForUpdate("1.2.0", env(replies(release("v1.3.0")), NOW));
    const fetch = replies(release("v9.9.9"));
    await expect(checkForUpdate("1.3.0", env(fetch, NOW + 1000))).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("gemerkt wird Zeitpunkt und gefundene Version, bei einem Fehler keine", async () => {
    await checkForUpdate("1.2.0", env(replies(release("v1.3.0")), NOW));
    expect(JSON.parse(localStorage.getItem(UPDATE_KEY)!)).toEqual({ at: NOW, found: "1.3.0" });

    localStorage.clear();
    await checkForUpdate("1.2.0", env(replies(new TypeError("offline")), NOW));
    expect(JSON.parse(localStorage.getItem(UPDATE_KEY)!)).toEqual({ at: NOW, found: null });
  });

  test("gleichzeitige Aufrufe fragen nur einmal", async () => {
    const fetch = replies(release("v1.3.0"));
    await Promise.all([
      checkForUpdate("1.2.0", env(fetch, NOW)),
      checkForUpdate("1.2.0", env(fetch, NOW)),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["kein JSON", "{kaputt"],
    ["kein Objekt", "5"],
    ["null", "null"],
    ["Zeit fehlt", JSON.stringify({ found: null })],
    ["Zeit als Text", JSON.stringify({ at: "heute", found: null })],
    ["Zeit in der Zukunft", JSON.stringify({ at: NOW + 1000, found: null })],
    ["Version fehlt", JSON.stringify({ at: NOW - 1000 })],
    ["Version keine Version", JSON.stringify({ at: NOW - 1000, found: "<b>9.9.9</b>" })],
    ["Version als Zahl", JSON.stringify({ at: NOW - 1000, found: 3 })],
  ])("ein kaputter Eintrag (%s) gilt als nicht vorhanden", async (_name, stored) => {
    localStorage.setItem(UPDATE_KEY, stored);
    const fetch = replies(release("v1.3.0"));
    await expect(checkForUpdate("1.2.0", env(fetch, NOW))).resolves.toBe("1.3.0");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("ohne nutzbares localStorage", () => {
  test("ohne Speicher geht keine Anfrage hinaus", async () => {
    const fetch = replies(release("v1.3.0"));
    await expect(checkForUpdate("1.2.0", env(fetch, NOW, null))).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each(["get", "set", "both"] as const)(
    "wirft der Speicher beim Zugriff (%s), geht keine Anfrage hinaus",
    async (broken) => {
      const fetch = replies(release("v1.3.0"));
      await expect(
        checkForUpdate("1.2.0", env(fetch, NOW, brokenStorage(broken))),
      ).resolves.toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
