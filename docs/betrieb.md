# Betrieb

Diese Anleitung gilt für eine Instanz hinter einem vorhandenen Reverse Proxy,
bei der ersten Instanz also hinter Traefik.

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

**Aktualisieren.** In `.env` steht `READ2ME_IMAGE` auf die neue Version, danach:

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
Er bringt den Proxy mit.

## 5. Releases

1. Release erzeugen: `git tag vX.Y.Z && git push origin vX.Y.Z`.
2. Einmalig nach dem ersten Release: das Paket `read2me` in den
   Paket-Einstellungen auf GitHub öffentlich schalten. Das lässt sich nicht
   rückgängig machen.
3. Server aktualisieren: `READ2ME_IMAGE` in `.env` auf die neue Version setzen,
   dann `docker compose pull && docker compose up -d`.
