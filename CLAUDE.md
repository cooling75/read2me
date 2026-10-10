# read2me — Projektregeln

## Was das ist

read2me ist eine Web-App zum gemeinsamen Vorlesen über Distanz. Ein Elternteil öffnet ein
selbst fotografiertes Bilderbuch, schickt einen Link, und auf dem anderen Gerät
erscheint dieselbe Seite. Der Ton läuft über ein normales Telefonat, nicht über
die App.

Es ist ein Familienwerkzeug, kein Produkt. Kein Katalog, kein Abo, keine
Verlagsanbindung, keine öffentliche Bibliothek. Bücher kommen als eigene Fotos,
als PDF (AP-15) oder über den Link auf das Digitalisat einer Bibliothek
(AP-14). read2me hat keine eigene Suche in Bibliotheken, und das Repo enthält
keine Bücher.

Die erste Instanz läuft unter `https://vorlesen.example.org`. Diese Adresse
gehört in die Betriebskonfiguration (`.env`), niemals fest in den Code.

## Stack

- Backend: Python 3.12, FastAPI, SQLModel, Alembic, SQLite, Pillow
- Texterkennung: Tesseract 5 mit Sprachpaket `deu`, als Programm im Image,
  kein Python-Paket (AP-13)
- Frontend: TypeScript, Vite, kein UI-Framework
- PDF: PDF.js (`pdfjs-dist`), nur für den Import aus einem PDF (AP-15)
- Betrieb: Docker hinter einem vorhandenen Reverse Proxy (Traefik);
  optional All-in-One mit Caddy (AP-10)

## Unverhandelbare Regeln

1. `docs/SPEC.md` ist verbindlich. Datenmodell, Nachrichten und Endpunkte werden
   nicht erweitert, umbenannt oder "verbessert". Wenn die Spezifikation etwas
   nicht abdeckt: abbrechen und fragen.
2. Jede Abfrage, die Bücher, Seiten oder Bilder liefert, filtert nach
   `owner_id`. Ohne Ausnahme.
3. Fremder oder unberechtigter Zugriff antwortet mit 404, nie mit 403. Eine
   403-Antwort verrät, dass die Ressource existiert.
4. Keine Klartext-Token in Logs. Keine Dateinamen von Nutzerbildern in Logs.
5. Keine neue Abhängigkeit ohne Rückfrage. Die Liste oben ist vollständig.
6. Ein Arbeitspaket, ein Branch, ein Commit.
7. Bei Unklarheit: abbrechen und fragen. Nichts annehmen, nichts erfinden.

## Updates ohne Bruch

Ein Update innerhalb einer Hauptversion heißt für den Betreiber nur: Image-Tag
ändern, `docker compose pull`, `docker compose up -d`. Deshalb gilt für jedes
Paket:

1. Migrationen nur ergänzend. Neue Spalten haben einen Standardwert oder
   dürfen leer sein. Tabellen und Spalten mit Daten werden nie umbenannt oder
   gelöscht. Jede Migration läuft auf der Datenbank jedes früheren Releases
   und fasst keine Bilddateien an.
2. Keine Variable in `.env` wird umbenannt oder entfernt. Neue Variablen haben
   einen Standardwert.
3. Das Dateilayout aus `docs/SPEC.md` und das Format der Sicherungen bleiben.
   `scripts/restore.sh` nimmt Archive aller früheren Versionen.
4. Ein Update gelingt mit der `docker-compose.yml` des vorigen Releases.
5. Offene Sitzungen, ihre Links und die Anmeldung des Owners überstehen ein
   Update.
6. Ein Bruch ist nur in einer neuen Hauptversion erlaubt, nach Rückfrage, und
   mit Anleitung in `CHANGELOG.md`.

## Arbeitsweise

Jedes Arbeitspaket liegt als eigene Datei in `docs/ap/`. Ein Paket enthält
Ziel, Dateien, Spezifikation und Akzeptanzkriterien. Es wird genau das gebaut,
was dort steht.

Die Akzeptanzkriterien sind als Tests gemeint. Ein Paket gilt als fertig, wenn
die Kriterien als automatisierte Tests laufen, nicht wenn der Code plausibel
aussieht.

Dateien, die ein Paket nicht nennt, bleiben unverändert. Kein Aufräumen in
fremden Dateien, keine Umbenennungen nebenbei, keine Formatierungsläufe über
das ganze Repo.

## Vor dem Commit

Diese Liste vor dem Commit eines Pakets durchgehen. Fällt ein Punkt durch:
nicht committen, sondern beheben oder fragen.

1. Laufen alle Akzeptanzkriterien als automatisierte Tests, und sind Tests,
   Linter und Typprüfung grün? Gemeint sind alle Befehle unten, auch die
   Betriebstests, nicht nur die des eigenen Bereichs.
2. Wurden nur die im Paket genannten Dateien angefasst? `git diff --stat` zeigt
   das in einer Zeile.
3. Wurde eine Abhängigkeit hinzugefügt? `git diff` auf `pyproject.toml` und
   `package.json`. Wenn ja: nur nach Rückfrage (Regel 5).
4. Steht irgendwo ein Token, ein Dateiname eines Nutzerbilds oder eine
   IP-Adresse in einem Log-Aufruf?
5. Filtert jede neue Abfrage nach `owner_id`?
6. Steht der Branch noch auf dem des Pakets? `git branch --show-current`.
7. Bricht die Änderung etwas für bestehende Instanzen (siehe „Updates ohne
   Bruch“)? Wenn ja: nicht committen, sondern fragen.

## Befehle

```
# Backend
cd backend && uv run uvicorn app.main:app --reload
cd backend && uv run pytest
cd backend && uv run ruff check . && uv run mypy app

# Frontend
cd frontend && npm run dev
cd frontend && npm test && npm run lint

# Betriebstests (AP-7): Dockerfile, Compose, Sicherung; mit Docker auch Image und Container
python3 -m unittest discover -s scripts/tests
READ2ME_DOCKER_TESTS=1 python3 -m unittest discover -s scripts/tests

# Ganzes System
docker compose up --build
```

## Verzeichnisse

```
backend/app/        FastAPI-Anwendung
backend/tests/      pytest
frontend/src/       TypeScript
docs/SPEC.md        verbindliche Spezifikation
docs/ap/            Arbeitspakete
data/               Laufzeitdaten, nicht im Git
```
