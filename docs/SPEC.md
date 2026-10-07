# Spezifikation

Verbindlich. Änderungen nur durch den Projektinhaber, nicht durch ein
Arbeitspaket.

## Grundannahmen

- Eine Instanz gehört einer Familie. Es gibt genau einen `owner`, der über die
  Umgebungsvariable `OWNER_TOKEN` authentifiziert wird.
- Wer den Einladungslink hat, darf zuschauen. Kein Konto, keine Registrierung.
- Bilder liegen im Dateisystem, Metadaten in SQLite.

## Datenmodell

### owner
| Feld | Typ | Hinweis |
| --- | --- | --- |
| id | str (uuid4) | |
| name | str | frei wählbar |
| created_at | datetime | UTC |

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
| width | int | Originalbreite in Pixeln |
| height | int | Originalhöhe in Pixeln |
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

## Dateilayout für Bilder

```
data/books/{book_id}/{index}_{width}.webp
```

`width` ist 480, 1080 oder 1920. Das Original wird nicht aufbewahrt.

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
| GET | /health | keine | `{"status": "ok"}` inkl. Datenbankprüfung |
| GET | /invite/{token} | gültiger Sitzungstoken | Leseansicht; Sitzung, Buch und Rolle holt sie über `GET /api/invite` |
| GET | /media/books/{book_id}/{index}_{width}.webp | owner oder Sitzungstoken für das Buch dieser Sitzung | Bildauslieferung |
| WS | /ws/{session_id} | Token als Query-Parameter `token` | Synchronisation |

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

Ein Sitzungstoken steht im Header `Authorization: Bearer …`. Ausnahmen sind `GET /invite/{token}` (im Pfad) und
der WebSocket (Query-Parameter `token`).
Zugriffe mit Sitzungstoken filtern über die `owner_id` der Sitzung.

Obergrenzen: 60 Seiten je Buch, 15 MB je Bild, 200 MB je Buch.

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
   `not_permitted`, `malformed`.

## Fehlerkonventionen

- Validierungsfehler: 422 mit FastAPI-Standardform.
- Nicht gefunden oder nicht berechtigt: 404, gleicher Antwortkörper.
- Obergrenze überschritten: 413.
- Rate Limit: 429.
