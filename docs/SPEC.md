# Spezifikation

Verbindlich. Änderungen nur durch den Projektinhaber, nicht durch ein
Arbeitspaket.

## Grundannahmen

- Eine Instanz gehört einer Familie. Es gibt genau einen `owner`, der über die
  Umgebungsvariable `OWNER_TOKEN` authentifiziert wird.
- Wer einen Link hat, darf je nach Rolle vorlesen oder zuschauen. Kein Konto,
  keine Registrierung.
- Bilder liegen im Dateisystem, Metadaten in SQLite.
- Der Server von read2me ruft nichts aus dem Internet ab.
- Auch die Seiten im Browser rufen von sich aus nichts von fremden Servern ab.
  Einzige Ausnahme ist die Prüfung auf eine neue Version auf der Startseite
  des Owners (Abschnitt „Version“).

## Datenmodell

### owner
| Feld | Typ | Hinweis |
| --- | --- | --- |
| id | str (uuid4) | |
| name | str | beim Anlegen `owner` |
| created_at | datetime | UTC |

Beim ersten Start legt die Anwendung diesen einen owner an, falls es noch
keinen gibt. Jede Anfrage mit gültigem `OWNER_TOKEN` gehört zu ihm.

### book
| Feld | Typ | Hinweis |
| --- | --- | --- |
| id | str (uuid4) | |
| owner_id | str | Fremdschlüssel auf owner |
| title | str | 1–200 Zeichen |
| page_count | int | abgeleitet, denormalisiert |
| created_at | datetime | UTC |

### page
| Feld | Typ | Hinweis |
| --- | --- | --- |
| id | str (uuid4) | |
| book_id | str | Fremdschlüssel auf book |
| index | int | 0-basiert, lückenlos |
| width | int | Breite in Pixeln nach Anwendung der EXIF-Drehung |
| height | int | Höhe in Pixeln nach Anwendung der EXIF-Drehung |
| text | str \| None | optionaler Vorlesetext |
| question | str \| None | optionale Mitmach-Frage |

Eindeutigkeit: (`book_id`, `index`).

### session
| Feld | Typ | Hinweis |
| --- | --- | --- |
| id | str (uuid4) | |
| book_id | str | das aktuelle Buch; wechselt über das Regal (Sync-Protokoll, Regel 18) |
| owner_id | str | |
| current_page | int | 0-basiert |
| status | str | `open` oder `closed` |
| created_at | datetime | UTC |
| closed_at | datetime \| None | |

### invite
| Feld | Typ | Hinweis |
| --- | --- | --- |
| token_hash | str | sha256 des Tokens, Primärschlüssel |
| session_id | str | |
| role | str | `reader` oder `listener` |
| expires_at | datetime | Standard: 4 Stunden |
| redeemed_at | datetime \| None | erster erfolgreicher Aufruf von `GET /invite/{token}` |

Der Klartext-Token wird nirgends gespeichert und nirgends geloggt.

Ein Token ist nicht einmalig: Er bleibt bis `expires_at` gültig, auch nach der
Einlösung. `redeemed_at` hält nur den ersten Aufruf fest.

### event (für AP-9)
| Feld | Typ | Hinweis |
| --- | --- | --- |
| id | int | Autoincrement |
| session_id | str | |
| kind | str | `session_start`, `page_turn`, `session_end`, `disconnect`, `book_change` |
| at | datetime | UTC |

Keine Inhalte, keine Namen, keine IP-Adressen.

Wann welche Art entsteht:

- `session_start`: Der Raum der Sitzung entsteht, also beim ersten `join`.
- `page_turn`: Der Server nimmt ein `turn` an.
- `disconnect`: Eine Verbindung bricht ab, ohne dass vorher ein `bye` kam.
- `session_end`: Der Raum verfällt oder die Sitzung wird geschlossen.
- `book_change`: Der Server nimmt ein `open` mit einem anderen Buch an.

## Dateilayout

```
{DATA_DIR}/books/{book_id}/{index}_{width}.webp
{DATA_DIR}/read2me.db
{DATA_DIR}/pre-migration/read2me-{revision}-{zeit}.db
```

`width` ist 480, 1080 oder 1920. Das Original wird nicht aufbewahrt.
`read2me.db` ist die SQLite-Datenbank. `pre-migration/` enthält Kopien der
Datenbank von vor einer Migration (siehe „Updates“).

## Updates

Innerhalb einer Hauptversion ist ein Update nur ein neues Image-Tag. Daten,
`.env` und die `docker-compose.yml` des vorigen Releases bleiben gültig; die
Regeln stehen in `CLAUDE.md` unter „Updates ohne Bruch“.

- Migrationen laufen beim Start. Steht mindestens eine an und hat die
  Datenbank schon einen Stand, kopiert der Server sie vorher mit der
  SQLite-Sicherungsfunktion nach
  `{DATA_DIR}/pre-migration/read2me-{revision}-{zeit}.db`. `{revision}` ist der
  bisherige Stand, `{zeit}` die Zeit in UTC als `YYYYMMDDTHHMMSSZ`. Ohne Kopie
  keine Migration: Schlägt die Kopie fehl, startet der Server nicht. Es
  bleiben die fünf neuesten Kopien.
- Jedes Release veröffentlicht das Image zusätzlich unter seiner
  Hauptversion, etwa `:1`. Wer dieses Tag einträgt, bekommt mit
  `docker compose pull` alle kompatiblen Updates.
- Die Notizen eines Releases kommen aus `CHANGELOG.md`, Abschnitt
  `## {version}`, mit einer Zeile „Beim Update zu tun: …“. Fehlt der
  Abschnitt, scheitert das Release.
- Vor jedem Release startet ein Test das zuletzt veröffentlichte Image, legt
  Daten an und startet dann das neue Image auf denselben Daten.

## Version

Jedes Image kennt seine Version (AP-26).

- Das `Dockerfile` hat das Build-Argument `READ2ME_VERSION`, Standard `dev`.
  Die Release-Kette setzt es auf die Version des Tags ohne `v`, etwa `1.2.0`.
  Jeder andere Bau, auch der in `ci.yml` und `docker compose build`, heißt
  `dev`.
- Der Server liest die Version aus der Umgebungsvariablen `READ2ME_VERSION`
  (Standard `dev`) und schreibt sie beim Start einmal ins Log:
  `{"event": "startup", "version": "1.2.0"}`. Die Variable gehört ins Image,
  nicht in `.env`.
- Das Frontend bekommt dieselbe Version beim Bauen als
  `VITE_READ2ME_VERSION`. Die Startseite des Owners zeigt sie nach der
  Anmeldung unten als „read2me {version}“. Die Anmeldeseite, die
  Leseansichten und alle Antworten des Servers nennen sie nicht.

**Prüfung auf eine neue Version.** Nur auf der Startseite des Owners nach der
Anmeldung und nur, wenn die eigene Version die Form `X.Y.Z` hat (nie bei
`dev`):

- Höchstens einmal in 24 Stunden je Browser fragt die Seite
  `https://api.github.com/repos/cooling75/read2me/releases/latest`, mit
  `credentials: "omit"`, `referrerPolicy: "no-referrer"` und dem Header
  `Accept: application/vnd.github+json`. Wann zuletzt gefragt wurde und was
  herauskam, steht in `localStorage`. Ist `localStorage` nicht nutzbar, fragt
  die Seite nicht.
- Aus der Antwort zählt nur `tag_name` der Form `vX.Y.Z`. Die Adresse des
  Hinweises bildet die Seite selbst:
  `https://github.com/cooling75/read2me/releases/tag/vX.Y.Z`.
- Ist die Version neuer als die eigene (Vergleich Zahl für Zahl), erscheint
  unter der Version „Version {X.Y.Z} ist erschienen.“ mit dem Link „Was ist
  neu?“ (neuer Tab, `rel="noopener noreferrer"`). Ist die Hauptversion neuer,
  steht dahinter: „Neue Hauptversion: vor dem Update die Hinweise lesen.“
- Ein Fehler, eine Antwort ohne passendes `tag_name`, ein privates Repo (404)
  oder ein Limit von GitHub zeigen nichts an und zählen als Abfrage; die
  nächste folgt frühestens nach 24 Stunden.
- Der Server ist daran nicht beteiligt.

## HTTP-Endpunkte

Alle unter `/api`, außer den letzten vier.

| Methode | Pfad | Auth | Zweck |
| --- | --- | --- | --- |
| GET | /api/books | owner | Liste der Bücher |
| POST | /api/books | owner | Buch anlegen, Body `{"title": str}` |
| GET | /api/books/{book_id} | owner oder Sitzungstoken für ein Buch des Owners der Sitzung | Buch mit Seiten |
| DELETE | /api/books/{book_id} | owner | Buch und Dateien löschen |
| POST | /api/books/{book_id}/pages | owner | multipart, Feld `files`, mehrere Bilder |
| PATCH | /api/books/{book_id}/pages | owner | Body `{"order": [page_id, ...]}` |
| PATCH | /api/pages/{page_id} | owner | Body `{"text": str\|null, "question": str\|null}` |
| POST | /api/pages/{page_id}/ocr | owner | erkennt den Text der Seite, speichert nichts (siehe Texterkennung) |
| POST | /api/sessions | owner | Body `{"book_id": str}`, liefert `{"session_id", "reader_url", "invite_url"}` |
| POST | /api/sessions/{session_id}/close | owner | Sitzung beenden |
| GET | /api/invite | Sitzungstoken | liefert `{"session_id", "book_id", "role"}` |
| GET | /api/shelf | Sitzungstoken | Regal: alle Bücher des Owners der Sitzung mit mindestens einer Seite |
| GET | /api/export | owner | alle Bücher als ZIP (siehe Sicherung der Bücher) |
| GET | /api/books/{book_id}/export | owner | ein Buch als ZIP |
| POST | /api/import | owner | multipart, Feld `file` (ZIP), Feld `replace` (`true` oder `false`, Standard `false`) |
| POST | /api/login | keine | Body `{"token": str}`, setzt das Owner-Cookie, 204 |
| POST | /api/logout | keine | löscht das Owner-Cookie, 204 |
| GET | /health | keine | `{"status": "ok"}` inkl. Datenbankprüfung; im Fehlerfall 503 mit `{"status": "error"}`, ohne Details |
| GET | /invite/{token} | gültiger Sitzungstoken | Leseansicht; Sitzung, Buch und Rolle holt sie über `GET /api/invite` |
| GET | /media/books/{book_id}/{index}_{width}.webp | owner oder Sitzungstoken für ein Buch des Owners der Sitzung | Bildauslieferung |
| WS | /ws/{session_id} | Sitzungstoken in der `join`-Nachricht | Synchronisation |

Unberechtigter Zugriff: immer 404.

`reader_url` und `invite_url` haben die Form `{BASE_URL}/invite/{token}`.
`reader_url` trägt den Token der Rolle `reader` (Vorleser), `invite_url` den
der Rolle `listener` (Kind).

Der Owner meldet sich mit `OWNER_TOKEN` im Header `Authorization: Bearer …`
oder über das Cookie `read2me_owner` an. `POST /api/login` setzt das Cookie,
wenn der Token stimmt, sonst antwortet es mit 404. Der Wert des Cookies ist der
`OWNER_TOKEN` selbst; wer ihn in `.env` wechselt, meldet damit alle Geräte ab.
Eigenschaften: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`, Laufzeit ein
Jahr.

Ein Sitzungstoken steht im Header `Authorization: Bearer …`. Ausnahmen sind
`GET /invite/{token}` (im Pfad) und der WebSocket (in der `join`-Nachricht).
Zugriffe mit Sitzungstoken filtern über die `owner_id` der Sitzung. Ein
Sitzungstoken darf jedes Buch dieses Owners lesen, samt Bildern, damit das
Regal funktioniert; Bücher eines anderen Owners ergeben 404.

Obergrenzen: 60 Seiten je Buch, 15 MiB je Bild, 200 MiB je Buch
(1 MiB = 1024² Byte). Die 200 MiB beziehen sich auf die gespeicherten Dateien
im Verzeichnis des Buchs.

Der Body einer Anfrage ist höchstens 50 MiB groß bei
`POST /api/books/{book_id}/pages`, höchstens 2 GiB bei `POST /api/import`,
sonst höchstens 1 MiB. Gezählt werden die
tatsächlich gelesenen Bytes; darüber bricht der Server mit 413 ab. Ein Upload
von Seiten trägt damit höchstens drei Bilder in voller Größe.
`POST /api/books/{book_id}/pages` und `POST /api/import` prüfen die Anmeldung,
bevor sie den Body lesen: Ohne gültige Anmeldung antworten sie mit 404 und
nehmen nichts vom Upload an (AP-31). Ein neuer Endpunkt mit großer Grenze
braucht dieselbe Reihenfolge. Bei den übrigen Endpunkten mit Body liest
FastAPI ihn vor der Anmeldeprüfung, höchstens 1 MiB.

## Antwortformate

| Endpunkt | Erfolg | Antwort |
| --- | --- | --- |
| GET /api/books | 200 | Liste von Büchern |
| POST /api/books | 201 | Buch |
| GET /api/books/{book_id} | 200 | Buch mit Seiten |
| DELETE /api/books/{book_id} | 204 | leer |
| POST /api/books/{book_id}/pages | 201 | Buch mit Seiten |
| PATCH /api/books/{book_id}/pages | 200 | Buch mit Seiten |
| PATCH /api/pages/{page_id} | 200 | Seite |
| POST /api/pages/{page_id}/ocr | 200 | `{"text": str}`, leer, wenn nichts erkannt wurde |
| POST /api/sessions | 201 | `{"session_id", "reader_url", "invite_url"}` |
| POST /api/sessions/{session_id}/close | 204 | leer |
| GET /api/invite | 200 | `{"session_id", "book_id", "role"}`, `book_id` ist das aktuelle Buch |
| GET /api/shelf | 200 | Liste von Büchern, sortiert wie `GET /api/books` |
| GET /api/export | 200 | ZIP, `Content-Type: application/zip` |
| GET /api/books/{book_id}/export | 200 | ZIP, `Content-Type: application/zip` |
| POST /api/import | 201 | `{"books": [Buch, ...], "removed": int}` |
| POST /api/login | 204 | leer, setzt das Cookie |
| POST /api/logout | 204 | leer, löscht das Cookie |

Buch: `{"id", "title", "page_count", "created_at"}`, ohne `owner_id`.
Buch mit Seiten: zusätzlich `"pages"`, eine Liste von Seiten, nach `index`
sortiert. Seite: `{"id", "book_id", "index", "width", "height", "text",
"question"}`. Zeitangaben stehen in ISO 8601 und UTC mit `Z`, etwa
`"2026-10-08T19:30:00Z"`.

Ein Bild, das sich nicht lesen lässt, beantwortet der Upload mit 422.

## Texterkennung

`POST /api/pages/{page_id}/ocr` liest den Text aus dem gespeicherten Bild
`{index}_1920.webp` der Seite und liefert ihn als Vorschlag. Gespeichert wird
nichts; übernommen wird der Text wie jeder andere über
`PATCH /api/pages/{page_id}`.

- Werkzeug ist Tesseract 5 mit dem Sprachpaket `deu`, aufgerufen als Programm
  ohne Shell: `tesseract stdin stdout -l deu --psm 3`. Das Bild geht als PNG
  über stdin. Es gibt kein Python-Paket für Tesseract.
- Höchstens eine Erkennung gleichzeitig je Instanz; weitere Anfragen warten.
  Zeitlimit 60 Sekunden. Fehlt das Programm, endet es mit einem Fehler oder
  läuft das Zeitlimit ab, antwortet der Server mit 503, ohne Details.
- Die Ausgabe wird so nachbearbeitet:
  1. Jede Zeile wird an Anfang und Ende von Leerraum befreit. Leere Zeilen
     trennen Absätze.
  2. Innerhalb eines Absatzes werden Zeilen mit einem Leerzeichen verbunden.
     Endet eine Zeile auf `-`, folgt die nächste ohne Leerzeichen; beginnt sie
     mit einem Kleinbuchstaben, entfällt der Strich (`Garten-` und `zwerg`
     ergeben `Gartenzwerg`, `E-` und `Mail` ergeben `E-Mail`).
  3. Absätze, die nur aus Ziffern bestehen (Seitenzahlen), entfallen.
  4. Endet ein Absatz nicht auf eines der Zeichen `. ! ? … : “ ” " « »` und
     beginnt der nächste mit einem Kleinbuchstaben, werden beide nach Regel 2
     verbunden.
  5. Im Ergebnis trennt genau ein Zeilenumbruch die Absätze. Wurde nichts
     erkannt, ist das Ergebnis `""`.
- Der erkannte Text und die Ausgabe von Tesseract kommen nie ins Log.

## Import aus einem PDF

Auch ein PDF wird ganz im Browser zu Seiten, etwa der Scan einer
Scanner-App oder das PDF einer Seite mit Bilderbüchern. Der Server bleibt
unverändert; einen eigenen Endpunkt gibt es nicht.

- Werkzeug ist PDF.js (`pdfjs-dist`), mindestens Version 4.2.67 wegen
  CVE-2024-4367, mit der Option `isEvalSupported: false`. Es wird erst geladen,
  wenn jemand ein PDF wählt, und kommt samt Worker vom eigenen Server, nie von
  einem CDN. Beim Lesen eines PDFs geht kein Abruf an einen anderen Server.
- Scans von Bibliotheken sind oft in JPEG 2000 und JBIG2 gespeichert. Die
  Decoder dafür (`openjpeg.wasm`, `jbig2.wasm`) kommen aus dem eigenen Build;
  PDF.js bekommt sie über die Option `BinaryDataFactory`. Schriften, CMaps und
  Farbprofile lädt read2me nicht.
- PDFs mit Passwort und PDFs über 200 MiB lehnt die Seite ab.
- Unter dem Dateifeld nennt die Importseite zwei Seiten mit kostenlosen
  Bilderbüchern als Knöpfe, die in einem neuen Tab öffnen
  (`rel="noopener noreferrer"`): `https://www.bilingual-picturebooks.org/` und
  `https://www.einfachvorlesen.de/`. Dazu der Hinweis, dort das Buch als PDF
  herunterzuladen oder zu drucken und als PDF zu speichern, und dass diese
  Bücher nicht gemeinfrei sind. Es sind die einzigen Links nach außen auf der
  Importseite.
- Jede Seite wird einzeln auf 1920 Pixel Breite gerendert, als JPEG mit
  Qualität 0,9 gespeichert und dem Import aus Fotos übergeben, in der
  Reihenfolge des PDFs. Welche Seiten, regelt „Lange Werke“.
- Textebene: Zeilen entstehen aus den Textstücken von `getTextContent()`
  (`hasEOL`). Ein neuer Absatz beginnt, wo der senkrechte Abstand zweier Zeilen
  größer ist als das 1,5-Fache des mittleren Zeilenabstands der Seite
  (Median). Danach gelten die Regeln 2 bis 5 aus „Texterkennung“.
- Hat mindestens eine Seite Text, bietet die Seite an, ihn als Vorlesetext zu
  übernehmen (Checkbox, vorausgewählt). Der Text bleibt an seiner Seite, auch
  beim Zuschneiden, Drehen und Sortieren, und fällt mit ihr weg. Nach dem
  Hochladen wird er über `PATCH /api/pages/{page_id}` gespeichert, `question`
  ist dabei `null`. Schlägt das fehl, bleibt das Buch bestehen, und die Seite
  meldet, dass Texte fehlen.
- „Nur die Bilder zeigen“ (AP-30): eine Checkbox, nicht vorausgewählt. Sie
  erscheint, sobald eine Seite des PDFs eine Illustration hat; die Suche endet
  bei der ersten solchen Seite.
  - Illustration einer Seite ist unter den Bildern aus `getOperatorList()`
    (`paintImageXObject`, `paintInlineImageXObject`; nicht
    `paintImageMaskXObject`) das mit der größten Fläche, gemessen an seinem
    Rechteck unter der aktuellen Transformation und auf die Seite begrenzt.
    Sie zählt nur ab 5 % der Seitenfläche; darunter liegen Logos und
    Verzierungen.
  - Ist die Checkbox gewählt, wird von einer Seite mit Illustration nur dieses
    Rechteck gerendert, so breit wie das eingebettete Bild in Pixeln, höchstens
    1920 Pixel, als JPEG mit Qualität 0,9.
  - Eine Seite ohne Illustration zeigt das Bild der letzten Seite davor, die
    eine hatte, innerhalb des gewählten Bereichs. Gibt es davor keine, wird die
    Seite ganz gerendert wie ohne Checkbox.
  - Jede Seite des PDFs bleibt eine Seite in read2me, mit ihrem eigenen Text
    nach den Regeln oben. Im Editor lassen sich die Seiten wie immer
    zuschneiden, drehen und entfernen.
- Titelvorschlag (AP-24): Nach dem Öffnen schlägt die Seite einen Titel vor.
  Es gilt die erste der drei Quellen, die einen brauchbaren Titel liefert:
  1. Die größte Schrift auf Seite 1 des PDFs, unabhängig vom gewählten
     Bereich. Die Größe eines Textstücks aus `getTextContent()` ist
     `Math.hypot(transform[2], transform[3])`. Alle nicht leeren Textstücke mit
     mindestens 90 % der größten Größe ergeben, in ihrer Reihenfolge und mit
     Leerzeichen verbunden, den Titel.
  2. Der Titel aus `getMetadata()`: `info.Title`, sonst `dc:title` aus den
     XMP-Metadaten. Unbrauchbar ist er außerdem, wenn er auf eine Dateiendung
     endet (`.pdf`, `.doc`, `.docx`, `.odt`, `.rtf`, `.txt`, `.pages`,
     `.indd`, `.ppt`, `.pptx`), mit `Microsoft ` beginnt oder, ohne Rücksicht
     auf Groß- und Kleinschreibung, `untitled`, `unbenannt` oder `ohne titel`
     lautet.
  3. Der Dateiname ohne die Endung `.pdf`. Unterstriche werden zu
     Leerzeichen; enthält der Name dann kein Leerzeichen, auch Bindestriche.

  Für alle drei: Leerraum wird zu einem Leerzeichen, Anfang und Ende werden
  gekürzt. Brauchbar ist ein Titel mit mindestens zwei Buchstaben (`\p{L}`)
  und höchstens 80 Zeichen. Der Vorschlag kommt nur in ein Titelfeld, das leer
  ist oder noch den vorigen Vorschlag unverändert enthält; Getipptes
  überschreibt er nie. Darunter steht „Vorschlag aus dem PDF, bitte prüfen.“,
  bis jemand das Feld ändert.

## Lange Werke

Gilt für den Import aus einem PDF. Ein Werk mit höchstens
so vielen Seiten, wie im Editor noch Platz ist (60 abzüglich der schon
gewählten Seiten), wird ganz übernommen. Sonst gibt man einen Bereich „Seiten
von … bis …“ an, der höchstens so viele Seiten umfasst; vorbelegt ist er ab
Seite 1. Gezählt wird ab 1 in der Reihenfolge des Werks.

## Sicherung der Bücher

Der Owner lädt seine Bücher als ZIP-Datei herunter und spielt sie wieder ein,
auch in eine andere Instanz (AP-27, AP-28). Gesichert werden Bücher mit
Seiten, Vorlesetexten und Mitmach-Fragen, nicht Sitzungen, Links und
Ereignisse. Die ganze Instanz sichern weiter `scripts/backup.sh` und
`scripts/restore.sh`.

**Format 1.**

```
read2me.json            {"format": 1, "version": "1.3.0", "exported_at": "2026-11-02T20:00:00Z"}
books/{n}/book.json     {"title": str, "pages": [{"text": str|null, "question": str|null}, ...]}
books/{n}/{i}.webp      Seite i, Kopie von {index}_1920.webp
```

- `{n}` zählt die Bücher ab 1 in der Reihenfolge von `GET /api/books`, `{i}`
  die Seiten ab 0 wie `index`; beide ohne führende Nullen. Der `i`-te Eintrag
  von `pages` gehört zu `{i}.webp`.
- Bilder stehen unkomprimiert im Archiv (`ZIP_STORED`), JSON komprimiert.
- Jede spätere Version spielt Format 1 ein. Ein neues Format bekommt eine neue
  Nummer.

**Herunterladen.** `GET /api/export` liefert alle Bücher des Owners, auch
solche ohne Seiten, `GET /api/books/{book_id}/export` eines; ein fremdes oder
unbekanntes Buch ergibt 404. Das Archiv entsteht in einer temporären Datei,
nie ganz im Speicher. `Content-Disposition: attachment` mit dem Dateinamen
`read2me-buecher-{YYYY-MM-DD}.zip` (Datum in UTC) für alle und, für ein Buch,
`filename="read2me-buch.zip"` und `filename*=UTF-8''{Titel}.zip` mit dem
prozentkodierten Titel, in dem Steuerzeichen und `/ \ : * ? " < > |` zu `_`
werden.

**Einspielen.** `POST /api/import` liest die Datei in eine temporäre Datei,
nie ganz in den Speicher, und prüft vor dem Schreiben alles:

- Ein lesbares ZIP mit `read2me.json` und `"format": 1`; andere Felder dort
  zählen nicht. Mindestens ein Buch.
- Bücher sind die Einträge `books/{n}/book.json` mit einer ganzen Zahl `{n}`
  ab 1 ohne führende Nullen; sie werden in der Reihenfolge von `{n}`
  angelegt. Andere Einträge werden ignoriert, auch solche, die ein
  Betriebssystem beim Packen ergänzt. Kein Eintrag wird unter seinem Namen
  ins Dateisystem geschrieben.
- Höchstens 500 Bücher. Je Buch ein Titel mit 1 bis 200 Zeichen, höchstens
  60 Seiten, je Seite `text` und `question` als Zeichenkette oder `null`.
- Ausgepackt höchstens 1 MiB je JSON-Eintrag, 15 MiB je Bild und 4 GiB
  insgesamt. Gezählt werden die gelesenen Bytes, nicht die Angaben im
  Archiv.
- Jedes Bild durchläuft dieselbe Umrechnung wie beim Hochladen; danach gilt
  die Grenze von 200 MiB je Buch.

Alles oder nichts: Ist etwas ungültig, antwortet der Server mit 422, bei
überschrittenen Grenzen mit 413, und es bleibt kein Buch und keine Datei des
Einspielens zurück. Die Meldung nennt die Nummer `{n}` des Buchs, nie seinen
Titel.

Neue Bücher bekommen neue Kennungen. Mit `replace=true` löscht der Server
danach alle Bücher, die der Owner vor dem Einspielen hatte, wie
`DELETE /api/books/{book_id}`; deren Sitzungen enden. Erst einspielen, dann
löschen: Scheitert das Einspielen, ist nichts gelöscht. `removed` nennt die
Zahl der gelöschten Bücher, ohne `replace` ist sie 0.

Das Einspielen hält dieselbe Sperre wie `POST /api/books/{book_id}/pages`;
andere Uploads warten so lange. Ins Log kommt ein Eintrag
`{"event": "import", "books": …, "pages": …, "removed": …}`, ohne Titel und
ohne Namen aus dem Archiv.

## Frontend-Adressen

| Adresse | Seite | Paket |
| --- | --- | --- |
| `/` | Startseite des Owners: Anmeldung, Buchliste, Sitzungen, Sicherung | AP-11, AP-26, AP-28 |
| `/#/import` | Buch importieren, aus Fotos oder einem PDF | AP-3, AP-15, AP-24, AP-30 |
| `/#/books/{book_id}` | Texte und Fragen je Seite, Texterkennung, Export | AP-11, AP-13, AP-23, AP-25, AP-28 |
| `/invite/{token}` | Leseansicht mit Regal | AP-6, AP-18 |

Die Seiten des Owners verwenden Hash-Adressen. Der Teil nach `#` erreicht den
Server nie, er muss also nur `/` und `/invite/{token}` ausliefern.

`frontend/src/main.ts` wählt die Seite anhand der Adresse. Jede Seite
exportiert `mount(root: HTMLElement): void`.

## Sync-Protokoll

Ein WebSocket je Sitzung. JSON-Objekte, Feld `type` bestimmt die Form.
Absolute Zustände, keine Deltas.

Client zu Server:

```json
{"type": "join", "token": "..."}
{"type": "turn", "page": 4}
{"type": "point", "x": 0.42, "y": 0.31}
{"type": "wave"}
{"type": "shelf"}
{"type": "open", "book_id": "..."}
{"type": "wish", "book_id": "..."}
{"type": "bye", "reason": "closed"}
```

Server zu Client:

```json
{"type": "state", "book_id": "...", "page": 4, "peers": 2, "shelf": false}
{"type": "point", "x": 0.42, "y": 0.31}
{"type": "wave"}
{"type": "wish", "book_id": "..."}
{"type": "error", "code": "invalid_token"}
{"type": "bye", "reason": "session_closed"}
```

Regeln:

1. Nur die Rolle `reader` darf `turn` und `point` senden. Der Server prüft das;
   eine unberechtigte Nachricht wird verworfen und als Logeintrag festgehalten
   (Ereignis, Sitzungskennung, Rolle; kein Inhalt, kein Token), die Verbindung
   bleibt bestehen. In die Tabelle `event` kommt sie nicht.
2. Nach `join` sendet der Server sofort `state` mit dem vollständigen Zustand.
   Eine Wiederverbindung mitten im Vorlesen ist dadurch unsichtbar.
3. `turn` trägt immer die absolute Seitenzahl, nie "vor" oder "zurück".
4. `point` trägt Anteile zwischen 0 und 1, keine Pixel.
5. Der Sitzungszustand liegt im Speicher. Die aktuelle Seite wird höchstens
   alle 5 Sekunden in die Datenbank geschrieben.
6. Fehlercodes: `invalid_token`, `expired_token`, `session_closed`,
   `malformed`.
7. Der Sitzungstoken steht nur in `join`, nie in der URL. Kommt `join` nicht
   innerhalb von 10 Sekunden nach dem Verbindungsaufbau, schließt der Server
   die Verbindung.
8. Nach einem `error` mit `invalid_token`, `expired_token` oder
   `session_closed` und nach einem `bye` an den Client schließt der Server die
   Verbindung. Der Client verbindet sich dann nicht neu, sondern zeigt einen
   Endbildschirm. Nach `malformed` bleibt die Verbindung bestehen.
9. Ein `turn` mit einer Seite außerhalb des Buchs oder ein `point` mit Werten
   außerhalb von 0 bis 1 beantwortet der Server mit `malformed`. Zustand und
   Verbindung bleiben.
10. Ein `bye` vom Client heißt: Er verlässt die Sitzung geordnet. Das zählt
    nicht als `disconnect`.
11. `peers` zählt alle verbundenen Clients im Raum, den Empfänger
    eingeschlossen. Jedes `join` und jedes Verlassen schickt `state` an alle.
12. `point` und `wave` gehen an alle im Raum, den Absender eingeschlossen.
    `wave` darf jede Rolle senden.
13. Geprüft wird streng: Zusätzliche Felder, falsche Typen (`"4"`, `4.0`,
    `true` statt einer Seitenzahl), Binärframes und unbekannte Typen sind
    `malformed`. Vor `join` ist jede andere Nachricht `malformed`, außer `bye`,
    das die Verbindung schließt. Ein zweites `join` ist `malformed` und ändert
    die Rolle nicht. Ein `turn` oder `point` eines Zuhörers wird nach Regel 1
    verworfen, bevor sein Inhalt geprüft wird; er bekommt kein `malformed`.
14. Der Token wird nur bei `join` geprüft. Eine bestehende Verbindung bleibt
    nach `expires_at` offen, bis sie abbricht oder die Sitzung geschlossen
    wird. Ist das Buch beim `join` schon gelöscht, antwortet der Server mit
    `session_closed`.
15. Der Server schließt Verbindungen immer mit Code 1000. Ob der Client sich
    neu verbindet, entscheidet allein die Nachricht davor (Regel 8). Fährt der
    Server herunter, schließt er die Verbindungen ohne `bye`; die Clients
    verbinden sich danach wieder. Einzige Ausnahme: Ist eine Nachricht größer
    als 4096 Byte, beendet Uvicorn die Verbindung mit Code 1009, bevor die
    Anwendung sie sieht.

Regal (AP-17): In einer laufenden Sitzung lässt sich ein weiteres Buch
öffnen, ohne neue Links. Das Kind darf sich eines wünschen, öffnen darf es nur,
wer vorliest.

16. `shelf` und `open` darf nur die Rolle `reader` senden; für einen Zuhörer
    gilt Regel 1. `wish` darf jede Rolle senden.
17. `shelf` öffnet das Regal: `state` an alle mit `"shelf": true`; `book_id`
    und `page` bleiben die des zuletzt gelesenen Buchs. Ist das Regal schon
    offen, ändert sich nichts. Ob das Regal offen ist, steht nur im Speicher;
    nach einem Neustart des Servers ist es zu.
18. `open` nennt ein Buch des Owners der Sitzung mit mindestens einer Seite,
    sonst `malformed`. Ist es ein anderes als das aktuelle, wird es das Buch
    der Sitzung: Seite 0, Regal zu, `state` an alle, Ereignis `book_change`.
    `book_id` und `current_page` der Sitzung werden sofort gespeichert, nicht
    erst nach Regel 5. Ist es das aktuelle Buch, schließt sich nur das Regal,
    und die Seite bleibt.
19. `wish` gilt nur bei offenem Regal und für ein Buch aus dem Regal, sonst
    `malformed`. Der Server schickt `{"type": "wish", "book_id"}` an alle im
    Raum, den Absender eingeschlossen. In die Tabelle `event` kommt es nicht.
20. Bei offenem Regal sind `turn` und `point` `malformed`; `wave` geht weiter.
    Regel 9 gilt nach einem Buchwechsel für die Seiten des neuen Buchs.
21. `state` enthält immer `shelf`. Clients ignorieren Felder und
    Nachrichtentypen, die sie nicht kennen. So bleiben Leseansichten, die
    während eines Updates offen sind, benutzbar.

## Fehlerkonventionen

- Validierungsfehler: 422 mit FastAPI-Standardform.
- Nicht gefunden oder nicht berechtigt: 404, gleicher Antwortkörper.
- Obergrenze überschritten: 413.
- Rate Limit: 429.
- Texterkennung nicht möglich: 503, ohne Details.
