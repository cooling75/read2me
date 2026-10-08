# Spezifikation

Verbindlich. Änderungen nur durch den Projektinhaber, nicht durch ein
Arbeitspaket.

## Grundannahmen

- Eine Instanz gehört einer Familie. Es gibt genau einen `owner`, der über die
  Umgebungsvariable `OWNER_TOKEN` authentifiziert wird.
- Wer einen Link hat, darf je nach Rolle vorlesen oder zuschauen. Kein Konto,
  keine Registrierung.
- Bilder liegen im Dateisystem, Metadaten in SQLite.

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
| book_id | str | |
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
| kind | str | `session_start`, `page_turn`, `session_end`, `disconnect` |
| at | datetime | UTC |

Keine Inhalte, keine Namen, keine IP-Adressen.

Wann welche Art entsteht:

- `session_start`: Der Raum der Sitzung entsteht, also beim ersten `join`.
- `page_turn`: Der Server nimmt ein `turn` an.
- `disconnect`: Eine Verbindung bricht ab, ohne dass vorher ein `bye` kam.
- `session_end`: Der Raum verfällt oder die Sitzung wird geschlossen.

## Dateilayout

```
{DATA_DIR}/books/{book_id}/{index}_{width}.webp
{DATA_DIR}/read2me.db
```

`width` ist 480, 1080 oder 1920. Das Original wird nicht aufbewahrt.
`read2me.db` ist die SQLite-Datenbank.

## HTTP-Endpunkte

Alle unter `/api`, außer den letzten vier.

| Methode | Pfad | Auth | Zweck |
| --- | --- | --- | --- |
| GET | /api/books | owner | Liste der Bücher |
| POST | /api/books | owner | Buch anlegen, Body `{"title": str}` |
| GET | /api/books/{book_id} | owner oder Sitzungstoken für das Buch dieser Sitzung | Buch mit Seiten |
| DELETE | /api/books/{book_id} | owner | Buch und Dateien löschen |
| POST | /api/books/{book_id}/pages | owner | multipart, Feld `files`, mehrere Bilder |
| PATCH | /api/books/{book_id}/pages | owner | Body `{"order": [page_id, ...]}` |
| PATCH | /api/pages/{page_id} | owner | Body `{"text": str\|null, "question": str\|null}` |
| POST | /api/sessions | owner | Body `{"book_id": str}`, liefert `{"session_id", "reader_url", "invite_url"}` |
| POST | /api/sessions/{session_id}/close | owner | Sitzung beenden |
| GET | /api/invite | Sitzungstoken | liefert `{"session_id", "book_id", "role"}` |
| POST | /api/login | keine | Body `{"token": str}`, setzt das Owner-Cookie, 204 |
| POST | /api/logout | keine | löscht das Owner-Cookie, 204 |
| GET | /health | keine | `{"status": "ok"}` inkl. Datenbankprüfung; im Fehlerfall 503 mit `{"status": "error"}`, ohne Details |
| GET | /invite/{token} | gültiger Sitzungstoken | Leseansicht; Sitzung, Buch und Rolle holt sie über `GET /api/invite` |
| GET | /media/books/{book_id}/{index}_{width}.webp | owner oder Sitzungstoken für das Buch dieser Sitzung | Bildauslieferung |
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
Zugriffe mit Sitzungstoken filtern über die `owner_id` der Sitzung.

Obergrenzen: 60 Seiten je Buch, 15 MiB je Bild, 200 MiB je Buch
(1 MiB = 1024² Byte). Die 200 MiB beziehen sich auf die gespeicherten Dateien
im Verzeichnis des Buchs.

Der Body einer Anfrage ist höchstens 50 MiB groß bei
`POST /api/books/{book_id}/pages`, sonst höchstens 1 MiB. Gezählt werden die
tatsächlich gelesenen Bytes; darüber bricht der Server mit 413 ab. Diese
Grenze gilt auch ohne Anmeldung, denn FastAPI liest den Body vor der
Anmeldeprüfung. Ein Upload trägt damit höchstens drei Bilder in voller Größe.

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
| POST /api/sessions | 201 | `{"session_id", "reader_url", "invite_url"}` |
| POST /api/sessions/{session_id}/close | 204 | leer |
| GET /api/invite | 200 | `{"session_id", "book_id", "role"}` |
| POST /api/login | 204 | leer, setzt das Cookie |
| POST /api/logout | 204 | leer, löscht das Cookie |

Buch: `{"id", "title", "page_count", "created_at"}`, ohne `owner_id`.
Buch mit Seiten: zusätzlich `"pages"`, eine Liste von Seiten, nach `index`
sortiert. Seite: `{"id", "book_id", "index", "width", "height", "text",
"question"}`. Zeitangaben stehen in ISO 8601 und UTC mit `Z`, etwa
`"2026-10-08T19:30:00Z"`.

Ein Bild, das sich nicht lesen lässt, beantwortet der Upload mit 422.

## Frontend-Adressen

| Adresse | Seite | Paket |
| --- | --- | --- |
| `/` | Startseite des Owners: Anmeldung, Buchliste, Sitzungen | AP-11 |
| `/#/import` | Buch importieren | AP-3 |
| `/#/books/{book_id}` | Texte und Fragen je Seite | AP-11 |
| `/invite/{token}` | Leseansicht | AP-6 |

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
{"type": "bye", "reason": "closed"}
```

Server zu Client:

```json
{"type": "state", "book_id": "...", "page": 4, "peers": 2}
{"type": "point", "x": 0.42, "y": 0.31}
{"type": "wave"}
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
    verbinden sich danach wieder.

## Fehlerkonventionen

- Validierungsfehler: 422 mit FastAPI-Standardform.
- Nicht gefunden oder nicht berechtigt: 404, gleicher Antwortkörper.
- Obergrenze überschritten: 413.
- Rate Limit: 429.
