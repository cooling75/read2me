# AP-8 — Betriebsminimum

**Modell:** mittel · **Hängt ab von:** AP-4, AP-7

## Ziel

Das Nötigste, damit die Instanz öffentlich stehen kann, ohne dass es unangenehm wird.

## Dateien, die entstehen oder sich ändern

- `backend/app/logging.py`
- `backend/app/limits.py`
- `backend/app/main.py`
- `backend/tests/test_limits.py`

## Dateien, die unverändert bleiben

- `backend/app/sync.py`
- `backend/app/api/`
- `frontend/`

## Spezifikation

Strukturierte Logs als JSON-Zeilen mit Zeitstempel, Ereignis und
Sitzungskennung. Niemals Token, Dateinamen von Nutzerbildern, Buchtitel oder
IP-Adressen.

Rate Limits im Speicher, je Client-IP: 10 Sitzungserstellungen je Minute,
60 Bilduploads je Minute, 20 WebSocket-Verbindungsaufbauten je Minute,
10 Anmeldeversuche (`POST /api/login`) je Minute.
Überschreitung: 429 beziehungsweise Ablehnung des Verbindungsaufbaus.

Grenze für den Body einer Anfrage nach `docs/SPEC.md`: 50 MiB bei
`POST /api/books/{book_id}/pages`, sonst 1 MiB. Eine Middleware in
`limits.py` zählt die tatsächlich gelesenen Bytes, verlässt sich also nicht
auf `Content-Length`, und bricht beim Überschreiten mit 413 ab, ohne den Rest
zu lesen. Sie greift vor der Anmeldeprüfung, weil FastAPI den Body schon
vorher einliest.

Die Client-IP ist `request.client.host`. Hinter dem Proxy setzt Uvicorn sie
bereits aus `X-Forwarded-For` (AP-7). Dieses Paket wertet den Header nicht
selbst aus — sonst könnte jeder Client sich eine beliebige Adresse geben.

`GET /health` prüft zusätzlich eine triviale Datenbankabfrage und den Zugriff
auf `DATA_DIR`. Im Fehlerfall antwortet es mit 503 und `{"status": "error"}`,
ohne Details wie Pfade oder Fehlermeldungen.

## Akzeptanzkriterien

- [ ] Elf Sitzungserstellungen in einer Minute von derselben IP führen zu einer 429-Antwort
- [ ] Elf Anmeldeversuche in einer Minute von derselben IP führen zu einer 429-Antwort
- [ ] Ein Test durchsucht die Logausgabe eines vollständigen Ablaufs auf Token, Buchtitel und IP-Adressen und findet nichts
- [ ] `/health` meldet einen Fehler, wenn `DATA_DIR` nicht beschreibbar ist
- [ ] Kein Code in diesem Paket liest `X-Forwarded-For` direkt
- [ ] Ein Upload über 50 MiB ohne Anmeldung wird mit 413 abgebrochen, und der Server liest dabei nicht mehr als die Grenze plus einen Lesepuffer
- [ ] Eine andere Anfrage mit mehr als 1 MiB Body wird mit 413 abgewiesen, auch ohne `Content-Length`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
