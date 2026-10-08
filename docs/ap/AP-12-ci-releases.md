# AP-12 — CI und Releases

**Modell:** günstig · **Hängt ab von:** AP-7

## Ziel

Jeder Push wird automatisch geprüft, und ein Versions-Tag liefert ein fertiges Container-Image samt GitHub-Release, das der Server nur noch ziehen muss.

## Dateien, die entstehen oder sich ändern

- `.github/workflows/ci.yml`
- `.github/workflows/release.yml`
- `.github/dependabot.yml`
- `Dockerfile`
- `docs/betrieb.md`

## Dateien, die unverändert bleiben

- `backend/`
- `frontend/`
- `docker-compose.yml`
- `docker-compose.aio.yml`
- `.env.example`

## Spezifikation

Erlaubte Actions, keine anderen: `actions/checkout`, `actions/setup-node`,
`astral-sh/setup-uv`, `docker/setup-qemu-action`, `docker/setup-buildx-action`,
`docker/login-action`, `docker/metadata-action`, `docker/build-push-action`.
Jede ist per vollständigem Commit-SHA festgelegt, die Version steht als
Kommentar dahinter. Das Release erzeugt die `gh`-CLI, die auf dem Runner schon vorhanden ist.
Runner: `ubuntu-24.04`.

Berechtigungen: auf Workflow-Ebene nur `contents: read`. Mehr bekommt nur der
Job, der es braucht: `packages: write` für das Image, `contents: write` für das
Release.

`ci.yml` läuft bei jedem Push auf `main`, bei jedem Pull Request gegen `main`
und als wiederverwendbarer Workflow (`workflow_call`). Vier Jobs:

- `backend`: in `backend/` `uv sync --frozen`, dann `uv run ruff check .`,
  `uv run mypy app`, `uv run pytest`.
- `frontend`: Node 24, in `frontend/` `npm ci`, dann `npm run lint`,
  `npm test`, `npm run build`.
- `docker`: baut das Image für `linux/amd64`, startet es mit Platzhalterwerten
  für `OWNER_TOKEN` und `BASE_URL` und wartet höchstens 30 Sekunden darauf,
  dass `GET /health` `{"status": "ok"}` liefert. Sonst schlägt der Job fehl.
  Veröffentlicht wird hier nichts.
- `deploy`: die Betriebstests aus AP-7, im Projektverzeichnis
  `python3 -m unittest discover -s scripts/tests` mit
  `READ2ME_DOCKER_TESTS=1`. Sie prüfen Compose-Datei, `.env.example`,
  Sicherung und Wiederherstellung und den laufenden Container.

`release.yml` läuft nur bei Tags nach dem Muster `v[0-9]+.[0-9]+.[0-9]+`. Die
Version kommt allein aus dem Tag; die Versionsfelder in `pyproject.toml` und
`package.json` bleiben unberührt. Drei Jobs, jeder wartet auf den vorigen:

1. `checks`: ruft `ci.yml` auf.
2. `image`: baut für `linux/amd64` und `linux/arm64` und schiebt nach
   `ghcr.io/${{ github.repository }}` mit den Tags `X.Y.Z`, `X.Y` und `latest`.
   Anmeldung mit `GITHUB_TOKEN`, kein weiteres Geheimnis. Build-Cache über
   den GitHub-Actions-Cache.
3. `release`: `gh release create` mit generierten Notizen. Vorangestellt ist
   die Image-Adresse `ghcr.io/<repository>:X.Y.Z`. Angehängt sind
   `docker-compose.yml` und `.env.example`.

Im `Dockerfile` ändert sich nur die Frontend-Stufe:
`FROM --platform=$BUILDPLATFORM node:24-slim AS frontend`. Das gebaute
JavaScript hängt nicht von der Architektur ab, also wird es nur einmal gebaut
und nicht unter Emulation.

`dependabot.yml` hält nur die Actions aktuell (`github-actions`, wöchentlich).

`docs/betrieb.md` bekommt einen Abschnitt „Releases“:

1. Release erzeugen: `git tag vX.Y.Z && git push origin vX.Y.Z`.
2. Einmalig nach dem ersten Release: das Paket `read2me` in den
   Paket-Einstellungen auf GitHub öffentlich schalten. Das lässt sich nicht
   rückgängig machen.
3. Server aktualisieren: `READ2ME_IMAGE` in `.env` auf die neue Version setzen,
   dann `docker compose pull && docker compose up -d`.

## Akzeptanzkriterien

- [ ] Ein Push auf `main` und jeder Pull Request lösen `ci` aus; ein Fehler in ruff, mypy, pytest, Lint, Test, Build, im Rauchtest oder in den Betriebstests macht den Lauf rot
- [ ] Der Rauchtest startet das gebaute Image und erhält von `/health` `{"status": "ok"}`
- [ ] Ein Tag `vX.Y.Z` erzeugt das Image mit den Tags `X.Y.Z`, `X.Y` und `latest`, jeweils für `linux/amd64` und `linux/arm64`
- [ ] Zum Tag entsteht ein GitHub-Release mit generierten Notizen, der Image-Adresse und den beiden Anhängen
- [ ] Schlagen die Prüfungen fehl, wird weder ein Image noch ein Release veröffentlicht
- [ ] Ohne passenden Tag wird nichts veröffentlicht
- [ ] Alle Actions sind per Commit-SHA festgelegt; nur `image` darf Pakete schreiben, nur `release` Inhalte

Zum Prüfen des Release-Wegs genügt ein Test-Tag wie `v0.0.1`. Release,
Tag und Image-Version werden danach wieder gelöscht.

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
