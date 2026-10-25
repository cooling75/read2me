# AP-21 — Gemeinsame DOM-Hilfsfunktion

**Modell:** günstig · **Hängt ab von:** AP-3, AP-6, AP-11

## Ziel

Die Hilfsfunktion `h()`, die ein Element mit Attributen und Kindern baut,
steht viermal wortgleich im Frontend, weil kein Paket ein `lib/dom.ts`
vorsah. Künftig steht sie einmal in `frontend/src/lib/dom.ts`, und die vier
Seiten importieren sie. Am Verhalten der Seiten ändert sich nichts.

## Dateien, die entstehen oder sich ändern

- `frontend/src/lib/dom.ts` (neu)
- `frontend/src/lib/dom.test.ts` (neu)
- `frontend/src/pages/home.ts`
- `frontend/src/pages/book.ts`
- `frontend/src/pages/import.ts`
- `frontend/src/pages/read.ts`

## Dateien, die unverändert bleiben

- Alle Tests unter `frontend/src/pages/`: Sie laufen unverändert weiter
- `frontend/package.json`, `frontend/package-lock.json`
- `frontend/src/lib/` außer der neuen `dom.ts` und `dom.test.ts`
- `frontend/src/styles/`, `frontend/index.html`, `backend/`

## Spezifikation

**`lib/dom.ts`.** Genau die Funktion, die heute in den vier Seiten steht,
mit `export`:

```ts
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value);
  }
  element.append(...children);
  return element;
}
```

Darüber ein kurzer Kommentar auf Deutsch, was die Funktion tut. Keine weiteren
Funktionen, keine geänderte Signatur.

**Die vier Seiten.** Die eigene Definition von `h` entfällt, dafür
`import { h } from "../lib/dom";` bei den übrigen Importen. Sonst ändert sich
keine Zeile.

**`lib/dom.test.ts`.**

- `h` setzt jedes Attribut aus `attrs` per `setAttribute`, auch `class`,
  `aria-label` und `data-*`.
- Texte werden zu Textknoten: `h("p", {}, "<b>x</b>")` hat keinen Kindknoten
  vom Typ Element, und `textContent` ist `<b>x</b>`.
- Knoten und Texte stehen in der Reihenfolge der Argumente.
- Ohne `attrs` hat das Element keine Attribute.
- Kein Modul unter `frontend/src/` außer `lib/dom.ts` definiert eine eigene
  Funktion `h`. Der Test liest die Quelltexte mit
  `import.meta.glob("../**/*.ts", { query: "?raw", import: "default", eager: true })`
  und sucht nach `function h<` am Zeilenanfang. Das geht ohne neue
  Abhängigkeit; Vitest beherrscht `import.meta.glob` von Vite.

## Akzeptanzkriterien

- [ ] `h` steht nur in `frontend/src/lib/dom.ts`; der Test über die Quelltexte prüft das
- [ ] Die Tests in `lib/dom.test.ts` prüfen Attribute, Textknoten, Reihenfolge und den Fall ohne `attrs`
- [ ] Die vorhandenen Tests unter `frontend/src/pages/` laufen unverändert grün
- [ ] `npm run build` läuft durch
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
