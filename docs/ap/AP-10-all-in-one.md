# AP-10 — All-in-One-Betrieb mit Caddy

**Modell:** günstig · **Hängt ab von:** AP-7

## Ziel

Ein zweiter Betriebsweg für Selbsthoster ohne eigenen Reverse Proxy: Caddy kommt mit, und auf einem frischen Server führt ein Befehl zu einer HTTPS-Adresse. Der Standardweg aus AP-7 bleibt unverändert.

## Dateien, die entstehen oder sich ändern

- `docker-compose.aio.yml`
- `Caddyfile`
- `docs/betrieb.md`

## Dateien, die unverändert bleiben

- `docker-compose.yml`
- `Dockerfile`
- `.env.example`
- `scripts/`
- `backend/`
- `frontend/`

## Spezifikation

`docker-compose.aio.yml` ist eigenständig, kein Override von
`docker-compose.yml`. Zwei Dienste: `read2me` (gleiches Image, also
`image: ${READ2ME_IMAGE:-read2me:local}` wie in `docker-compose.yml`, gleiche
Umgebungsvariablen, keine veröffentlichten Ports) und `caddy`. Nur Caddy
veröffentlicht Ports: 80, 443 und 443/udp.

`Caddyfile`: die Domain aus `{$DOMAIN}`, `reverse_proxy read2me:8000`. Caddy
holt das Zertifikat selbst, reicht WebSocket ohne Zusatzkonfiguration durch und
setzt `X-Forwarded-For`.

Caddys Daten- und Konfigurationsverzeichnis liegen als benannte Volumes vor,
damit Zertifikate einen Neustart überleben und Let's Encrypt nicht bei jedem
Start neu angefragt wird.

Die Traefik-Variablen aus `.env` werden ignoriert; es kommen keine neuen
Variablen hinzu.

`docs/betrieb.md` bekommt einen Abschnitt „Ohne eigenen Reverse Proxy“:
Voraussetzung DNS-Eintrag und freie Ports 80 und 443, Start mit
`docker compose -f docker-compose.aio.yml up -d`. Die Sicherungsskripte gelten
für beide Wege unverändert.

## Akzeptanzkriterien

- [ ] Auf einem frischen VPS ohne Proxy führt `docker compose -f docker-compose.aio.yml up -d` zu einer erreichbaren HTTPS-Adresse
- [ ] Eine WebSocket-Verbindung durch Caddy bleibt fünf Minuten ohne jede Nachricht bestehen
- [ ] Nach einem Neustart von Caddy wird kein neues Zertifikat ausgestellt
- [ ] `docker-compose.yml` und `.env.example` sind unverändert

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
