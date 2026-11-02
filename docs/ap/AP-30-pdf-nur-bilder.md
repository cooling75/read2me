# AP-30 — PDF: nur die Bilder zeigen

**Modell:** mittel · **Hängt ab von:** AP-15, AP-24

## Ziel

Vorlesegeschichten als PDF, etwa von einfachvorlesen.de, sind A4-Seiten mit
viel Text und manchmal einer Illustration. Das Kind sieht heute das ganze
Blatt, die Illustration nimmt darauf nur 8 bis 26 % der Fläche ein. Künftig
kann man beim Import „Nur die Bilder zeigen“ wählen: Das Kind sieht die
Illustration so groß wie möglich, der Text kommt wie bisher zum Vorleser.

## Dateien, die entstehen oder sich ändern

- `frontend/src/lib/pdf.ts`: Illustration finden, Ausschnitt rendern
- `frontend/src/lib/pdf.test.ts`
- `frontend/src/pages/import.ts`
- `frontend/src/pages/import.test.ts`
- `frontend/src/styles/import.css`: nur falls die Checkbox mehr braucht als
  die Regeln von „Text aus dem PDF als Vorlesetext übernehmen“
- `README.md`: Abschnitt „Bedienen“, Absatz „Buch aus einem PDF“

## Dateien, die unverändert bleiben

- `backend/`: Er bekommt wie bisher fertige Bilder und Texte
- `frontend/src/pages/read.ts`: Die Leseansichten zeigen jedes Bild schon
  so groß wie möglich
- `frontend/package.json`, `frontend/package-lock.json`: PDF.js liefert
  Operatorliste und Ausschnitt schon
- `docs/SPEC.md`: Die Regeln stehen schon dort

## Spezifikation

Verbindlich ist `docs/SPEC.md`, „Import aus einem PDF“, Punkt „Nur die Bilder
zeigen“: wann die Checkbox erscheint, was als Illustration zählt, wie der
Ausschnitt gerendert wird und was Seiten ohne Illustration zeigen.

**Probe vom 2. November 2026** mit drei PDFs von einfachvorlesen.de, je A4:

| PDF | Seiten | mit Illustration | Fläche | Pixelbreite |
| --- | --- | --- | --- | --- |
| Der Gruselpusel | 9 | 6 | 9–25 % | 214–1200 |
| Die Wackelzahn-Bande, Teil 2 | 29 | 10 | 8–26 % | 199–559 |
| Ein kaputter Fuß … | 6 | 3 | 9–18 % | 214–625 |

Auf jeder Seite steht zusätzlich ein Logo mit 0,4 % der Fläche, auf der
letzten Seite mehrere kleine Logos unter 3 %. Die Grenze von 5 % lässt sie
alle weg.

**`lib/pdf.ts`.**

- Eine reine, exportierte Funktion, die aus `fnArray` und `argsArray` einer
  Operatorliste, den Nummern der Operatoren und dem Rechteck der Seite die
  Illustration bestimmt: Rechteck in PDF-Einheiten und Pixelbreite des
  Bilds, oder `null`. Sie verfolgt die Transformation über `save`,
  `restore`, `transform` sowie Anfang und Ende von Form-XObjects. So lässt
  sie sich ohne PDF.js prüfen.
- `PdfDocument` bekommt eine Methode, die die Illustration einer Seite
  liefert, und `render` einen optionalen Ausschnitt. Ohne Ausschnitt rendert
  `render` wie bisher.
- Weiterhin kein Abruf an einen anderen Server.

**Importseite.**

- Die Checkbox „Nur die Bilder zeigen“ steht unter „Text aus dem PDF als
  Vorlesetext übernehmen“, mit dem Hinweis: „Für Vorlesegeschichten: Das
  Kind sieht nur die Illustrationen, groß. Seiten ohne Illustration zeigen das
  vorige Bild weiter.“
- Beim Übernehmen bestimmt die Seite je PDF-Seite im gewählten Bereich, ob
  sie eine Illustration hat, und rendert entsprechend. Eine Seite ohne
  Illustration bekommt eine Kopie des vorigen Ausschnitts als eigenes Bild.
  Der Fortschritt „Seite 3 von 12 wird aus dem PDF gelesen …“ bleibt.
- Texte, Reihenfolge, Grenzen und Fehlerbehandlung bleiben wie in AP-15.

**Tests.** Operatorlisten, Transformationen und Seiten werden in den Tests
von Hand gebaut, kein Test liest ein echtes PDF. Für die Importseite liefert
der vorhandene Ersatz für `openPdf` zusätzlich Illustrationen und gerenderte
Ausschnitte.

**Von Hand, im echten Browser.** Die drei PDFs aus der Probe liegen unter
`~/read2me-probe`. Sie kommen nie ins Repo, auch nicht als Testdaten. Mit ihnen
im echten Browser importieren, mit und ohne Checkbox, und die Ausschnitte mit
den Seiten vergleichen.

**README.** Im Absatz „Buch aus einem PDF“ ein Satz: Bei Vorlesegeschichten
mit wenigen Bildern zeigt „Nur die Bilder zeigen“ dem Kind nur die
Illustrationen, groß; der Text bleibt beim Vorleser.

## Akzeptanzkriterien

- [ ] Die Funktion findet das größte Bild einer Seite, auch unter verschachtelten `save`, `transform` und Form-XObjects, und gibt sein Rechteck und seine Pixelbreite zurück
- [ ] Bilder unter 5 % der Seitenfläche, Bildmasken und Bilder außerhalb der Seite zählen nicht; ein teilweise überstehendes Bild wird auf die Seite begrenzt
- [ ] Die Checkbox erscheint nur bei einem PDF mit mindestens einer Illustration und ist nicht vorausgewählt
- [ ] Mit Checkbox wird eine Seite mit Illustration als Ausschnitt gerendert, so breit wie das Bild, höchstens 1920 Pixel
- [ ] Eine Seite ohne Illustration bekommt das Bild der letzten Seite davor im Bereich; ohne eine solche wird sie ganz gerendert
- [ ] Jede PDF-Seite bleibt eine Seite mit ihrem eigenen Text; ohne Checkbox ist alles wie bisher
- [ ] Im echten Browser zeigen die Ausschnitte der drei PDFs genau die Illustrationen, ohne Logo und ohne Text
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
