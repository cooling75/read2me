# AP-2 — Buch-Import im Backend

**Modell:** stark · **Hängt ab von:** AP-1

## Ziel

Bücher anlegen, Seitenbilder hochladen, in drei Auflösungen ablegen, umsortieren und löschen.

## Dateien, die entstehen oder sich ändern

- `backend/app/api/books.py`
- `backend/app/api/login.py`
- `backend/app/images.py`
- `backend/app/auth.py`
- `backend/app/main.py`
- `backend/tests/test_books.py`
- `backend/tests/test_images.py`
- `backend/tests/test_login.py`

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
oder dem Cookie `read2me_owner`, verglichen mit `secrets.compare_digest`.
Fehlt oder stimmt er nicht: 404 bei allen Ressourcen-Endpunkten.

Beim Start führt `main.py` zuerst die Migrationen aus (Funktion aus `db.py`,
AP-1) und legt dann den einen owner an (`name` = `owner`), falls es noch keinen
gibt. `auth.py` ordnet jede Anfrage mit gültigem `OWNER_TOKEN` diesem owner zu;
seine `id` ist die `owner_id` aller Abfragen.

Alle Datenbankzugriffe laufen über die Funktionen aus `repository.py` (AP-1).

Obergrenzen nach `docs/SPEC.md`: 15 MB je Bild, 60 Seiten je Buch und 200 MB
gespeicherte Dateien im Verzeichnis des Buchs. Würde ein Upload eine davon
überschreiten, wird er vollständig mit 413 abgewiesen.

`api/login.py` baut `POST /api/login` und `POST /api/logout` nach
`docs/SPEC.md`, einschließlich der Eigenschaften des Cookies. Weil das Cookie
`Secure` ist, verwenden die Tests `https://testserver` als Basis-URL.

`images.py` erzeugt je hochgeladenem Bild WebP in 480, 1080 und 1920 Pixeln
Breite unter `{DATA_DIR}/books/{book_id}/{index}_{width}.webp`, Seitenverhältnis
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
- [ ] Ein Upload, der das Buch über 60 Seiten oder über 200 MB gespeicherte Dateien brächte, wird mit 413 abgewiesen und legt nichts an
- [ ] Nach dem ersten Start gibt es genau einen owner; ein weiterer Start legt keinen zweiten an
- [ ] Nach DELETE ist das Buchverzeichnis auf der Platte leer
- [ ] `/media` liefert ein Bild nur mit gültigem Owner-Token, sonst 404
- [ ] `POST /api/login` mit richtigem Token setzt `read2me_owner` mit `HttpOnly`, `Secure` und `SameSite=Strict`; danach liefert `GET /api/books` ohne Header 200
- [ ] `POST /api/login` mit falschem Token antwortet mit 404 und setzt kein Cookie

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
