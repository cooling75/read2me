# AP-10 — All-in-One-Betrieb mit Caddy

**Modell:** mittel · **Hängt ab von:** AP-7, AP-8

## Ziel

Ein zweiter Betriebsweg für alle, die keinen eigenen Reverse Proxy haben:
Caddy kommt mit, holt das Zertifikat selbst, und auf einem frischen Server
führen `.env` und ein Befehl zu einer HTTPS-Adresse. Der Standardweg hinter
Traefik aus AP-7 bleibt unverändert.

Alles, was README und `docs/betrieb.md` für den Betrieb sagen, gilt auch für
den neuen Weg: Aktualisieren, `scripts/backup.sh`, `scripts/restore.sh`,
`docker compose logs read2me`.

## Dateien, die entstehen oder sich ändern

- `docker-compose.aio.yml` (neu)
- `Caddyfile` (neu)
- `scripts/tests/test_aio.py` (neu)
- `docs/betrieb.md`
- `README.md`

## Dateien, die unverändert bleiben

- `docker-compose.yml`, `.env.example`, `Dockerfile`
- `scripts/backup.sh`, `scripts/restore.sh`, `scripts/tests/test_deploy.py`
- `.github/`: Der Job `deploy` findet `test_aio.py` von selbst
- `backend/`, `frontend/`, `docs/SPEC.md`

## Spezifikation

**Auswahl der Datei.** Wer den Weg mit Caddy nimmt, trägt in `.env` die Zeile
`COMPOSE_FILE=docker-compose.aio.yml` ein. Docker Compose liest diese Variable
aus der `.env` im Projektverzeichnis. Damit nehmen `docker compose pull`,
`up -d`, `logs` und beide Sicherungsskripte ohne `-f` die richtige Datei.
`COMPOSE_FILE` ist eine Variable von Docker Compose, keine von read2me, und
kommt nicht in `.env.example`. Bestätigt `docker compose config` das
Verhalten nicht, abbrechen und fragen.

**`docker-compose.aio.yml`.** Eigenständig, kein Override von
`docker-compose.yml`. Zwei Dienste:

- `read2me`, wie in `docker-compose.yml`: derselbe Dienstname (die Skripte
  rufen `read2me` auf), `image: ${READ2ME_IMAGE:-read2me:local}`,
  `build: .`, `restart: unless-stopped`, `env_file: .env`, das Volume
  `read2me-data` unter `${DATA_DIR}`. Keine veröffentlichten Ports, keine
  Traefik-Labels, kein externes Netzwerk. Weil beide Dateien dasselbe Volume
  nennen, behält ein Wechsel des Wegs im selben Verzeichnis die Bücher.
- `caddy`: das offizielle Image `caddy` mit genauem Tag der aktuellen
  Version 2 (`caddy:2.X.Y`). Die Sitzung ermittelt sie mit
  `docker run --rm caddy:2 caddy version` und schreibt keine Version aus dem
  Gedächtnis. Renovate hält das Tag danach aktuell. `restart: unless-stopped`,
  Ports `80:80`, `443:443` und `443:443/udp`, `depends_on: [read2me]`.
  Volumes: `./Caddyfile` nach `/etc/caddy/Caddyfile` nur lesend, `caddy-data`
  nach `/data`, `caddy-config` nach `/config`. Caddy bekommt nur `DOMAIN` als
  Umgebungsvariable, **kein** `env_file: .env`. Sonst stünde `OWNER_TOKEN` in
  der Umgebung eines Containers, der ihn nicht braucht.

**`Caddyfile`.** Eine Seite für `{$DOMAIN}` mit `reverse_proxy read2me:8000`,
sonst nichts. Caddy holt das Zertifikat selbst, leitet HTTP auf HTTPS um und
reicht WebSocket ohne Zusatz durch. Keine `log`-Direktive: Caddy schreibt dann
kein Zugriffsprotokoll, und Pfade mit Einladungstoken landen nicht im Log
(siehe „Protokoll“ in `docs/betrieb.md`). Kein `trusted_proxies`: Dann ersetzt
Caddy einen mitgeschickten `X-Forwarded-For`, statt ihn zu ergänzen. Das
verlangt `docs/betrieb.md` unter „Andere Reverse Proxys“, sonst umgeht ein
Client die Rate Limits. `FORWARDED_ALLOW_IPS=*` bleibt zulässig, weil
`read2me` keinen Port veröffentlicht.

Die Variablen `PROXY_NETWORK`, `TRAEFIK_ENTRYPOINT` und
`TRAEFIK_CERTRESOLVER` aus `.env` spielen auf diesem Weg keine Rolle. Es kommt
keine neue Variable von read2me hinzu.

**`docs/betrieb.md`.** Die Einleitung nennt beide Wege. Abschnitt 4 „Ohne
eigenen Proxy“ wird zur Anleitung:

- Voraussetzungen: Der DNS-Eintrag für `DOMAIN` zeigt auf den Server, die
  Ports 80 und 443 (TCP und UDP) sind frei und von außen erreichbar.
- Einrichten: `.env` wie in Abschnitt 2, dazu `COMPOSE_FILE=…`, dann
  `docker compose pull && docker compose up -d`.
- Aktualisieren, sichern und zurückspielen wie in Abschnitt 2.
- Zertifikate liegen im Volume `caddy-data`. Es nicht löschen: Let's Encrypt
  begrenzt, wie oft es für dieselbe Domain ausstellt.
- Logs: `docker compose logs caddy`. Ein Wechsel zwischen beiden Wegen im
  selben Verzeichnis behält die Bücher.

**`README.md`.** Unter „Voraussetzungen“ ersetzt ein Hinweis auf den Weg mit
Caddy den Satz „Ein Weg ganz ohne eigenen Proxy ist geplant, aber noch nicht
fertig.“. Unter „Einrichten“ steht ein Satz, dass ohne eigenen Proxy
`docs/betrieb.md`, Abschnitt 4, gilt und die Traefik-Variablen dann
wegfallen. Mehr nicht; die Einzelheiten stehen in `docs/betrieb.md`.

**Tests (`scripts/tests/test_aio.py`).** Nur Standardbibliothek wie
`test_deploy.py`, denn der Job `deploy` startet die Betriebstests mit dem
`python3` des Runners. Hilfen aus `test_deploy.py` dürfen importiert werden.

- Ohne Docker-Daemon, aber mit Docker-CLI (wie `ComposeConfigTests`):
  `docker compose -f docker-compose.aio.yml config` mit einer `.env` aus
  `.env.example`. Geprüft werden: nur `caddy` veröffentlicht Ports, genau
  die drei oben genannten; `read2me` hat denselben Dienstnamen, dasselbe
  Image und dasselbe Volume wie in `docker-compose.yml`; die Umgebung von
  `caddy` enthält `DOMAIN` und nicht `OWNER_TOKEN`; das Tag von Caddy ist
  eine genaue Version. Dazu: Das `Caddyfile` enthält weder `log` noch
  `trusted_proxies`.
- Mit `READ2ME_DOCKER_TESTS=1` gegen einen echten Stapel, gebaut wie in
  `DockerRuntimeTests` in einem temporären Verzeichnis mit eigenem
  Projektnamen. `.env` mit `DOMAIN=localhost` und
  `BASE_URL=https://localhost`; für `localhost` stellt Caddy das Zertifikat
  aus seiner eigenen Zertifizierungsstelle aus, ohne Internet. Die Wurzel
  liegt im Container unter `/data/caddy/pki/authorities/local/root.crt`; der
  Test vertraut ihr über einen eigenen `ssl`-Kontext. Sind die Ports 80 oder
  443 belegt, wird übersprungen, mit Hinweis. In der CI (`CI=true`) schlägt
  der Test dann fehl, statt zu überspringen.
- Der WebSocket-Test braucht einen kleinen Client über `ssl` und `socket`,
  nach dem Muster von `_handshake` in `backend/tests/test_limits.py`. Er muss
  auf die Pings des Servers mit Pong antworten.

## Akzeptanzkriterien

- [ ] `docker compose config` mit `COMPOSE_FILE=docker-compose.aio.yml` in `.env` löst `docker-compose.aio.yml` auf, ohne `-f`
- [ ] Nur `caddy` veröffentlicht Ports, genau 80, 443 und 443/udp; `read2me` hat Dienstname, Image und Volume wie in `docker-compose.yml`
- [ ] Die Umgebung von `caddy` enthält `DOMAIN`, aber nicht `OWNER_TOKEN`; das `Caddyfile` enthält weder `log` noch `trusted_proxies`
- [ ] Gegen den echten Stapel: `https://localhost/health` antwortet über Caddy mit `{"status": "ok"}`, `http://localhost/` leitet auf HTTPS um
- [ ] Anmeldung über HTTPS setzt das Cookie, eine Sitzung startet, und eine WebSocket-Verbindung mit `join` bekommt `state`
- [ ] Die WebSocket-Verbindung durch Caddy bleibt 90 Sekunden ohne eigene Nachricht offen (mehr als vier Pings des Servers, länger als die 60 Sekunden, die nginx in der Grundeinstellung wartet)
- [ ] Ein mitgeschickter `X-Forwarded-For` umgeht das Rate Limit nicht: Elf Anmeldeversuche mit falschem Token in einer Minute, jeder mit anderem `X-Forwarded-For`, und der elfte ergibt 429
- [ ] Nach `docker compose down` ohne `-v` und erneutem `up -d` liefert Caddy dasselbe Zertifikat (gleicher Fingerabdruck)
- [ ] `scripts/backup.sh` legt mit `COMPOSE_FILE` in `.env` eine Sicherung an, die Datenbank und Bücher enthält
- [ ] Die Logs von `caddy` enthalten nach dem Durchlauf weder den Einladungstoken noch `OWNER_TOKEN`
- [ ] `docker-compose.yml`, `.env.example` und die Skripte sind unverändert (`git diff --stat`)
- [ ] Alle Befehle aus `CLAUDE.md` sind grün, auch die Betriebstests mit Docker
- [ ] Von dir zu prüfen, auf einem frischen Server mit echter Domain: `.env` und `docker compose up -d` führen zu einer HTTPS-Adresse mit Zertifikat von Let's Encrypt; eine Sitzung mit Kind und Vorleser bleibt fünf Minuten ohne Umblättern verbunden

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
