# AP-24 — Titel aus dem PDF vorschlagen

**Modell:** mittel · **Hängt ab von:** AP-15, AP-21

## Ziel

Beim Import aus einem PDF bleibt das Titelfeld heute leer, obwohl der Titel
fast immer im PDF steht. Künftig schlägt die Importseite nach dem Öffnen einen
Titel vor. Man prüft ihn nur noch und ändert ihn bei Bedarf. Der Server bleibt
unverändert.

## Dateien, die entstehen oder sich ändern

- `frontend/src/lib/pdf.ts`: Titel aus Seite 1, Metadaten und Dateiname
- `frontend/src/lib/pdf.test.ts`
- `frontend/src/pages/import.ts`
- `frontend/src/pages/import.test.ts`
- `README.md`: Abschnitt „Bedienen“, Absatz „Buch aus einem PDF“

## Dateien, die unverändert bleiben

- `backend/`: Der Titel geht wie bisher mit `POST /api/books` an den Server
- `frontend/src/lib/api.ts`, `frontend/src/lib/dom.ts`
- `frontend/src/styles/`: Der Hinweis nutzt die vorhandene Klasse `hint`
- `frontend/package.json`, `frontend/package-lock.json`: PDF.js kann
  Textebene und Metadaten schon lesen
- `docs/SPEC.md`: Die Regeln stehen schon dort

## Spezifikation

Verbindlich ist `docs/SPEC.md`, „Import aus einem PDF“, Punkt
„Titelvorschlag“: Reihenfolge der Quellen, Regeln je Quelle, was als brauchbar
gilt und wann der Vorschlag ins Feld kommt.

**Warum diese Reihenfolge.** Probe am 31. Oktober 2026 mit zwei PDFs von
einfachvorlesen.de, in Chromium über „Drucken → Als PDF speichern“ erzeugt:

| PDF | Größte Schrift auf Seite 1 | Erstes Textstück | `info.Title` |
| --- | --- | --- | --- |
| Der Gruselpusel | „Der Gruselpusel“ | „NEU“ | „Der Gruselpusel - einfach vorlesen!“ |
| Mein erstes Naturbuch: Der Igel | „Mein erstes Naturbuch: Der Igel“ | dasselbe | „Mein erstes Naturbuch: Der Igel - einfach vorlesen!“ |

Die größte Schrift traf beide Male genau. Das erste Textstück traf nur einmal,
die Metadaten trugen den Namen der Seite mit. Sie und der Dateiname bleiben
Rückfallebenen für PDFs ohne Textebene, etwa Scans.

**`lib/pdf.ts`.**

- Reine, exportierte Funktionen ohne PDF.js, damit die Tests sie direkt
  prüfen: eine für Seite 1 aus Textstücken (`TextPiece` reicht), eine für die
  Metadaten aus `info.Title` und `dc:title`, eine für den Dateinamen. Jede
  liefert einen brauchbaren Titel oder `null`. Die gemeinsamen Regeln
  (Leerraum, zwei Buchstaben, 80 Zeichen) stehen einmal.
- `PdfDocument` bekommt `suggestTitle(): Promise<string | null>`. Sie geht die
  drei Quellen der Reihe nach durch und wirft nie: Scheitert das Lesen von
  Seite 1 oder der Metadaten, geht es mit der nächsten Quelle weiter.
- Kein Abruf an einen anderen Server, keine Ausgabe in die Konsole. Titel und
  Dateiname kommen nur ins Titelfeld.

**Importseite.**

- Nach erfolgreichem Öffnen eines PDFs ruft die Seite `suggestTitle()` auf.
- Ein Vorschlag kommt ins Feld, wenn es leer ist (nach `trim()`) oder genau
  den vorigen Vorschlag enthält. Darunter erscheint „Vorschlag aus dem PDF,
  bitte prüfen.“ mit Klasse `hint`. Ändert jemand das Feld, verschwindet der
  Hinweis, und der Inhalt gilt als getippt.
- Wählt man ein zweites PDF, ersetzt dessen Vorschlag den ersten nur, solange
  das Feld noch den ersten unverändert enthält.
- Ohne Vorschlag bleibt das Feld, wie es ist.
- Der Titel wird nur über `value` und `textContent` gesetzt, nie über
  `innerHTML`.

**Tests.** Textstücke, Metadaten und Dateinamen sind in den Tests von Hand
geschrieben. Für die Importseite liefert der vorhandene Ersatz für `openPdf`
zusätzlich `suggestTitle`. Kein Test liest ein echtes PDF.

**README.** Im Absatz „Buch aus einem PDF“ ein Satz: read2me schlägt einen
Titel vor, meist die größte Schrift auf der ersten Seite; bitte prüfen.

## Akzeptanzkriterien

- [ ] Seite 1: Die Textstücke mit mindestens 90 % der größten Schriftgröße ergeben den Titel, auch über zwei Zeilen; ein kleineres erstes Textstück wie „NEU“ gehört nicht dazu
- [ ] Seite 1 ohne Text oder mit einem Ergebnis über 80 Zeichen liefert `null`, dann gelten Metadaten und danach Dateiname
- [ ] Metadaten: `info.Title` vor `dc:title`; Titel mit Dateiendung, mit `Microsoft ` am Anfang, `untitled`, `unbenannt` und `ohne titel` gelten als unbrauchbar
- [ ] Dateiname: `der_kleine_drache.pdf` und `der-kleine-drache.pdf` ergeben „der kleine drache“, `Der Hase - Teil 1.pdf` behält den Bindestrich
- [ ] Ein Titel mit weniger als zwei Buchstaben ist unbrauchbar, Leerraum wird zusammengefasst
- [ ] `suggestTitle()` wirft nicht, auch wenn Seite 1 oder die Metadaten sich nicht lesen lassen
- [ ] Ein leeres Titelfeld bekommt den Vorschlag und den Hinweis; ein getippter Titel bleibt
- [ ] Ein zweites PDF ersetzt den unveränderten Vorschlag des ersten, nicht aber einen geänderten
- [ ] Ein Titel mit HTML erscheint als Text, es entsteht kein Element
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
