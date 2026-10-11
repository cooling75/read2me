# AP-17 — Bücherregal: Server und Protokoll

**Modell:** stark · **Hängt ab von:** AP-4, AP-5, AP-9

## Ziel

In einer laufenden Sitzung ein weiteres Buch öffnen, ohne neue Links. Meist
wollen Kinder mehrere Geschichten hören. Wer vorliest, öffnet das Regal, das
Kind darf sich ein Buch wünschen, wer vorliest öffnet es. Dieses Paket baut
die Server-Seite; die Leseansichten folgen in AP-18.

## Dateien, die entstehen oder sich ändern

- `backend/app/auth.py`: Sitzungstoken dürfen jedes Buch des Owners der
  Sitzung lesen
- `backend/app/api/books.py`: Endpunkt `GET /api/shelf`
- `backend/app/repository.py`: Bücher für das Regal, Buch der Sitzung wechseln
- `backend/app/rooms.py`: Regal-Zustand, Buchwechsel, Wünsche
- `backend/app/sync.py`: neue Nachrichten prüfen und verteilen
- `backend/app/events.py`: Ereignisart `book_change`, falls die Arten dort
  aufgezählt sind
- `backend/tests/test_shelf.py` (neu)
- `backend/tests/test_sync.py`, `backend/tests/test_books.py`: anpassen, wo
  bisher „nur das Buch der Sitzung“ geprüft wird

## Dateien, die unverändert bleiben

- `backend/app/models.py`, `backend/alembic/`: keine Migration
- `frontend/`: Die Leseansichten baut AP-18
- `scripts/report.py`: Die Auswertung zählt nur die Arten, die sie kennt

## Spezifikation

Verbindlich sind in `docs/SPEC.md` die Tabellen `session` und `event`, die
Endpunkte `GET /api/shelf`, `GET /api/books/{book_id}` und `/media/…` samt dem
Absatz zu Sitzungstoken sowie im Sync-Protokoll die neuen Nachrichten und die
Regeln 16 bis 21.

**Zugriff.** `require_book_access` gibt für einen gültigen Sitzungstoken die
`owner_id` der Sitzung zurück, statt das Buch mit dem der Sitzung zu
vergleichen. Die Abfragen filtern danach wie bisher nach `owner_id`. Ein Buch
eines anderen Owners ergibt also 404. Gültig heißt wie bisher: nicht
abgelaufen, Sitzung offen.

**Regal.** `GET /api/shelf` liefert mit Sitzungstoken alle Bücher des Owners
der Sitzung mit mindestens einer Seite, im Format und in der Reihenfolge von
`GET /api/books`. Ein Owner-Token ist kein Sitzungstoken: 404.

**Raum.**

- Der Raum kennt zusätzlich, ob das Regal offen ist. Buch und Seitenzahl
  wechseln mit `open`.
- `state` trägt immer `shelf`.
- Wer bei offenem Regal beitritt, bekommt `"shelf": true`.
- Ein Neustart des Servers schließt das Regal; die Sitzung zeigt dann das
  zuletzt geöffnete Buch.
- `open` prüft das Buch über die Datenbank (Owner der Sitzung, mindestens eine
  Seite). Beim Wechsel werden `book_id` und `current_page = 0` sofort
  gespeichert und ein ausstehendes Speichern der alten Seite verworfen, damit
  es die neue nicht überschreibt.
- `wish` prüft dasselbe wie `open` und zusätzlich, dass das Regal offen ist.

**Prüfung der Nachrichten.**

- Streng wie bisher nach Regel 13: genau die Felder aus der SPEC, `book_id`
  als Zeichenkette.
- Eine unberechtigte Nachricht eines Zuhörers (`shelf`, `open`) wird nach
  Regel 1 verworfen und als Logeintrag festgehalten, ohne Inhalt.
- Titel kommen nie ins Log, und die neuen Logeinträge enthalten keine `book_id`.

## Akzeptanzkriterien

- [ ] Mit Sitzungstoken liefern `GET /api/books/{book_id}` und `/media/…` jedes Buch des Owners der Sitzung; ein Buch eines anderen Owners, ein abgelaufener und ein geschlossener Token ergeben 404
- [ ] `GET /api/shelf` liefert mit Sitzungstoken alle Bücher mit Seiten, ohne leere, sortiert wie `GET /api/books`; ohne Token und mit Owner-Token 404
- [ ] `shelf` vom Vorleser schickt `state` mit `"shelf": true` an alle; ein späterer `join` bekommt `"shelf": true`
- [ ] `shelf` und `open` eines Zuhörers werden verworfen und geloggt; die Verbindung bleibt, der Zustand ändert sich nicht
- [ ] `open` mit einem anderen Buch schickt `state` mit neuem `book_id`, Seite 0 und `"shelf": false` an alle; Sitzung in der Datenbank und `GET /api/invite` zeigen sofort das neue Buch; ein Ereignis `book_change` entsteht
- [ ] Ein ausstehendes Speichern der alten Seite überschreibt nach einem Buchwechsel nicht die Seite des neuen Buchs
- [ ] `open` mit dem aktuellen Buch schließt nur das Regal; die Seite bleibt
- [ ] `open` und `wish` mit fremdem, unbekanntem oder leerem Buch, mit falschem Typ oder zusätzlichen Feldern ergeben `malformed`; Zustand und Verbindung bleiben
- [ ] `wish` bei offenem Regal geht an alle, den Absender eingeschlossen, und kommt nicht in die Tabelle `event`; bei geschlossenem Regal `malformed`
- [ ] Bei offenem Regal sind `turn` und `point` `malformed`, `wave` geht weiter; nach einem Buchwechsel gilt Regel 9 für das neue Buch
- [ ] Nach einem Neustart des Servers bei offenem Regal bekommt ein `join` das zuletzt geöffnete Buch mit `"shelf": false`
- [ ] Kein Logeintrag enthält einen Titel oder ein Token; die neuen Logeinträge dieses Pakets enthalten auch keine `book_id`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
