# AP-31 — Seiten-Upload erst nach der Anmeldung

**Modell:** mittel · **Hängt ab von:** AP-2, AP-8, AP-27

## Ziel

`POST /api/books/{book_id}/pages` liest heute den Body, bis zu 50 MiB, bevor
es die Anmeldung prüft. So legt jeder ohne Anmeldung Uploads in temporäre
Dateien des Servers. Ein Probelauf unter uvicorn am 15. November 2026 hat das
gezeigt: 60 MiB ohne Anmeldung ergaben 400 „Invalid multipart data.“ statt
404. Der Server hatte den Body also gelesen und zerlegt, bevor er nach der
Anmeldung fragte. `POST /api/import` antwortete im selben Lauf mit 404, ohne
den Body zu lesen (Nacharbeit zu AP-27, `24c5b4c`). Künftig verhält sich der
Seiten-Upload genauso.

Für die Oberfläche ändert sich nichts: Pfad, Feld, Statuscodes und Antworten
bleiben gleich.

## Dateien, die entstehen oder sich ändern

- `backend/app/api/books.py`
- `backend/tests/test_books.py`
- `backend/tests/test_limits.py`

## Dateien, die unverändert bleiben

- `docs/SPEC.md`: ist schon angepasst („Der Body einer Anfrage …“)
- `backend/app/limits.py`: Die Grenze von 50 MiB bleibt und gilt weiter mit
  Anmeldung
- `backend/tests/test_archive.py`: Der Zähler `_receive_count` dort ist das
  Vorbild, wird aber nicht verschoben
- `frontend/`, `scripts/`, `README.md`, alle übrigen Dateien

## Spezifikation

- Der Endpunkt nimmt keinen Parameter mehr aus dem Body, wie
  `import_books`. Nur so löst FastAPI `OwnerId` auf, bevor es den Body liest.
  Erst danach liest der Endpunkt das Formular selbst mit
  `async with request.form() as form:`.
- Die Arbeit selbst (Schreibsperre, Bilder umrechnen, Datenbank) läuft wie
  `_import_books` über `run_in_threadpool` in einer eigenen Funktion. Sie
  öffnet ihre Sitzung mit `request.app.state.engine`. Die Schreibsperre
  `_write_lock` wird nie gehalten, während der Body noch ankommt.
- Die Reihenfolge der Prüfungen bleibt, wie sie heute für den Client
  aussieht:
  1. Anmeldung: Ohne Owner-Anmeldung oder mit einem Sitzungstoken kommt 404,
     und vom Body wird nichts gelesen.
  2. Formular: Fehlt `files` oder ist es leer, kommt 422 mit
     `loc` `["body", "files"]` und `msg` `"Field required"`, auch für ein
     Buch, das es nicht gibt. Ist ein Eintrag unter `files` keine Datei,
     kommt 422 mit `loc` `["body", "files", position]`. Was
     `request.form()` nicht lesen kann, beantwortet es selbst mit 400, wie
     heute.
  3. Buch: Gehört das Buch nicht dem Owner oder gibt es es nicht, kommt 404.
  4. Grenzen und Bilder wie bisher: 413 für ein Bild über 15 MiB, über 60
     Seiten oder über 200 MiB im Buch, 422 für ein unlesbares Bild. Ein
     abgewiesener Upload hinterlässt nichts.
- Ein Kommentar am Endpunkt sagt, warum er keinen Parameter aus dem Body
  nimmt, wie bei `import_books`.

**Tests.** Der `TestClient` liest den ganzen Body, bevor die Anwendung ihn
sieht. Ob sie ihn ohne Anmeldung liest, zeigt nur ein direkter ASGI-Aufruf.
`test_books.py` bekommt dafür einen eigenen Zähler nach dem Muster von
`_receive_count` in `test_archive.py`, mit dem Pfad als Parameter.

In `test_limits.py` gehen zwei Tests heute von einem Upload ohne Anmeldung
aus und erwarten 413:
`test_upload_over_50_mib_without_login_answers_413` und
`test_oversized_upload_without_login_answers_413_under_uvicorn`. Sie
schicken künftig die Anmeldung mit und erwarten weiter 413. Ihre Namen
verlieren das „without_login“. Dazu kommt je ein Test ohne Anmeldung, der
404 erwartet.

## Akzeptanzkriterien

- [ ] Ohne Anmeldung und mit einem Sitzungstoken antwortet der Upload mit 404, und die Anwendung ruft `receive` kein einziges Mal auf (direkter ASGI-Aufruf)
- [ ] Gegenprobe: Mit Anmeldung liest die Anwendung den Body
- [ ] Unter uvicorn: 60 MiB ohne Anmeldung ergeben 404 beim Client, mit Anmeldung 413
- [ ] Mit Anmeldung über 50 MiB kommt weiter 413 (`TestClient`)
- [ ] Ohne `files` kommt 422 mit `loc` `["body", "files"]`; ein Feld `files` mit Text statt Datei ergibt 422
- [ ] Alle übrigen Tests in `test_books.py`, `test_limits.py`, `test_archive.py`, `test_shelf.py` und `test_invites.py` laufen unverändert, darunter `test_upload_to_foreign_book_answers_404` und `test_without_valid_owner_token_every_endpoint_answers_404`
- [ ] Die Betriebstests mit Docker sind grün; der Durchlauf `test_e2e.py` lädt Seiten über den Container hoch
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
