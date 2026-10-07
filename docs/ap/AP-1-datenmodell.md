# AP-1 — Datenmodell und Migrationen

**Modell:** mittel · **Hängt ab von:** AP-0

## Ziel

Die sechs Tabellen aus der Spezifikation als SQLModel-Klassen, eine Alembic-Migration und eine Repository-Schicht mit allen Datenbankzugriffen, die die Folgepakete brauchen. Keine HTTP-Endpunkte.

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

SQLite unter `{DATA_DIR}/read2me.db` mit aktivierten Fremdschlüsseln
(`PRAGMA foreign_keys=ON`).

`db.py` bietet eine Funktion, die die Alembic-Migrationen bis zum neuesten
Stand ausführt. Sie findet `alembic.ini` unabhängig vom aktuellen Verzeichnis
und ist bei bereits aktueller Datenbank ohne Wirkung. Aufgerufen wird sie beim
Start der Anwendung (AP-2).

`repository.py` enthält alle Datenbankzugriffe der Folgepakete; kein anderes
Modul schreibt oder liest Tabellen direkt. Jede Funktion für `book` und `page`
nimmt `owner_id` als Pflichtparameter und filtert danach. Es gibt keine
Funktion, die ein Buch oder eine Seite ohne `owner_id` liefert, ändert oder
löscht.

Benötigt werden:

- `owner`: den einen owner holen oder, falls es keinen gibt, mit `name` =
  `owner` anlegen (AP-2).
- `book`: anlegen, alle eines owners auflisten, eines lesen, eines samt seiner
  Seiten löschen (AP-2).
- `page`: Seiten an ein Buch anhängen, mit den nächsten freien Indizes und
  nachgeführtem `page_count`; die Seiten eines Buchs nach Index geordnet lesen;
  eine Seite lesen; `text` und `question` ändern; umsortieren nach einer Liste
  aller `page_id` des Buchs (AP-2). Das Umsortieren hält die Indizes lückenlos,
  verletzt die Eindeutigkeit von (`book_id`, `index`) auch zwischendurch nicht
  und liefert alte und neue Indizes, damit AP-2 die Dateien umbenennen kann.
- `session`: anlegen für ein Buch des owners; lesen; die offenen Sitzungen
  eines Buchs auflisten; schließen (`status`, `closed_at`); `current_page`
  setzen (AP-4, AP-5).
- `invite`: anlegen; über `token_hash` lesen; `redeemed_at` beim ersten Aufruf
  setzen (AP-5).
- `event`: mehrere auf einmal anlegen; die einer Sitzung lesen (AP-9).

## Akzeptanzkriterien

- [ ] Die Migrationsfunktion legt auf einer leeren Datei alle sechs Tabellen an; ein zweiter Aufruf ändert nichts
- [ ] Ein Test beweist: über keine Repository-Funktion für `book` und `page` kann owner B ein Buch oder eine Seite von owner A finden, ändern oder löschen
- [ ] Ein Test beweist: (book_id, index) ist eindeutig
- [ ] Umsortieren vertauscht die ersten beiden Seiten eines Buchs, und die Indizes bleiben lückenlos
- [ ] `uv run mypy app` meldet keine Fehler

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
