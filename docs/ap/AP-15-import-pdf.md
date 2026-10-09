# AP-15 — Import aus einem PDF

**Modell:** mittel · **Hängt ab von:** AP-3, AP-11

## Ziel

Ein Buch aus einem PDF anlegen, etwa aus dem Scan einer Scanner-App oder dem
PDF einer Bibliothek. Die Seiten landen im Import-Editor wie Fotos. Enthält
das PDF Text, wird er als Vorlesetext übernommen.

## Dateien, die entstehen oder sich ändern

- `frontend/src/lib/pdf.ts` (neu): PDF.js laden, Seiten rendern, Text
  herausziehen und aufbereiten
- `frontend/src/lib/pdf.test.ts` (neu)
- `frontend/src/pages/import.ts`
- `frontend/src/pages/import.test.ts`
- `frontend/src/styles/import.css`
- `frontend/package.json`, `frontend/package-lock.json`: `pdfjs-dist` als
  Abhängigkeit, freigegeben am 9. Oktober 2026
- `frontend/vite.config.ts`, nur falls der Worker von PDF.js es braucht
- `README.md` (Abschnitt „Bedienen“)

## Dateien, die unverändert bleiben

- `backend/`: Der Server bekommt nur fertige Bilder und Texte über die
  vorhandenen Endpunkte
- `frontend/src/lib/api.ts`: `updatePage` gibt es seit AP-11
- `frontend/src/lib/crop.ts`
- `frontend/src/pages/read.ts`, `frontend/src/pages/book.ts`

## Spezifikation

Regeln in `docs/SPEC.md`, Abschnitte „Import aus einem PDF“, „Lange Werke“ und
„Texterkennung“ (Regeln 2 bis 5 der Nachbearbeitung). `CLAUDE.md` führt
PDF.js im Stack.

**`lib/pdf.ts`.**

- PDF.js per dynamischem `import()` laden, erst wenn ein PDF gewählt ist. Der
  Worker wird von Vite mitgebaut und vom eigenen Server geladen
  (`GlobalWorkerOptions.workerSrc`), nie von einem CDN. `getDocument` mit
  `isEvalSupported: false`. Keine Einstellung, die Schriften, CMaps oder
  anderes von fremden Servern holt.
- PDF.js steckt hinter einer kleinen eigenen Schnittstelle (öffnen,
  Seitenzahl, Seite rendern, Text einer Seite), damit die Tests ohne Canvas
  auskommen.
- Rendern: eine Seite nach der anderen, Maßstab so, dass die Breite 1920 Pixel
  ist, Ergebnis über `canvas.toBlob("image/jpeg", 0.9)`. Nach jeder Seite
  `page.cleanup()`, damit ein langes PDF das Telefon nicht überfordert.
- Text: Zeilen aus den Textstücken (`hasEOL`), Absätze nach dem senkrechten
  Abstand (SPEC), danach die Regeln 2 bis 5 aus „Texterkennung“ als reine,
  einzeln getestete Funktion. AP-13 setzt dieselben Regeln in Python um; die
  SPEC ist die gemeinsame Quelle, Code wird nicht geteilt.

**Importseite.**

- Neben dem Dateifeld für Fotos ein zweiter Weg „Aus einem PDF“ mit eigenem
  Dateifeld (`accept="application/pdf"`).
- Nach dem Wählen: Zahl der Seiten, bei Bedarf der Bereich „Seiten von …
  bis …“ nach „Lange Werke“, die Checkbox „Text aus dem PDF als Vorlesetext
  übernehmen“ (nur wenn mindestens eine Seite Text hat, vorausgewählt) und ein
  Knopf „Übernehmen“. Den Bereich baut dieses Paket so, dass AP-14 ihn für den
  Import über einen Link mitnutzen kann.
- „Übernehmen“ rendert die Seiten mit sichtbarem Fortschritt und übergibt sie
  in der Reihenfolge des PDFs an `addFiles`. Ab da gilt der Ablauf von AP-3.
- Der Text gehört zum Eintrag im Editor (`Item`): Er bleibt beim Zuschneiden,
  Drehen und Sortieren an seiner Seite und fällt mit ihr weg.
- Nach dem letzten Stapel des Uploads entsprechen die Seiten der Antwort in
  `index`-Reihenfolge den Einträgen des Editors. Für jeden Eintrag mit Text
  folgt `updatePage` mit `question: null`, nacheinander. Danach geht es wie
  bisher zu `/#/books/{book_id}`. Schlägt das Speichern eines Textes fehl,
  bleibt die Importseite stehen und meldet es mit einem Link zum Buch; das Buch
  bleibt bestehen.
- Abgelehnt mit verständlicher Meldung: PDFs mit Passwort, PDFs über 200 MiB,
  Dateien, die PDF.js nicht lesen kann.

**Tests.** Die Schnittstelle zu PDF.js wird in den Tests ersetzt; jsdom hat
kein Canvas. Einmal im echten Browser prüfen, dass ein PDF mit Text und ein
gescanntes PDF ohne Text richtig ankommen, von Hand oder mit Playwright.

**README.** Unter „Bedienen“ ein Absatz „Buch aus einem PDF“, dazu der Tipp:
Die Scanner-Funktion des Telefons (am iPhone in der Notizen- oder Dateien-App
„Dokumente scannen“, unter Android in Google Drive) begradigt die Seiten. Das
ergibt schönere Bilder und eine bessere Texterkennung.

## Akzeptanzkriterien

- [ ] PDF.js wird erst beim Wählen eines PDFs geladen; die Startseite und die Leseansicht laden es nie
- [ ] `getDocument` bekommt `isEvalSupported: false`; der Worker kommt vom eigenen Server
- [ ] Die Seiten eines PDFs stehen im Editor in der Reihenfolge des PDFs; Zuschneiden, Drehen, Entfernen und Hochladen funktionieren wie bei Fotos
- [ ] Ein PDF, das in den Editor passt, wird ganz übernommen; bei einem längeren gilt der Bereich, und mehr Seiten, als im Editor Platz haben, lassen sich nicht wählen
- [ ] Die Aufbereitung des Textes hat für die Absatzregel und jede übernommene Regel aus `docs/SPEC.md` einen eigenen Test
- [ ] Ein Text bleibt beim Sortieren an seiner Seite, fällt beim Entfernen weg und landet nach dem Hochladen an der richtigen Seite; die Mitmach-Frage ist `null`
- [ ] Ohne Haken bei „Text aus dem PDF …“ wird kein Text gespeichert
- [ ] Ein fehlgeschlagenes Speichern eines Textes lässt das Buch bestehen und wird gemeldet
- [ ] PDFs mit Passwort, über 200 MiB und unlesbare Dateien werden mit Meldung abgelehnt
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
