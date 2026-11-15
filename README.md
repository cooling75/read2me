# read2me

[![Version](https://img.shields.io/github/v/release/cooling75/read2me?label=Version)](https://github.com/cooling75/read2me/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/cooling75/read2me/ci.yml?branch=main&label=CI)](https://github.com/cooling75/read2me/actions/workflows/ci.yml)
[![Image](https://img.shields.io/badge/Image-ghcr.io%2Fcooling75%2Fread2me-2496ED?logo=docker&logoColor=white)](https://github.com/cooling75/read2me/pkgs/container/read2me)
[![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)](backend/pyproject.toml)
[![TypeScript](https://img.shields.io/badge/TypeScript-ohne%20Framework-3178C6?logo=typescript&logoColor=white)](frontend/package.json)
[![Lizenz: MIT](https://img.shields.io/badge/Lizenz-MIT-green)](LICENSE)

Gemeinsam ein Bilderbuch anschauen, während einer vorliest, auf zwei Geräten
und über beliebige Entfernung. Den Ton macht ihr per Telefon oder Videoanruf;
read2me sorgt dafür, dass beide immer dieselbe Seite sehen.

read2me ist ein Familienwerkzeug für den eigenen Server. Ihr bringt eure Bücher
selbst mit, als Fotos oder als PDF. read2me liefert keine Bücher mit und hat
keinen Katalog und kein Konto.

## So funktioniert es

1. **Buch importieren.** Die Seiten eines Bilderbuchs mit dem Telefon
   fotografieren, in read2me hochladen, zuschneiden, drehen und sortieren. Auf
   Wunsch je Seite einen Vorlesetext und eine Mitmach-Frage eintragen.
2. **Sitzung starten.** read2me erzeugt zwei Links: einen für das Kind und
   einen zum Vorlesen.
3. **Link schicken, anrufen, vorlesen.** Wer vorliest, sieht Bild, Text und
   Frage und blättert. Beim Kind erscheint sofort dieselbe Seite,
   bildschirmfüllend und ohne Knöpfe außer „Beenden“. Tippt der Vorleser aufs
   Bild, leuchtet die Stelle beim Kind auf; tippt das Kind aufs Bild, erscheint
   ein kleines Herz.

Die Links brauchen kein Konto, gelten vier Stunden und nur, solange die
Sitzung läuft.

## Voraussetzungen

**Für den Betrieb**

- Ein Linux-Server mit Docker und dem Compose-Plugin, amd64 oder arm64 (etwa
  ein Raspberry Pi mit 64-Bit-System).
- Eine eigene Domain oder Subdomain, deren DNS-Eintrag auf den Server zeigt.
- Ein Reverse Proxy mit HTTPS. Vorgesehen ist ein Traefik, der schon auf dem
  Server läuft und Zertifikate holt. Andere Proxys gehen auch, siehe
  [docs/betrieb.md](docs/betrieb.md). Wer keinen eigenen Proxy hat, nimmt den
  Weg mit Caddy: Er bringt den Proxy mit und holt das Zertifikat selbst, dafür
  müssen die Ports 80 und 443 (TCP und UDP) frei sein.
- HTTPS ist Pflicht: Die Anmeldung nutzt ein sicheres Cookie, das Browser nur
  über HTTPS schicken.
- Speicherplatz für die Bücher: je Buch einige zehn MB, höchstens 200 MiB.

**Für die Benutzung**

- Ein aktueller Browser auf Telefon, Tablet oder Computer. Es muss nichts
  installiert werden.
- Für den Ton ein normales Telefonat oder ein Videoanruf.

## Einrichten

1. Das Repository auf den Server holen:

   ```bash
   git clone https://github.com/cooling75/read2me.git
   cd read2me
   ```

2. Die Konfiguration anlegen und anpassen:

   ```bash
   cp .env.example .env
   ```

   | Variable | Bedeutung |
   | --- | --- |
   | `DOMAIN` | Hostname der Instanz, etwa `vorlesen.example.org` |
   | `BASE_URL` | Vollständige Adresse, etwa `https://vorlesen.example.org`; daraus entstehen die Links |
   | `OWNER_TOKEN` | Euer Passwort für read2me. Einen langen Zufallswert erzeugen, siehe unten |
   | `PROXY_NETWORK` | Docker-Netzwerk, in dem Traefik läuft |
   | `TRAEFIK_ENTRYPOINT` | Entrypoint für HTTPS aus der Traefik-Konfiguration, etwa `websecure` |
   | `TRAEFIK_CERTRESOLVER` | Certresolver aus der Traefik-Konfiguration, etwa `letsencrypt` |
   | `READ2ME_IMAGE` | Fertiges Image: `ghcr.io/cooling75/read2me:1` ist immer die neueste Version 1.x, eine feste Version etwa `ghcr.io/cooling75/read2me:1.3.0`; leer lassen, um selbst zu bauen |
   | `INVITE_TTL_HOURS` | Gültigkeit der Links in Stunden, Standard 4 |

   Ohne eigenen Proxy gilt [docs/betrieb.md](docs/betrieb.md), Abschnitt 4; die
   Traefik-Variablen entfallen dann.

   `DATA_DIR` und `FORWARDED_ALLOW_IPS` bleiben, wie sie sind. Einen
   `OWNER_TOKEN` erzeugt dieser Befehl:

   ```bash
   python3 -c "import secrets; print(secrets.token_urlsafe(32))"
   ```

3. Starten, mit dem fertigen Image aus `READ2ME_IMAGE`:

   ```bash
   docker compose pull && docker compose up -d
   ```

   Oder, mit leerem `READ2ME_IMAGE`, das Image auf dem Server bauen:

   ```bash
   docker compose up -d --build
   ```

4. Prüfen: `https://vorlesen.example.org/health` antwortet mit
   `{"status": "ok"}`. Nach einem Neustart des Servers startet read2me von
   selbst wieder.

## Bedienen

**Anmelden.** `https://vorlesen.example.org` öffnen, den `OWNER_TOKEN`
eingeben und „Anmelden“ wählen. Browser und Passwort-Manager bieten an, ihn zu
speichern. Die Anmeldung hält ein Jahr; „Abmelden“ beendet sie. Wer den
`OWNER_TOKEN` in `.env` ändert, meldet alle Geräte ab.

**Buch importieren.** „Buch importieren“ wählen, einen Titel eingeben und
unter „Fotos der Seiten“ die Fotos auswählen. Am besten jede Seite einzeln
senkrecht von oben fotografieren, das Buch flach gedrückt. Jede Seite lässt
sich zuschneiden, drehen, entfernen und am Griff an eine andere Stelle ziehen.
„Buch hochladen“ legt das Buch an. Ein Buch hat höchstens 60 Seiten. Den
Vorlesetext kann read2me danach automatisch aus den Fotos erkennen (siehe
„Text erkennen lassen“).

**Buch aus einem PDF.** Auf der Importseite unter „Aus einem PDF“ das PDF
wählen, etwa den Scan einer Scanner-App. Die
Seiten landen im selben Editor wie Fotos und lassen sich ebenso zuschneiden,
drehen, entfernen und verschieben. Passt das PDF nicht ganz in ein Buch, gibt
man den Bereich „Seiten von … bis …“ an. read2me schlägt dazu einen Titel vor,
meist die größte Schrift auf der ersten Seite; bitte prüfen. Enthält das PDF Text, steht dort ein
Haken „Text aus dem PDF als Vorlesetext übernehmen“; der Text bleibt an seiner
Seite. Bei Vorlesegeschichten mit wenigen Bildern zeigt „Nur die Bilder
zeigen“ dem Kind nur die Illustrationen, groß; der Text bleibt beim Vorleser.
Das Lesen des PDFs geschieht im Browser, der Server bekommt nur die
fertigen Bilder und Texte. PDFs mit Passwort und über 200 MiB nimmt read2me
nicht an.

*Kostenlose Bilderbücher* gibt es zum Beispiel bei bilingual-picturebooks.org
(zweisprachige Bilderbücher) und bei einfachvorlesen.de (jede Woche neue
Vorlesegeschichten der Stiftung Lesen). Die Importseite verlinkt beide unter
„Aus einem PDF“. Dort das Buch als PDF herunterladen oder drucken und „Als PDF
speichern“ wählen, dann das PDF in read2me wählen. Diese Bücher sind nicht
gemeinfrei; es gelten die Bedingungen der jeweiligen Seite.

*Tipp:* Die Scanner-Funktion des Telefons begradigt die Seiten. Am iPhone
heißt sie „Dokumente scannen“ (in der Notizen- oder der Dateien-App), unter
Android steht sie in Google Drive. Das ergibt schönere Bilder und eine bessere
Texterkennung.

**Texte und Fragen.** Bei einem Buch „Texte bearbeiten“ wählen, je Seite den
Vorlesetext und die Mitmach-Frage eintragen und „Speichern“. Beides sieht nur,
wer vorliest. Die Mitmach-Frage ist freiwillig: Fehlt sie, steht unter dem
Vorlesetext der Knopf „+ Mitmach-Frage“, der das Feld öffnet.

**Text erkennen lassen.** Unter dem Feld Vorlesetext holt „Text erkennen“ den
Text aus dem Foto der Seite. Steht schon Text im Feld, fragt read2me vorher, ob
er ersetzt werden soll. Das Ergebnis erscheint nur im Feld; erst „Speichern“
übernimmt es. „Alle leeren Seiten erkennen“ ganz oben nimmt nacheinander alle
Seiten ohne gespeicherten Text und speichert jeden gefundenen Text sofort; die
Mitmach-Frage bleibt, wie sie ist. Der Lauf zeigt „Seite 3 von 12“, lässt sich
mit „Abbrechen“ nach der laufenden Seite anhalten und endet mit einer
Zusammenfassung. „Kopfzeilen entfernen“ findet Zeilen, die auf mehreren Seiten
am Anfang oder Ende gleich sind, und fragt vor dem Entfernen. Wiederkehrende
Reime am Seitenende sind kein Fehler; dann die Rückfrage verneinen. Der
erkannte Text ist ein Vorschlag zum Korrigieren. Für gute Ergebnisse die Seiten
senkrecht von oben fotografieren und das Buch flach drücken; gewölbte Stellen
erkennt Tesseract schlecht.

**Vorlesen.** Beim Buch „Sitzung starten“. Unter „Laufende Sitzung“ stehen
dann zwei Links:

- **Für das Kind:** über „Teilen“ etwa per Messenger schicken.
- **Zum Vorlesen:** selbst öffnen, auf diesem oder einem anderen Gerät, oder
  an jemand anderen schicken, der vorlesen soll.

Beide Ansichten laden zuerst das ganze Buch; danach geht das Blättern ohne
Wartezeit. Geblättert wird mit „← Zurück“ und „Weiter →“, mit den
Pfeiltasten oder der Leertaste. „Live“ zeigt, dass das Kind verbunden ist.
Bricht die Verbindung ab, bleibt das Bild stehen, und read2me verbindet sich
von selbst neu.

**Mehrere Bücher an einem Abend.** Wer vorliest, öffnet mit „Bücherregal“ in
der Kopfleiste das Regal; auf der letzten Seite steht dafür auch „Nächstes Buch
aussuchen“. Beide sehen jetzt die Titelbilder. Das Kind tippt auf sein
Wunschbuch, ein Herz zeigt es an. Wer vorliest, wählt ein Buch und öffnet es mit
„… lesen“, oder kehrt mit „Zurück zum Buch“ zum aktuellen zurück. Die Links
bleiben dieselben.

**Beenden.** Auf der Startseite „Sitzung beenden“ wählen. Danach zeigen beide
Ansichten „Das Vorlesen ist zu Ende.“, und die Links gelten nicht mehr. Ohne
Beenden laufen sie nach vier Stunden ab.

**Bücher sichern.** Auf der Startseite lädt „Alle Bücher sichern“ eine
ZIP-Datei mit allen Büchern herunter: mit Seiten, Vorlesetexten und
Mitmach-Fragen, ohne Sitzungen und Links. Bei einem einzelnen Buch macht
„Buch exportieren“ (neben „Zurück zu den Büchern“) dasselbe nur für dieses
Buch; so lässt sich ein Buch mit einer anderen Familie teilen. Zum Einspielen
unter „Sicherung einspielen“ die ZIP-Datei wählen und „Einspielen“ tippen, auch
in einer anderen read2me-Instanz. Das Einspielen ergänzt nur: Die Bücher aus der
Datei kommen zu den vorhandenen dazu, und wer dieselbe Datei zweimal einspielt,
hat jedes Buch doppelt. Mit dem Haken „Vorhandene Bücher ersetzen“ löscht
read2me die vorhandenen Bücher und beendet laufende Sitzungen, aber erst, wenn
das Einspielen geklappt hat; vorher fragt es nach. Scheitert das Einspielen,
bleibt alles, wie es war.

## Betrieb

**Aktualisieren.** Am einfachsten steht in `.env` das Tag der Hauptversion:

```
READ2ME_IMAGE=ghcr.io/cooling75/read2me:1
```

Dann holt dieser Befehl jede neue Version 1.x; Daten, `.env` und
`docker-compose.yml` bleiben gültig:

```bash
docker compose pull && docker compose up -d
```

Ändert ein Update die Datenbank, kopiert read2me sie vorher automatisch. Wie
es damit zur vorigen Version zurückgeht, steht unter „Rückweg“ in
[docs/betrieb.md](docs/betrieb.md). Was bei einer Version zu beachten ist,
steht in [CHANGELOG.md](CHANGELOG.md).

Die Startseite zeigt unten die laufende Version und weist auf eine neuere hin.
Dafür fragt der Browser höchstens einmal am Tag bei GitHub nach, ohne Cookies
und ohne Referrer. GitHub sieht dabei die Internetadresse des Geräts und den
Domainnamen der Instanz, den jeder Browser bei einer solchen Anfrage
mitschickt. Der Server fragt nie.

Wer selbst baut, holt den neuen Stand mit `git pull` und startet mit
`docker compose up -d --build`.

**Sichern.** Bei laufender Instanz schreibt dieses Skript ein datiertes Archiv
mit Datenbank und allen Bildern, ohne Angabe nach `data/backups`:

```bash
scripts/backup.sh
```

Das Archiv enthält alle Fotos und gehört an einen zweiten Ort außerhalb des
Servers. Die ZIP-Datei aus „Alle Bücher sichern“ (siehe „Bücher sichern“)
enthält nur die Bücher, `scripts/backup.sh` dagegen die ganze Instanz mit
Sitzungen.

**Zurückspielen.** Ersetzt nach einer Rückfrage alle Daten der Instanz durch
das Archiv:

```bash
scripts/restore.sh ARCHIV.tar.gz
```

**Logs.** `docker compose logs read2me` zeigt JSON-Zeilen. Sie enthalten
keine Token, keine Buchtitel und keine IP-Adressen.

## Wenn etwas nicht geht

- **Die Seite ist nicht erreichbar:** `docker compose ps` zeigt, ob read2me
  läuft. Findet Traefik den Container nicht, stimmt meist `PROXY_NETWORK` nicht
  mit dem Netzwerk von Traefik überein.
- **Die Anmeldung klappt nicht:** Sie geht nur über HTTPS. Den Token mit dem
  Wert in `.env` vergleichen. Nach zu vielen Versuchen ist eine Minute Pause
  nötig.
- **Beim Kind steht dauerhaft „Verbindung unterbrochen“:** Der Proxy muss
  WebSocket-Verbindungen unter `/ws/` durchreichen; Traefik tut das von selbst,
  für andere Proxys siehe [docs/betrieb.md](docs/betrieb.md).
- **„Dieser Link ist abgelaufen“ oder „nicht mehr gültig“:** Eine neue
  Sitzung starten und den neuen Link schicken.
- **Mehr Details:** `docker compose logs read2me`.

## Mehr

- [docs/betrieb.md](docs/betrieb.md): Betrieb im Detail, andere Reverse
  Proxys, Releases
- [docs/entwicklung.md](docs/entwicklung.md): Stand der Entwicklung, für alle,
  die mitbauen
- [docs/SPEC.md](docs/SPEC.md): technische Spezifikation

## Lizenz

MIT, siehe [LICENSE](LICENSE).
