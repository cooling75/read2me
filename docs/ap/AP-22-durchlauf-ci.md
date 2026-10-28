# AP-22 — Durchlauf gegen den Container in der CI

**Modell:** mittel · **Hängt ab von:** AP-12, AP-17

## Ziel

Die Vorlage `docs/vorlagen/e2e.py` spielt den ganzen Ablauf gegen ein gebautes
Image durch: anmelden, Buch anlegen, Fotos hochladen, Sitzung starten, beide
Links, Sync und Regal über WebSocket, Sitzung schließen, Grenzen. Sie lief
zweimal von Hand, zuletzt mit 50 von 50 Prüfungen. Künftig läuft sie bei jedem
Push als Test in der CI. Die Container-Logs prüft sie dabei selbst, und
hinterher räumt sie auf.

## Dateien, die entstehen oder sich ändern

- `scripts/tests/test_e2e.py` (neu)
- `.github/workflows/ci.yml`: nur der Job `docker`
- `docs/vorlagen/e2e.py`: entfällt, mit dem dann leeren Verzeichnis

## Dateien, die unverändert bleiben

- `backend/pyproject.toml`, `backend/uv.lock`: `httpx2`, `websockets` und
  Pillow liegen schon in der Umgebung des Backends
- `scripts/tests/test_deploy.py`, `scripts/tests/test_update.py`
- `Dockerfile`, `docker-compose.yml`, `.env.example`
- `backend/app/`, `frontend/`

## Spezifikation

**Test (`scripts/tests/test_e2e.py`).**

- Läuft nur mit gesetztem `READ2ME_E2E_IMAGE`, dem Namen eines fertig gebauten
  Images, sonst wird er übersprungen. Der Test baut kein Image.
- `httpx2`, `websockets` und `PIL` werden geschützt importiert. Die übrigen
  Betriebstests laufen mit `python3` ohne diese Pakete, und
  `python3 -m unittest discover -s scripts/tests` darf am Import nicht
  scheitern. Ist `READ2ME_E2E_IMAGE` gesetzt und fehlt eines der Pakete,
  schlägt der Test fehl, statt übersprungen zu werden.
- `setUpClass`:
  - wählt einen freien Port auf `127.0.0.1` (Socket an Port 0 binden, Port
    merken, schließen) und einen zufälligen Owner-Token
    (`secrets.token_urlsafe(32)`);
  - startet das Image mit `docker run -d` unter einem Namen mit zufälliger
    Endung, mit `-p 127.0.0.1:{port}:8000`, einem eigenen Volume unter `/data`
    und `OWNER_TOKEN`, `BASE_URL=http://127.0.0.1:{port}` und
    `DATA_DIR=/data`;
  - wartet bis zu 60 Sekunden auf `/health`;
  - spielt dann den Ablauf durch und sammelt jede Prüfung als Paar
    (bestanden, Text).
- Aufräumen mit `addClassCleanup`, auch wenn etwas fehlschlägt: Container und
  Volume entfernen. Das Image bleibt.
- Der Ablauf übernimmt die Prüfungen der Vorlage unverändert: `http_part`,
  `sync_part` und `limits_part`, samt `X-Forwarded-For` mit `203.0.113.77`.
  Die Grenze von 100 ms für `turn` stammt aus AP-4 und bleibt. Die hochgeladenen
  Fotos bekommen einen unverwechselbaren Dateinamen statt `x.jpg`, etwa
  `geheim-e2e-seite.jpg`, damit die Log-Prüfung ihn finden kann.
- `test_alle_pruefungen_bestehen`: Je Prüfung ein `subTest` mit ihrem Text.
  Dazu die Anzahl: mindestens 50. Bricht der Ablauf vorzeitig ab, fehlen
  Prüfungen, und der Test schlägt fehl.
- `test_logs_ohne_geheimnisse`: Die Logs aus `docker logs`, stdout und stderr,
  enthalten nichts davon:
  - den Owner-Token und beide Sitzungstoken;
  - den Buchtitel, den Dateinamen der Fotos und den Vorlesetext;
  - irgendeine IPv4-Adresse, gesucht mit
    `\b(?:\d{1,3}\.){3}\d{1,3}\b`. Das schließt `203.0.113.77` ein.

  Je Wert ein `subTest`, die Meldung nennt nur, welcher Wert gefunden wurde,
  nicht den Wert selbst.
- Wie im Kopf von `test_update.py` steht im Kopf von `test_e2e.py`, wie man
  den Test lokal aufruft:

  ```
  docker build -t read2me:e2e .
  cd backend && uv sync && cd ..
  READ2ME_E2E_IMAGE=read2me:e2e backend/.venv/bin/python -m unittest \
      discover -s scripts/tests -p test_e2e.py -v
  ```

**CI (Job `docker`).** Nach dem Rauchtest, mit dem schon gebauten
`read2me:ci`:

1. `astral-sh/setup-uv` mit demselben Commit und derselben `version` wie im
   Job `backend`;
2. `uv sync --frozen` in `backend/`;
3. `READ2ME_E2E_IMAGE=read2me:ci backend/.venv/bin/python -m unittest discover
   -s scripts/tests -p test_e2e.py -v`.

Kein zweiter Bau des Images, kein neuer Job. Der Job `deploy` bleibt, wie er
ist; dort fehlt `READ2ME_E2E_IMAGE`, und der Test wird übersprungen.

## Akzeptanzkriterien

- [ ] Mit `READ2ME_E2E_IMAGE` läuft der ganze Ablauf gegen das Image, mit mindestens 50 Prüfungen, jede als eigener `subTest`
- [ ] Die Logs enthalten keinen Token, keinen Buchtitel, keinen Dateinamen, keinen Vorlesetext und keine IPv4-Adresse; der Test prüft jeden Wert einzeln
- [ ] Container und Volume sind nach dem Test entfernt, auch wenn eine Prüfung fehlschlägt
- [ ] Ohne `READ2ME_E2E_IMAGE` wird der Test übersprungen; `python3 -m unittest discover -s scripts/tests` läuft ohne `httpx2` weiter durch
- [ ] Mit `READ2ME_E2E_IMAGE` und fehlendem `httpx2` schlägt der Test fehl
- [ ] Der Job `docker` in der CI führt den Test gegen `read2me:ci` aus, ohne das Image ein zweites Mal zu bauen
- [ ] `docs/vorlagen/e2e.py` ist entfernt
- [ ] Alle Befehle aus `CLAUDE.md` sind grün, auch die Betriebstests mit `READ2ME_DOCKER_TESTS=1`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
