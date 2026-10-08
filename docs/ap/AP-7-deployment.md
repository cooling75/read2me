# AP-7 — Deployment hinter vorhandenem Reverse Proxy

**Modell:** günstig · **Hängt ab von:** AP-2

## Ziel

Die Anwendung läuft als einzelner Container hinter einem bereits vorhandenen Reverse Proxy — für die erste Instanz hinter Traefik — und es gibt einen Weg zurück aus einer Sicherung. Ein eigener Proxy gehört nicht in dieses Paket; den bringt erst AP-10 für Selbsthoster ohne Proxy mit.

## Dateien, die entstehen oder sich ändern

- `docker-compose.yml`
- `.env.example`
- `Dockerfile`
- `scripts/backup.sh`
- `scripts/restore.sh`
- `scripts/tests/test_deploy.py`
- `docs/betrieb.md`

## Dateien, die unverändert bleiben

- `backend/`
- `frontend/`

## Spezifikation

`docker-compose.yml` mit genau einem Dienst `read2me`. Kein eigener Proxy,
keine veröffentlichten Ports — der Container ist nur über das Netzwerk des
Proxys erreichbar. Das Datenverzeichnis liegt als benanntes Volume vor. Nach
einem Neustart des Servers startet der Dienst von selbst wieder
(`restart: unless-stopped`).

Der Dienst hat `image: ${READ2ME_IMAGE:-read2me:local}` und `build: .`. Der
Server zieht das fertige Release-Image aus der Registry (AP-12) und
aktualisiert mit `docker compose pull && docker compose up -d`. Lokal baut
`docker compose up --build` das Image als `read2me:local`.

Das `Dockerfile` kopiert neben `backend/app` auch `backend/alembic.ini` und
`backend/alembic/` ins Image. Die Anwendung führt die Migrationen beim Start
selbst aus (AP-1, AP-2); ein leeres Datenvolume bekommt so beim ersten Start
seine Datenbank.

Der Dienst tritt einem externen Docker-Netzwerk bei, dessen Name aus `.env`
kommt (`PROXY_NETWORK`).

Traefik-Labels, alle Werte aus `.env`, keine fest eingetragenen Namen:

- `traefik.enable=true`
- Router-Regel ``Host(`${DOMAIN}`)``
- Entrypoint aus `TRAEFIK_ENTRYPOINT`
- Certresolver aus `TRAEFIK_CERTRESOLVER`
- Service-Port 8000
- `traefik.docker.network=${PROXY_NETWORK}`

Nur Label-Syntax verwenden, die in Traefik v2 und v3 gleich ist.

WebSocket braucht in Traefik keine Zusatzkonfiguration. Damit ruhende
Verbindungen nicht von Proxy-Zeitlimits getrennt werden, sendet der Server
alle 20 Sekunden einen WebSocket-Ping: Uvicorn mit `--ws-ping-interval 20`.

Uvicorn startet im `Dockerfile` mit `--proxy-headers` und
`--forwarded-allow-ips` aus `FORWARDED_ALLOW_IPS`, damit die Anwendung die
Client-Adresse sieht und nicht die des Proxys. Standardwert `*` — zulässig nur,
weil der Container keinen Port veröffentlicht; `docs/betrieb.md` sagt das
ausdrücklich.

Außerdem startet Uvicorn mit `--no-access-log`. Das Access-Log schreibt Pfad
und Query jeder Anfrage mit und damit Sitzungstoken, etwa aus
`/invite/{token}`. Anfragen werden nur über das eigene Logging aus AP-8
protokolliert.

`.env.example` enthält alle Variablen mit Erklärung und Beispielwert, kein
echter Token:

| Variable | Beispiel |
| --- | --- |
| `DOMAIN` | `vorlesen.example.org` |
| `BASE_URL` | `https://vorlesen.example.org` |
| `OWNER_TOKEN` | Platzhalter mit Hinweis zur Erzeugung |
| `INVITE_TTL_HOURS` | `4` |
| `DATA_DIR` | `/data` |
| `PROXY_NETWORK` | `proxy` |
| `TRAEFIK_ENTRYPOINT` | `websecure` |
| `TRAEFIK_CERTRESOLVER` | `letsencrypt` |
| `FORWARDED_ALLOW_IPS` | `*` |
| `READ2ME_IMAGE` | `ghcr.io/cooling75/read2me:1.0.0` |

`backup.sh` sichert zuerst die Datenbank (`{DATA_DIR}/read2me.db`) konsistent
mit der Backup-Funktion aus Pythons `sqlite3`-Modul (`Connection.backup`),
ausgeführt im laufenden Container, etwa über
`docker compose exec read2me python …`. Kein Kopieren
einer offenen Datei und kein `sqlite3`-Kommandozeilenwerkzeug: Das gibt es
weder im Image noch zwingend auf dem Host. Danach erzeugt das Skript ein
datiertes tar.gz aus dieser Sicherung und dem Bildverzeichnis. `restore.sh`
spielt ein Archiv zurück.

`docs/betrieb.md`, höchstens zwei Seiten:

1. Voraussetzungen: DNS-Eintrag für `DOMAIN` zeigt auf den Server; Traefik
   läuft; Netzwerkname, Entrypoint und Certresolver stehen in der eigenen
   Traefik-Konfiguration und gehören in `.env`.
2. Einrichten, aktualisieren, sichern, zurückspielen.
3. Andere Reverse Proxys: Der Proxy muss WebSocket-Upgrades für `/ws/`
   durchreichen und `X-Forwarded-For` setzen; für nginx die nötigen Zeilen
   als kurzes Beispiel.
4. Ohne eigenen Proxy: Verweis auf den All-in-One-Weg aus AP-10.

## Akzeptanzkriterien

- [ ] Hinter einem laufenden Traefik führt `docker compose up -d` zu einer erreichbaren HTTPS-Adresse unter `DOMAIN`
- [ ] `docker compose ps` zeigt für `read2me` keine Port-Zuordnung auf dem Host
- [ ] `docker compose config` zeigt für `read2me` die Regel `restart: unless-stopped`
- [ ] Eine WebSocket-Verbindung durch Traefik bleibt fünf Minuten ohne jede Nachricht bestehen
- [ ] Das `Dockerfile` startet Uvicorn mit `--proxy-headers`, `--forwarded-allow-ips`, `--ws-ping-interval 20` und `--no-access-log`
- [ ] Wiederherstellung aus dem Archiv ergibt denselben Datenstand
- [ ] `backup.sh` kommt ohne `sqlite3`-Kommandozeilenwerkzeug und ohne zusätzliches Paket im Image aus
- [ ] Ein Container mit leerem Datenvolume legt beim Start die Datenbank an und antwortet auf `/health` mit `{"status": "ok"}`
- [ ] `docker compose config` zeigt als Image den Wert aus `READ2ME_IMAGE`; ohne die Variable baut `docker compose up --build` lokal `read2me:local`
- [ ] `.env.example` enthält keinen echten Token

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
