# AP-2 — Buch-Import im Backend

**Modell:** günstig · **Hängt ab von:** AP-1

## Ziel

Bücher anlegen, Seitenbilder hochladen, in drei Auflösungen ablegen, umsortieren und löschen.

## Dateien, die entstehen oder sich ändern

- `backend/app/api/books.py`
- `backend/app/images.py`
- `backend/app/auth.py`
- `backend/app/main.py`
- `backend/tests/test_books.py`
- `backend/tests/test_images.py`

## Dateien, die unverändert bleiben

- `backend/app/models.py`
- `backend/app/repository.py`
- `frontend/`

## Spezifikation

Endpunkte `GET|POST /api/books`, `GET|DELETE /api/books/{book_id}`,
`POST|PATCH /api/books/{book_id}/pages` und `PATCH /api/pages/{page_id}` genau
nach `docs/SPEC.md`.

Dazu die Bildauslieferung `GET /media/books/{book_id}/{index}_{width}.webp`
für den Owner. Den Zugriff mit Sitzungstoken ergänzt AP-5.

`auth.py` prüft den `OWNER_TOKEN` aus dem Header `Authorization: Bearer ...`
oder einem gleichnamigen Cookie. Fehlt oder stimmt er nicht: 404 bei allen
Ressourcen-Endpunkten.

`images.py` erzeugt je hochgeladenem Bild WebP in 480, 1080 und 1920 Pixeln
Breite unter `data/books/{book_id}/{index}_{width}.webp`, Seitenverhältnis
bleibt erhalten, Qualität 82. Bilder schmaler als eine Zielbreite werden nicht
hochskaliert; die Datei entsteht trotzdem, in Originalbreite. EXIF-Orientierung
wird angewendet und die Metadaten danach verworfen.

Umsortieren ändert nur die Indizes in der Datenbank und benennt Dateien
entsprechend um; es wird kein Bild neu berechnet.

`DELETE /api/books/{book_id}` löscht Datenbankeinträge und das gesamte
Verzeichnis des Buchs.

## Akzeptanzkriterien

- [ ] Upload von drei Fotos erzeugt neun WebP-Dateien mit korrekten Breiten
- [ ] Ein hochkant fotografiertes Bild mit EXIF-Drehung liegt danach richtig herum
- [ ] Umsortieren ändert die Indizes, ohne eine Datei neu zu berechnen
- [ ] Ein Upload auf ein fremdes Buch antwortet mit 404, nicht mit 403
- [ ] Ein Bild über 15 MB wird mit 413 abgewiesen
- [ ] Nach DELETE ist das Buchverzeichnis auf der Platte leer
- [ ] `/media` liefert ein Bild nur mit gültigem Owner-Token, sonst 404

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
