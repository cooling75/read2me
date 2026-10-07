# AP-3 — Buch-Import im Frontend

**Modell:** mittel · **Hängt ab von:** AP-11

## Ziel

Eine Seite, auf der ein Buch aus Fotos entsteht: auswählen, sortieren, zuschneiden, drehen, betiteln, hochladen. Muss auf dem Telefon bedienbar sein, weil dort fotografiert wird.

## Dateien, die entstehen oder sich ändern

- `frontend/src/pages/import.ts`
- `frontend/src/lib/crop.ts`
- `frontend/src/lib/api.ts`
- `frontend/src/styles/import.css`
- `frontend/src/pages/import.test.ts`
- `frontend/src/main.ts`

## Dateien, die unverändert bleiben

- `backend/`
- `frontend/src/pages/read.ts`

## Spezifikation

Die Seite liegt unter `/#/import` (`docs/SPEC.md`, Frontend-Adressen).
`pages/import.ts` exportiert `mount(root: HTMLElement): void` und wird in
`main.ts` eingetragen. Die Weiche in `main.ts` und `lib/api.ts` gibt es seit
AP-11; dieses Paket trägt seine Adresse ein und erweitert `api.ts`.

Antwortet `GET /api/books` mit 404, ist niemand angemeldet: Die Seite führt
dann zur Startseite `/`, wo man sich anmeldet (AP-11). Nach erfolgreichem
Hochladen führt sie zu `/#/books/{book_id}`, wo Texte und Fragen eingetragen
werden.

Ablauf auf einer Seite: Titel eingeben, Fotos über ein Dateifeld wählen
(`accept="image/*"`, `multiple`), Vorschau als Raster in Auswahlreihenfolge.

Je Seite: per Ziehen umsortieren, rechteckig zuschneiden, in 90-Grad-Schritten
drehen, entfernen. Zuschnitt und Drehung passieren im Browser über ein Canvas,
bevor hochgeladen wird — der Server bekommt nur das fertige Bild.

Hochladen in Stapeln zu je drei Bildern mit sichtbarem Fortschritt. Bricht der
Upload ab, wird das angelegte Buch über `DELETE /api/books/{id}` wieder
entfernt, damit kein halbes Buch zurückbleibt.

Bedienelemente mindestens 44 mal 44 Pixel. Keine Hover-abhängige Funktion.

## Akzeptanzkriterien

- [ ] Zwanzig Seiten lassen sich auf einem Telefon in unter fünf Minuten importieren
- [ ] Ein Abbruch mitten im Hochladen hinterlässt kein Buch in der Liste
- [ ] Zuschnitt und Drehung sind im hochgeladenen Bild enthalten
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
