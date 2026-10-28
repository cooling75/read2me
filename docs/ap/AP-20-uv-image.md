# AP-20 — `uv` nicht im fertigen Image

**Modell:** günstig · **Hängt ab von:** AP-7, AP-12

## Ziel

Das `Dockerfile` kopiert `uv` in die letzte Stufe, gebraucht wird es aber nur
für `uv sync` beim Bauen. Im Betrieb startet der Container `uvicorn` direkt aus
`/app/.venv`. Künftig ist `uv` nur während `uv sync` eingebunden und fehlt im
fertigen Image. Das spart die Größe des Programms: In Version 0.13.5 sind das
rund 38 MB, gemessen am Programm aus dem PyPI-Paket; die Notiz in
`docs/entwicklung.md` nannte für eine frühere Version 54 MB.

## Dateien, die entstehen oder sich ändern

- `Dockerfile`: nur die zweite Stufe
- `scripts/tests/test_deploy.py`

## Dateien, die unverändert bleiben

- `.github/workflows/`: Die CI baut weiter mit Buildx
- `renovate.json`: Renovate erkennt die neue Form (siehe unten)
- `docker-compose.yml`, `.env.example`
- `backend/`, `frontend/`, `scripts/` außer `scripts/tests/test_deploy.py`

## Spezifikation

**Dockerfile.**

- Die Zeile `COPY --from=ghcr.io/astral-sh/uv:0.13.5 /uv /usr/local/bin/uv`
  entfällt.
- `uv sync` bindet `uv` nur für diesen Schritt ein, mit derselben Version:

  ```
  RUN --mount=from=ghcr.io/astral-sh/uv:0.13.5,source=/uv,target=/bin/uv \
      uv sync --frozen --no-dev
  ```

- Die Variablen in `ENV` bleiben, wie sie sind. Die `UV_*`-Variablen liest nur
  `uv`; `PATH` und `FORWARDED_ALLOW_IPS` braucht der Betrieb.
- Keine Zeile `# syntax=…`. `RUN --mount` kann der eingebaute Dockerfile-Parser
  von BuildKit; Buildx in der CI und `docker compose build` nutzen BuildKit von
  selbst.
- Die erste Stufe (Frontend) und alles nach `uv sync` bleiben unverändert.

**Renovate.** Renovate 44.171.2 liest die Version auch aus
`RUN --mount=from=…` (geprüft am 25. Oktober 2026 mit dem Dockerfile-Parser
von Renovate). Die Gruppe `uv` in `renovate.json` hält das `Dockerfile` und
`ci.yml` damit weiter auf derselben Version.

**Tests in `scripts/tests/test_deploy.py`.**

- Statisch: Das `Dockerfile` enthält kein `COPY --from=ghcr.io/astral-sh/uv`
  und keinen Pfad `/usr/local/bin/uv`. Die Zeile mit `uv sync` steht in einem
  `RUN` mit `--mount=from=ghcr.io/astral-sh/uv:`.
- Im Container (`DockerRuntimeTests`): `compose exec -T read2me sh -c
  'command -v uv'` endet mit einem Fehlercode. `/health` antwortet weiter mit
  `ok`; das prüft der vorhandene Test.

## Akzeptanzkriterien

- [ ] Das fertige Image enthält kein `uv`; der Test im Container prüft das
- [ ] `uv sync` bindet `uv` nur per `RUN --mount=from=ghcr.io/astral-sh/uv:0.13.5` ein; der statische Test prüft das
- [ ] Der Container startet und `/health` antwortet mit `ok`
- [ ] Der Update-Test aus AP-16 läuft in der CI gegen `:latest` grün
- [ ] Alle Befehle aus `CLAUDE.md` sind grün, auch die Betriebstests mit `READ2ME_DOCKER_TESTS=1`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
