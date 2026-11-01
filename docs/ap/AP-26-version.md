# AP-26 — Version anzeigen und auf neue hinweisen

**Modell:** mittel · **Hängt ab von:** AP-8, AP-11, AP-12, AP-16, AP-20

## Ziel

Heute weiß eine laufende Instanz nicht, welche Version sie ist, und der Owner
erfährt von einem neuen Release nur, wenn er auf GitHub nachsieht. Künftig
trägt jedes Image seine Version, die Startseite des Owners zeigt sie, und sie
weist auf ein neueres Release hin. Die Prüfung macht der Browser des Owners,
nie der Server.

## Dateien, die entstehen oder sich ändern

- `Dockerfile`: das Build-Argument in beiden Stufen
- `.github/workflows/release.yml`: nur der Schritt „Bauen und veröffentlichen“
- `backend/app/config.py`, `backend/app/main.py`: Version lesen und beim Start
  loggen
- `backend/tests/test_health.py`
- `frontend/src/lib/version.ts` (neu), `frontend/src/lib/version.test.ts` (neu)
- `frontend/src/pages/home.ts`, `frontend/src/pages/home.test.ts`
- `frontend/src/vite-env.d.ts` (neu), nur falls TypeScript den Typ von
  `import.meta.env.VITE_READ2ME_VERSION` sonst nicht kennt
- `scripts/tests/test_deploy.py`, `scripts/tests/test_update.py`
- `README.md`: Abschnitt „Aktualisieren“

## Dateien, die unverändert bleiben

- `docker-compose.yml`, `.env.example`: `READ2ME_VERSION` steckt im Image, nicht
  in `.env`
- `.github/workflows/ci.yml`: Der Bau dort heißt `dev`
- `frontend/src/styles/`: Version und Hinweis nutzen die vorhandene Klasse
  `hint`
- `frontend/package.json`, `frontend/package-lock.json`, `backend/pyproject.toml`
- `docs/SPEC.md`: Die Regeln stehen schon dort

## Spezifikation

Verbindlich sind in `docs/SPEC.md` die „Grundannahmen“ (Ausnahme für die
Prüfung) und der Abschnitt „Version“.

**Dockerfile.**

- In der ersten Stufe direkt vor `RUN npm run build`:
  `ARG READ2ME_VERSION=dev` und `ENV VITE_READ2ME_VERSION=$READ2ME_VERSION`.
  So bleibt `npm ci` im Cache, wenn sich nur die Version ändert.
- In der zweiten Stufe nach `COPY --from=frontend …`: `ARG READ2ME_VERSION=dev`
  und `ENV READ2ME_VERSION=$READ2ME_VERSION`. `uv sync` und `apt-get` bleiben
  davor und damit im Cache.

**Release.** `docker/build-push-action` bekommt
`build-args: READ2ME_VERSION=${{ steps.meta.outputs.version }}`. Bei einem Tag
`v1.3.0` ist das `1.3.0`.

**Server.** `Settings` bekommt `version`, gelesen aus `READ2ME_VERSION`, leer
oder fehlend heißt `dev`. Es ist keine Pflichtvariable. `lifespan` loggt nach
`configure_logging()` einmal `{"event": "startup", "version": …}` auf Stufe
`info`. Kein Endpunkt nennt die Version.

**`lib/version.ts`.** Reine Funktionen für das Prüfen ohne DOM, damit die Tests
sie direkt aufrufen:

- die eigene Version aus `import.meta.env.VITE_READ2ME_VERSION`, sonst `dev`;
- `X.Y.Z` erkennen und zwei Versionen Zahl für Zahl vergleichen;
- die Prüfung selbst: Sie bekommt `fetch`, `localStorage` und die aktuelle
  Zeit von außen, hält sich an die 24 Stunden und liefert die neuere Version
  oder `null`. Sie wirft nie.

Gespeichert wird unter einem Schlüssel, etwa `read2me.update`, als JSON mit
Zeitpunkt der Abfrage und gefundener Version (oder `null`). Ein kaputter
Eintrag gilt als nicht vorhanden. Jeder Zugriff auf `localStorage` steht in
`try`/`catch`.

**Startseite.**

- Nach der Anmeldung steht unter der Buchliste in einem `p` mit Klasse `hint`
  „read2me {version}“. Die Anmeldeseite zeigt nichts davon.
- Ist die Prüfung durch, steht bei einer neueren Version darunter „Version
  {X.Y.Z} ist erschienen.“ mit dem Link „Was ist neu?“ und, bei neuer
  Hauptversion, dem Zusatz aus der SPEC. Texte nur über `textContent`.
- Die Prüfung blockiert nichts: Buchliste und Sitzungen erscheinen sofort, der
  Hinweis kommt dazu, wenn die Antwort da ist.

**README.** Unter „Aktualisieren“: Die Startseite zeigt die laufende Version und
weist auf eine neuere hin. Dafür fragt der Browser höchstens einmal am Tag bei
GitHub nach, ohne Cookies und ohne die Adresse der eigenen Instanz.

## Akzeptanzkriterien

- [ ] `Dockerfile`: `ARG READ2ME_VERSION=dev` in beiden Stufen an den genannten Stellen; ein statischer Test prüft das
- [ ] `release.yml` gibt `READ2ME_VERSION=${{ steps.meta.outputs.version }}` als Build-Argument; ein statischer Test prüft das
- [ ] Im Container aus `docker compose build` steht im Log genau ein `startup` mit `"version": "dev"`
- [ ] Ohne `READ2ME_VERSION` loggt der Server `dev`, mit `1.2.0` loggt er `1.2.0`; kein Endpunkt und kein anderer Logeintrag nennt die Version
- [ ] Die Startseite zeigt nach der Anmeldung „read2me {version}“, die Anmeldeseite nicht
- [ ] Bei `dev` geht keine Anfrage an GitHub
- [ ] Die Anfrage nutzt genau die Adresse, `credentials`, `referrerPolicy` und den Header aus der SPEC
- [ ] Innerhalb von 24 Stunden geht keine zweite Anfrage hinaus, auch nicht nach einem Fehler; danach wieder
- [ ] Ohne nutzbares `localStorage` geht keine Anfrage hinaus
- [ ] `v1.3.0` bei eigener `1.2.0` zeigt den Hinweis mit Link auf `…/releases/tag/v1.3.0` in einem neuen Tab mit `rel="noopener noreferrer"`; `v2.0.0` zeigt zusätzlich den Zusatz zur Hauptversion
- [ ] Gleiche oder ältere Version, `tag_name` in anderer Form, 404, Netzfehler und kaputtes JSON zeigen keinen Hinweis
- [ ] Ein `tag_name` mit HTML erscheint nie als Element
- [ ] Die Startseite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar
- [ ] Alle Befehle aus `CLAUDE.md` sind grün, auch die Betriebstests mit `READ2ME_DOCKER_TESTS=1`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
