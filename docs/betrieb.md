# Betrieb

Es gibt zwei Wege. Der Standardweg läuft hinter einem vorhandenen Reverse Proxy,
bei der ersten Instanz also hinter Traefik; ihn beschreiben die Abschnitte 1
bis 3. Wer keinen eigenen Reverse Proxy hat, nimmt den All-in-One-Weg mit Caddy
(Abschnitt 4). Aktualisieren, Sichern und Zurückspielen sind auf beiden Wegen
gleich.

## 1. Voraussetzungen

- Der DNS-Eintrag für `DOMAIN` zeigt auf den Server.
- Traefik läuft auf dem Server. Name des Docker-Netzwerks (`PROXY_NETWORK`),
  Entrypoint (`TRAEFIK_ENTRYPOINT`) und Certresolver (`TRAEFIK_CERTRESOLVER`)
  stehen in dessen eigener Konfiguration; diese Werte gehören in `.env`.
- Docker mit Compose-Plugin ist installiert.
- Der Container veröffentlicht keinen Port. Er ist nur über das Netzwerk des
  Proxys erreichbar. Deshalb ist `FORWARDED_ALLOW_IPS=*` zulässig. Wer Ports
  veröffentlicht, muss diesen Wert auf die Adresse des Proxys einschränken.

## 2. Einrichten, aktualisieren, sichern, zurückspielen

**Einrichten.** Die Konfiguration kommt aus `.env`:

```bash
cp .env.example .env
# Werte in .env anpassen: DOMAIN, BASE_URL, OWNER_TOKEN, PROXY_NETWORK, TRAEFIK_*
docker compose up -d
```

Solange es noch kein Release gibt, existiert das Image aus `READ2ME_IMAGE`
nicht. Dann `READ2ME_IMAGE` in `.env` leer lassen und das Image auf dem Server
bauen:

```bash
docker compose up -d --build
```

`OWNER_TOKEN` ist das Passwort des Owners. Ein Wechsel meldet alle Geräte ab.
Die Datenbank entsteht beim ersten Start im Volume `read2me-data`. Nach einem
Neustart des Servers startet die Instanz von selbst wieder
(`restart: unless-stopped`).

**Aktualisieren.** In `.env` steht am besten das Tag der Hauptversion:

```
READ2ME_IMAGE=ghcr.io/cooling75/read2me:1
```

Dann holt ein Update jede neue Version mit derselben Hauptversion:

```bash
docker compose pull && docker compose up -d
```

Daten, `.env` und `docker-compose.yml` bleiben dabei gültig. Muss bei einer
Version doch etwas getan werden, steht es in `CHANGELOG.md` unter „Beim Update
zu tun“. Wer eine feste Version einträgt, etwa `:1.0.0`, ändert für ein Update
diese Nummer.

**Kopie vor Migrationen.** Bringt ein Update eine Änderung der Datenbank mit,
kopiert der Server die Datenbank beim Start, bevor er sie ändert. Die Kopie
liegt im Volume `read2me-data` unter
`pre-migration/read2me-{stand}-{zeit}.db`: `{stand}` ist der bisherige Stand
der Datenbank, `{zeit}` der Zeitpunkt in UTC, etwa `20261020T080000Z`. Sie
entsteht über die SQLite-Sicherungsfunktion. Es bleiben die fünf neuesten
Kopien. Schlägt die Kopie fehl, etwa weil der Platz nicht reicht, startet der
Server nicht und lässt die Datenbank unverändert; im Log steht dann
`pre_migration_backup_failed`. Eine gelungene Kopie meldet das Log als
`pre_migration_backup`. Die Kopie enthält keine Bilder und ersetzt keine
Sicherung mit `scripts/backup.sh`.

**Rückweg.** Läuft nach einem Update mit Kopie etwas nicht, geht es so zur
vorigen Version zurück. Alles, was seit dem Update geändert wurde, geht dabei
verloren: Bücher, die nach dem Update angelegt wurden, fehlen, ebenso neue
Texte, Fragen und Sitzungen. Bücher, die nach dem Update gelöscht wurden,
stehen wieder in der Liste, aber ohne Bilder. Wer den Stand nach dem Update
behalten will, sichert ihn vorher mit `scripts/backup.sh`.

1. Anhalten:

   ```bash
   docker compose stop read2me
   ```

2. Die Kopien anzeigen:

   ```bash
   docker compose run --rm --no-deps read2me sh -c 'ls "$DATA_DIR/pre-migration"'
   ```

3. Die Kopie von vor dem Update zurückspielen, hier mit einem Beispielnamen:

   ```bash
   docker compose run --rm --no-deps read2me sh -c 'cp "$DATA_DIR/pre-migration/read2me-0001-20261020T080000Z.db" "$DATA_DIR/read2me.db" && rm -f "$DATA_DIR/read2me.db-wal" "$DATA_DIR/read2me.db-shm" "$DATA_DIR/read2me.db-journal"'
   ```

4. In `.env` die vorige Version mit vollständiger Nummer eintragen, etwa
   `READ2ME_IMAGE=ghcr.io/cooling75/read2me:1.0.0`. Das Tag `:1` zeigt schon
   auf die neue Version.

5. Starten:

   ```bash
   docker compose pull && docker compose up -d
   ```

**Sichern.** Die Instanz muss laufen. Das Skript schreibt ein datiertes Archiv
mit der Datenbank und allen Bildern:

```bash
scripts/backup.sh [ZIELVERZEICHNIS]
```

Ohne Angabe landet das Archiv in `data/backups` im Projektverzeichnis. Die
Datenbank wird über die SQLite-Sicherungsfunktion kopiert, nicht als offene
Datei. Das Archiv enthält alle Fotos. Es gehört an einen zweiten Ort außerhalb
des Servers.

**Zurückspielen.**

```bash
scripts/restore.sh ARCHIV.tar.gz
```

Das Skript fragt vorher nach. Es ersetzt Datenbank und Bilder vollständig,
hält die Instanz dafür kurz an und startet sie danach wieder. Die Datenbank im
Archiv wird vor dem Ersetzen geprüft; ist sie beschädigt, bleibt alles
unverändert.

**Protokoll.** Der Server schreibt kein Zugriffsprotokoll von Uvicorn. Das
würde Pfade und damit Einladungstoken in die Logdatei schreiben. Stattdessen
schreibt die Anwendung eine JSON-Zeile je Anfrage und Ereignis, ohne Token,
Buchtitel und IP-Adressen. Anzeigen mit `docker compose logs read2me`.

## 3. Andere Reverse Proxys

Der Proxy muss für `/ws/` WebSocket-Verbindungen durchreichen und den Header
`X-Forwarded-For` setzen. Die Anwendung nutzt ihn für die Client-Adresse,
etwa für die Rate Limits.

Wichtig: Der Proxy muss den Header **ersetzen**, nicht ergänzen. Mit
`FORWARDED_ALLOW_IPS=*` nimmt Uvicorn den ersten Eintrag. Hängt der Proxy die
Client-Adresse nur an einen mitgeschickten Header an, bestimmt der Client
diesen ersten Eintrag selbst und umgeht so die Rate Limits. Traefik verwirft
mitgeschickte `X-Forwarded-*`-Header in der Grundeinstellung; dabei bleiben,
also `forwardedHeaders.insecure` nicht einschalten.

Für nginx genügt dieser Block:

```nginx
location /ws/ {
    proxy_pass http://read2me:8000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

Der Server sendet alle 20 Sekunden einen WebSocket-Ping. Damit bleibt die
Verbindung auch über das Standard-Zeitlimit von nginx hinaus offen. Alle
übrigen Pfade leitet der Proxy wie gewohnt weiter, ebenfalls mit
`proxy_set_header X-Forwarded-For $remote_addr;`, nie mit
`$proxy_add_x_forwarded_for`.

## 4. Ohne eigenen Proxy

Wer keinen Reverse Proxy betreibt, nimmt den All-in-One-Weg mit Caddy (AP-10).
`docker-compose.aio.yml` bringt den Proxy mit: Caddy holt das Zertifikat selbst,
leitet HTTP auf HTTPS um und reicht WebSocket durch. Der Standardweg aus den
Abschnitten 1 bis 3 bleibt, wie er ist.

**Voraussetzungen.**

- Der DNS-Eintrag für `DOMAIN` zeigt auf den Server.
- Die Ports 80 und 443 (TCP und UDP) sind frei und von außen erreichbar.
- Docker mit Compose-Plugin ist installiert. Ein eigener Traefik ist nicht
  nötig.

**Einrichten.** `.env` wie in Abschnitt 2 anlegen: `DOMAIN`, `BASE_URL` und
`OWNER_TOKEN`. `PROXY_NETWORK`, `TRAEFIK_ENTRYPOINT` und `TRAEFIK_CERTRESOLVER`
spielen auf diesem Weg keine Rolle. Dazu in `.env` die Zeile ergänzen:

```
COMPOSE_FILE=docker-compose.aio.yml
```

`COMPOSE_FILE` ist eine Variable von Docker Compose, keine von read2me. Docker
Compose liest sie aus der `.env` im Projektverzeichnis; deshalb nehmen
`docker compose pull`, `up -d`, `logs` und beide Sicherungsskripte ohne `-f`
die richtige Datei. Dann starten:

```bash
docker compose pull && docker compose up -d
```

Mit leerem `READ2ME_IMAGE` baut stattdessen `docker compose up -d --build` das
Image, wie in Abschnitt 2. Prüfen: `https://DOMAIN/health` antwortet mit
`{"status": "ok"}`.

**Aktualisieren, sichern, zurückspielen.** Alles wie in Abschnitt 2:
`docker compose pull && docker compose up -d`, `scripts/backup.sh` und
`scripts/restore.sh`.

**Zertifikate.** Sie liegen im Volume `caddy-data`. Es nicht löschen, also
`docker compose down` nie mit `-v` aufrufen: Let's Encrypt begrenzt, wie oft es
für dieselbe Domain Zertifikate ausstellt.

**Logs.** `docker compose logs caddy` zeigt die Meldungen von Caddy,
`docker compose logs read2me` wie bisher die der Anwendung. Caddy schreibt kein
Zugriffsprotokoll; sonst stünden Pfade mit Einladungstoken im Log.

**Wechsel zwischen den Wegen.** Ein Wechsel im selben Verzeichnis behält die
Bücher: Beide Dateien nennen dasselbe Volume `read2me-data`.

## 5. Releases

1. `CHANGELOG.md` ergänzen: oben einen Abschnitt `## X.Y.Z – Tag. Monat Jahr`
   mit den Änderungen in wenigen Punkten und der Zeile
   „**Beim Update zu tun:** …“, dann committen und pushen. Fehlt der Abschnitt
   oder die Zeile, bricht das Release ab, bevor ein Image entsteht. Der
   Abschnitt ohne Überschrift wird, nach der Image-Adresse, zu den Notizen des
   Releases.
2. Release erzeugen: `git tag vX.Y.Z && git push origin vX.Y.Z`. Vorher startet
   der Update-Test das zuletzt veröffentlichte Image (`:latest`), legt Daten an
   und startet das neue Image auf denselben Daten. Gibt es noch kein `:latest`,
   etwa in einem Fork, wird er übersprungen; das steht als Warnung im Lauf.
   Scheitert die Prüfung aus einem anderen Grund, etwa bei der Anmeldung,
   bricht der Lauf ab. Das
   Image erscheint unter `X.Y.Z`, `X.Y`, `X` und `latest`.
3. Einmalig nach dem ersten Release: das Paket `read2me` in den
   Paket-Einstellungen auf GitHub öffentlich schalten. Das lässt sich nicht
   rückgängig machen.
4. Server aktualisieren: Mit `READ2ME_IMAGE=ghcr.io/cooling75/read2me:1`
   genügt `docker compose pull && docker compose up -d`. Mit einer festen
   Version vorher die Nummer in `.env` ändern.
