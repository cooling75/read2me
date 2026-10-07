# AP-1 — Datenmodell und Migrationen

**Modell:** günstig · **Hängt ab von:** AP-0

## Ziel

Die sechs Tabellen aus der Spezifikation als SQLModel-Klassen, eine Alembic-Migration und eine Repository-Schicht. Keine HTTP-Endpunkte.

## Dateien, die entstehen oder sich ändern

- `backend/app/models.py`
- `backend/app/db.py`
- `backend/app/repository.py`
- `backend/alembic.ini`
- `backend/alembic/env.py`
- `backend/alembic/versions/0001_initial.py`
- `backend/tests/test_repository.py`

## Dateien, die unverändert bleiben

- `backend/app/main.py`
- `frontend/`
- `Dockerfile`

## Spezifikation

Tabellen `owner`, `book`, `page`, `session`, `invite`, `event` exakt nach
`docs/SPEC.md` — gleiche Feldnamen, gleiche Typen, keine zusätzlichen Felder.

`repository.py` bietet Funktionen zum Anlegen und Lesen. Jede Lesefunktion für
`book` und `page` nimmt `owner_id` als Pflichtparameter und filtert danach. Es
gibt keine Funktion, die ein Buch ohne `owner_id` liefert.

SQLite mit aktivierten Fremdschlüsseln (`PRAGMA foreign_keys=ON`).

## Akzeptanzkriterien

- [ ] Die Migration läuft auf einer leeren Datei und legt alle sechs Tabellen an
- [ ] Ein Test beweist: ein Buch von owner A ist über jede Repository-Funktion mit owner B nicht auffindbar
- [ ] Ein Test beweist: (book_id, index) ist eindeutig
- [ ] `uv run mypy app` meldet keine Fehler

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
