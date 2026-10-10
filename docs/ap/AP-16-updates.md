# AP-16 — Gefahrlose Updates

**Modell:** stark · **Hängt ab von:** AP-1, AP-8, AP-12

## Ziel

Ein Update innerhalb einer Hauptversion soll gefahrlos sein: Image-Tag ändern,
`docker compose pull`, `docker compose up -d`, fertig. Vor jedem Release
beweist ein Test, dass das neue Image auf den Daten des vorigen läuft. Vor
jeder Migration sichert der Server die Datenbank, und es gibt einen
beschriebenen Rückweg.

## Dateien, die entstehen oder sich ändern

- `backend/app/db.py`: Kopie der Datenbank vor einer Migration
- `backend/tests/test_migrations.py` (neu)
- `scripts/tests/test_update.py` (neu): Update-Test vom vorigen auf das neue
  Image
- `.github/workflows/ci.yml`: Job `deploy` mit dem Update-Test
- `.github/workflows/release.yml`: Image-Tag der Hauptversion, Notizen aus
  `CHANGELOG.md`, Rechte für den Update-Test
- `CHANGELOG.md` (neu)
- `docs/betrieb.md`: Abschnitte zu Aktualisieren, Rückweg und Releases
- `README.md`: Abschnitt „Betrieb“, Absatz „Aktualisieren“

## Dateien, die unverändert bleiben

- `backend/alembic/versions/`: Dieses Paket bringt keine Migration mit
- `backend/pyproject.toml`, `backend/uv.lock`, `frontend/`
- `docker-compose.yml`, `.env.example`, `Dockerfile`
- `scripts/backup.sh`, `scripts/restore.sh`

## Spezifikation

Verbindlich sind `docs/SPEC.md`, Abschnitte „Dateilayout“ und „Updates“, und
die Regeln in `CLAUDE.md` unter „Updates ohne Bruch“.

**Kopie vor der Migration (`db.py`).**

- Vor `command.upgrade` den bisherigen Stand (`MigrationContext`) mit dem
  neuesten (`ScriptDirectory`) vergleichen. Kopiert wird nur, wenn die
  Datenbank schon einen Stand hat und er nicht der neueste ist. Eine neue,
  leere Instanz und eine Instanz ohne anstehende Migration bekommen keine
  Kopie.
- Kopie mit `sqlite3.Connection.backup` in die Datei aus der SPEC, nicht durch
  Kopieren der Datei. Danach bleiben die fünf neuesten Kopien, ältere werden
  gelöscht.
- Schlägt die Kopie fehl, bricht der Start ab, ohne zu migrieren. Geloggt wird
  das Ereignis `pre_migration_backup_failed` mit der Art des Fehlers. Eine
  gelungene Kopie wird als `pre_migration_backup` geloggt, ohne Pfad.
- Bisher gibt es nur die Migration `0001`. Die Tests legen deshalb in einem
  temporären Verzeichnis eine zusätzliche Test-Migration an. `run_migrations`
  darf dafür den Ort der Migrationen als optionalen Parameter bekommen; im
  Betrieb bleibt es beim Standard.

**Update-Test (`scripts/tests/test_update.py`).**

- Läuft nur mit `READ2ME_DOCKER_TESTS=1` und gesetztem
  `READ2ME_PREVIOUS_IMAGE`, sonst wird er übersprungen. Ist
  `READ2ME_PREVIOUS_IMAGE` gesetzt und das Image nicht zu holen, schlägt er
  fehl.
- Wie die übrigen Betriebstests nur mit der Standardbibliothek von Python.
  Testbilder entstehen als kleine PNG-Dateien mit `zlib` und `struct`.
- Ablauf:
  1. Das vorige Image mit einem eigenen Volume starten.
  2. Über die API ein Buch mit zwei Seiten anlegen, Vorlesetext und Frage
     setzen, eine Sitzung starten und beide Links merken.
  3. Den Stand der Datenbank (`alembic_version`) im Container auslesen und den
     Container anhalten.
  4. Das neue Image, gebaut wie in `DockerRuntimeTests`, auf demselben Volume
     starten.
- Danach muss gelten:
  - `/health` antwortet mit `ok`.
  - Buch, Seiten, Texte und Fragen sind unverändert.
  - Alle Bilder werden in allen drei Breiten ausgeliefert.
  - `GET /api/invite` gilt mit beiden Links aus Schritt 2 weiterhin.
- Hat sich der Stand der Datenbank geändert, liegt genau eine Kopie mit dem
  alten Stand in `pre-migration/`. Dann prüft der Test auch den Rückweg aus
  `docs/betrieb.md`: Kopie zurückspielen, das vorige Image starten, das Buch
  ist da. Hat sich der Stand nicht geändert, gibt es keine Kopie.

**CI und Release.**

- Der Job `deploy` meldet sich mit `GITHUB_TOKEN` bei `ghcr.io` an (Recht
  `packages: read`). Er setzt
  `READ2ME_PREVIOUS_IMAGE=ghcr.io/${{ github.repository }}:latest`. Das Paket
  ist derzeit privat; die Anmeldung muss deshalb auch dann klappen, wenn
  `ci.yml` aus `release.yml` aufgerufen wird. Der Aufruf dort bekommt dafür
  `packages: read`.
- Im Release-Lauf zeigt `:latest` noch auf das vorige Release, weil das neue
  Image erst danach gebaut wird. Gibt es noch kein `:latest`, etwa in einem
  Fork, wird der Update-Test übersprungen und das im Log vermerkt.
- `release.yml` veröffentlicht zusätzlich das Tag der Hauptversion
  (`type=semver,pattern={{major}}`).
- Die Release-Notizen bestehen aus der Zeile mit der Image-Adresse und dem
  Abschnitt `## {version}` aus `CHANGELOG.md`, ohne die Überschrift. Fehlt der
  Abschnitt oder die Zeile „Beim Update zu tun:“, bricht der Job ab, bevor das
  Release entsteht. Das prüft schon `checks`, also vor dem Bau des Images,
  aber nur im Release-Lauf (`github.ref` beginnt mit `refs/tags/v`), nicht bei
  jedem Push auf `main`.

**`CHANGELOG.md`.** Für Benutzer, auf Deutsch, neueste Version oben. Je
Version ein Abschnitt `## 1.0.0 – 10. Oktober 2026` mit den Änderungen in
wenigen Punkten und der Zeile „**Beim Update zu tun:** nichts.“, bei 1.0.0
„erstes Release“.

**Doku.**

- `docs/betrieb.md`:
  - Aktualisieren mit dem Tag `:1`.
  - Die automatische Kopie vor Migrationen.
  - Der Rückweg mit genauen Befehlen: anhalten, Kopie aus `pre-migration/`
    zurückspielen, voriges Image eintragen, starten. Dazu der Hinweis, dass
    Bücher fehlen, die nach dem Update angelegt wurden.
  - Unter „Releases“ als ersten Schritt: `CHANGELOG.md` ergänzen.
- `README.md`, Absatz „Aktualisieren“: `READ2ME_IMAGE=ghcr.io/cooling75/read2me:1`
  empfehlen und auf die automatische Kopie und den Rückweg in
  `docs/betrieb.md` verweisen.

## Akzeptanzkriterien

- [ ] Eine Datenbank auf einem älteren Stand wird vor der Migration kopiert; die Kopie hat den alten Stand und alle Daten
- [ ] Eine neue Instanz und eine Instanz ohne anstehende Migration bekommen keine Kopie
- [ ] Schlägt die Kopie fehl, wird nicht migriert und der Start bricht ab
- [ ] Es bleiben höchstens fünf Kopien, die neuesten
- [ ] Der Update-Test läuft in der CI gegen `:latest` und prüft Daten, Bilder, beide Links und `/health`; mit Migration auch den Rückweg
- [ ] Ohne `READ2ME_PREVIOUS_IMAGE` wird der Update-Test übersprungen, mit gesetzter Variable und fehlendem Image schlägt er fehl
- [ ] Ein Release ohne passenden Abschnitt in `CHANGELOG.md` bricht vor dem Bau des Images ab
- [ ] Ein Release veröffentlicht das Image auch unter der Hauptversion
- [ ] Alle Befehle aus `CLAUDE.md` sind grün, auch die Betriebstests mit `READ2ME_DOCKER_TESTS=1`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
