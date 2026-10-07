# AP-0 — Repo-Gerüst

**Modell:** günstig · **Hängt ab von:** —

## Ziel

Ein leeres, aber vollständig lauffähiges Projekt: Backend und Frontend starten, Tests und Linter laufen, das Docker-Image baut und antwortet auf /health.

## Dateien, die entstehen oder sich ändern

- `backend/pyproject.toml`
- `backend/app/__init__.py`
- `backend/app/main.py`
- `backend/app/config.py`
- `backend/tests/test_health.py`
- `frontend/package.json`
- `frontend/tsconfig.json`
- `frontend/vite.config.ts`
- `frontend/src/main.ts`
- `frontend/src/main.test.ts`
- `frontend/index.html`
- `Dockerfile`
- `.dockerignore`

## Dateien, die unverändert bleiben

- `CLAUDE.md`
- `docs/`

## Spezifikation

FastAPI-Anwendung mit einem einzigen Endpunkt `GET /health`, der
`{"status": "ok"}` liefert. Konfiguration über Umgebungsvariablen in
`config.py`: `OWNER_TOKEN`, `DATA_DIR` (Standard `./data`), `BASE_URL`.

Projektname in `pyproject.toml` und `package.json`: `read2me`.

Backend mit `uv` verwaltet, Ruff und mypy konfiguriert, pytest mit einem Test
auf `/health`. Frontend mit Vite und TypeScript, Vitest mit einem trivialen
Test, ESLint konfiguriert.

Ein mehrstufiges Dockerfile: Frontend bauen, dann in das Python-Image kopieren
und von FastAPI als statische Dateien ausliefern. Ein einziger Container.

## Akzeptanzkriterien

- [ ] `docker build .` läuft durch, der Container antwortet auf `GET /health` mit `{"status": "ok"}`
- [ ] `uv run ruff check .`, `uv run mypy app`, `uv run pytest` laufen fehlerfrei
- [ ] `npm run lint`, `npm test`, `npm run build` laufen fehlerfrei

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
