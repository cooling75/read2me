# AP-4 — Sync-Server

**Modell:** stark · **Hängt ab von:** AP-5

## Ziel

Der WebSocket-Endpunkt, der beide Geräte auf derselben Seite hält — inklusive Rollenprüfung und unsichtbarer Wiederverbindung.

## Dateien, die entstehen oder sich ändern

- `backend/app/sync.py`
- `backend/app/rooms.py`
- `backend/app/main.py`
- `backend/app/invites.py`
- `backend/tests/test_sync.py`

## Dateien, die unverändert bleiben

- `backend/app/api/books.py`
- `backend/app/images.py`
- `frontend/`

## Spezifikation

`WS /ws/{session_id}`. Nachrichten und Regeln exakt nach `docs/SPEC.md`,
keine zusätzlichen Typen und keine zusätzlichen Felder. Alle
Datenbankzugriffe laufen über die Funktionen aus `repository.py` (AP-1).

Der Sitzungstoken kommt nur in der `join`-Nachricht (Sync-Regeln 7 und 8).
Geprüft wird er mit der Prüffunktion aus `invites.py` (AP-5). Gehört der Token
zu einer anderen Sitzung als `session_id`, gilt er als `invalid_token`.

Das Schließen einer Sitzung (AP-5, auch beim Löschen des Buchs) trennt auch
die verbundenen Clients: Sie erhalten
`{"type": "bye", "reason": "session_closed"}`, danach schließt der Server die
Verbindungen und den Raum. Diese Anbindung an die Schließen-Funktion in
`invites.py` baut dieses Paket.

`rooms.py` hält je Sitzung einen Raum im Speicher: aktuelle Seite, verbundene
Clients mit ihrer Rolle. Ein Raum entsteht beim ersten `join` und verfällt
60 Sekunden nach dem letzten Verlassen.

Nach `join` erhält der Client sofort `state`. Jede Zustandsänderung geht an
alle Clients des Raums, den Absender eingeschlossen.

`turn` und `point` nur von der Rolle `reader`. Eine Nachricht von einer anderen
Rolle wird verworfen und als Logeintrag festgehalten (Ereignis,
Sitzungskennung, Rolle; kein Inhalt, kein Token; nicht in der Tabelle
`event`). Die Verbindung bleibt bestehen — kein Schließen, keine Fehlermeldung
an den Absender.

Die aktuelle Seite wird höchstens alle 5 Sekunden in die Datenbank
geschrieben, und einmal beim Schließen des Raums.

Ungültige JSON-Nachrichten beantwortet der Server mit
`{"type": "error", "code": "malformed"}` und hält die Verbindung.

## Akzeptanzkriterien

- [ ] Zwei verbundene Clients: ein `turn` des Vorlesers erreicht den Zuhörer lokal in unter 100 ms
- [ ] Ein `turn` vom Zuhörer ändert den Zustand nicht und schließt die Verbindung nicht
- [ ] Trennen und erneutes `join` liefert sofort die aktuelle Seite
- [ ] Bei 30 Seitenwechseln in 10 Sekunden erfolgen höchstens 3 Datenbankschreibvorgänge
- [ ] Ein Raum ohne Clients ist nach 60 Sekunden aus dem Speicher verschwunden
- [ ] Nach dem Schließen der Sitzung erhalten verbundene Clients `bye` mit `session_closed`, und ihre Verbindung wird geschlossen
- [ ] Ohne `join` innerhalb von 10 Sekunden schließt der Server die Verbindung
- [ ] Ein `turn` außerhalb des Buchs wird mit `malformed` beantwortet und ändert den Zustand nicht

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
