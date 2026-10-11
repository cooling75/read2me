# AP-18 — Bücherregal in den Leseansichten

**Modell:** mittel · **Hängt ab von:** AP-6, AP-17

## Ziel

Nach einem Buch zurück ins Regal und gemeinsam das nächste aussuchen, ohne
neue Links. Wer vorliest, öffnet das Regal. Beide sehen die Titelbilder, das
Kind tippt auf ein Buch und wünscht es sich, wer vorliest öffnet es.

## Dateien, die entstehen oder sich ändern

- `frontend/src/pages/read.ts`
- `frontend/src/pages/read.test.ts`
- `frontend/src/lib/ws.ts`: Typen und Senden der neuen Nachrichten
- `frontend/src/lib/preload.ts`, nur falls das Laden eines zweiten Buchs es
  braucht
- `frontend/src/styles/read.css`
- `README.md` (Abschnitt „Bedienen“)

## Dateien, die unverändert bleiben

- `backend/`: Die Server-Seite hat AP-17 gebaut
- `frontend/src/pages/home.ts`, `book.ts`, `import.ts`, `frontend/src/lib/api.ts`
- `frontend/package.json`, `frontend/package-lock.json`

## Spezifikation

Verbindlich sind in `docs/SPEC.md` `GET /api/shelf`, der Zugriff mit
Sitzungstoken und im Sync-Protokoll die Regeln 16 bis 21. Die Leseansichten
aus AP-6 gelten weiter; dieses Paket ergänzt sie.

**Wer vorliest.**

- In der Kopfleiste ein Knopf „Bücherregal“, jederzeit. Auf der letzten Seite
  zusätzlich ein deutlicher Knopf „Nächstes Buch aussuchen“ im Textbereich.
  Beide senden `shelf`.
- Im Regal wählt ein Tippen ein Buch aus und markiert es. Darunter erscheint
  der Knopf „„{Titel}“ lesen“, der `open` sendet. Ein zweiter Knopf „Zurück
  zum Buch“ sendet `open` mit dem aktuellen Buch.
- Kommt ein `wish`, erscheint ein Herz auf dem Titelbild, dazu bis zur
  nächsten Wahl der Hinweis „Gewünscht: {Titel}“.

**Das Kind.**

- Im Regal sendet ein Tippen auf ein Titelbild `wish`. Sonst bleibt es bei
  AP-6: keine Knöpfe außer „Beenden“.
- Ein `wish` zeigt auch hier ein Herz auf dem Titelbild, wie beim Winken.

**Regal für beide.**

- Es erscheint, sobald `state` `"shelf": true` meldet, und verschwindet bei
  `"shelf": false`.
- Inhalt aus `GET /api/shelf` mit dem Sitzungstoken. Titelbilder sind
  `/media/books/{book_id}/0_480.webp`, geladen wie die übrigen Bilder über
  `fetch` mit Token und als Blob-URL angezeigt. Darunter steht der Titel, nur
  als Text. Das zuletzt gelesene Buch ist als „Gerade gelesen“ markiert.
- Raster, das bei 375 Pixeln Breite zwei Spalten hat; Bedienelemente mindestens
  44 mal 44 Pixel.

**Buchwechsel.**

- Meldet `state` ein anderes `book_id`, lädt die Ansicht das neue Buch über
  `GET /api/books/{book_id}` und lädt alle Bilder vor, mit dem bekannten
  Ladebildschirm. Danach zeigt sie die Seite aus dem jüngsten `state`.
- Die Blob-URLs des alten Buchs werden freigegeben, ebenso die der Titelbilder,
  sobald das Regal schließt.
- Titel in der Kopfleiste, Text und Frage kommen vom neuen Buch.
- Kommt während des Ladens ein weiterer Wechsel, gewinnt der neueste.
- Neu verbinden (Regel 2) braucht nichts Besonderes: Der erste `state` gibt
  Buch und Regal vor.

**`ws.ts`.** Der Typ `state` bekommt `shelf`, dazu der neue Typ `wish`.
Unbekannte Felder und Typen ignoriert die Ansicht weiter (Regel 21).

**README.** Unter „Bedienen“ ein Absatz „Mehrere Bücher an einem Abend“:
Regal öffnen, das Kind tippt auf sein Wunschbuch, wer vorliest öffnet es. Die
Links bleiben dieselben.

## Akzeptanzkriterien

- [ ] Der Vorleser sieht „Bücherregal“ immer und auf der letzten Seite zusätzlich „Nächstes Buch aussuchen“; beide senden `shelf`
- [ ] Bei `"shelf": true` zeigen beide Ansichten das Regal mit Titelbildern und Titeln aus `GET /api/shelf`; das aktuelle Buch ist markiert
- [ ] Ein Tippen des Kindes sendet `wish`; ein empfangener `wish` zeigt bei beiden ein Herz auf dem richtigen Titelbild und beim Vorleser „Gewünscht: {Titel}“
- [ ] Der Vorleser wählt aus und öffnet mit „„{Titel}“ lesen“ (`open`); „Zurück zum Buch“ sendet `open` mit dem aktuellen Buch
- [ ] Ein `state` mit anderem `book_id` lädt das neue Buch samt Bildern und zeigt danach dessen Seite; die Blob-URLs des alten Buchs sind freigegeben
- [ ] Zwei schnelle Wechsel hintereinander enden beim neuesten Buch
- [ ] Ein Titel mit HTML erscheint als Text
- [ ] Beide Ansichten sind im Regal bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
