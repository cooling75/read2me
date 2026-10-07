# AP-5 — Einladungslinks

**Modell:** stark · **Hängt ab von:** AP-1, AP-2

## Ziel

Sitzungen anlegen und Einladungslinks erzeugen, die ohne Konto funktionieren und nach vier Stunden verfallen.

## Dateien, die entstehen oder sich ändern

- `backend/app/invites.py`
- `backend/app/api/sessions.py`
- `backend/app/main.py`
- `backend/app/config.py`
- `backend/app/auth.py`
- `backend/app/api/books.py`
- `backend/tests/test_invites.py`

## Dateien, die unverändert bleiben

- `backend/app/sync.py`
- `frontend/`

## Spezifikation

`POST /api/sessions` legt eine Sitzung an und erzeugt zwei Token: einen für
die Rolle `reader`, einen für `listener`. Zurück kommt
`{"session_id", "reader_url", "invite_url"}`, wobei `invite_url` der Link für
das Kind ist.

Alle Datenbankzugriffe laufen über die Funktionen aus `repository.py` (AP-1).

Token: 32 Byte aus `secrets.token_urlsafe`. Gespeichert wird ausschließlich
`sha256(token)`. Der Klartext erscheint nur in der Antwort auf diesen einen
Aufruf.

`invites.py` bietet eine Prüffunktion: Token rein, Sitzung und Rolle oder einer
der Fehlercodes `invalid_token`, `expired_token`, `session_closed` raus. Jede
Stelle, die einen Sitzungstoken annimmt, nutzt sie; AP-4 nutzt sie auch für den
WebSocket. Über HTTP wird jeder dieser Fehler zu 404.

`GET /invite/{token}` prüft den Token und liefert die Leseansicht, also die
`index.html` des gebauten Frontends. Ungültig, abgelaufen oder zu geschlossener
Sitzung gehörend: 404.

`GET /api/invite` mit dem Sitzungstoken im Header `Authorization: Bearer …`
liefert `{"session_id", "book_id", "role"}`. Damit wählt die Leseansicht
zwischen Vorleser und Kind und verbindet sich mit `/ws/{session_id}`.
Ungültig, abgelaufen oder zu geschlossener Sitzung gehörend: 404.

Gültigkeit standardmäßig 4 Stunden, konfigurierbar über `INVITE_TTL_HOURS`.

`POST /api/sessions/{session_id}/close` setzt `status` auf `closed` und
`closed_at`; danach werden alle Token dieser Sitzung abgewiesen. Das Schließen
steckt in einer Funktion in `invites.py`, die auch `DELETE /api/books/{book_id}`
nutzt: Vor dem Löschen schließt es alle offenen Sitzungen dieses Buchs.
Sitzungen, Einladungen und Ereignisse bleiben als Datensätze stehen.
Verbundene WebSocket-Clients trennt erst AP-4, das sich an diese Funktion
hängt.

Auch `GET /api/books/{book_id}` und die Bildauslieferung unter `/media/...`
akzeptieren einen gültigen Sitzungstoken im Header `Authorization: Bearer …`,
aber nur für das Buch dieser Sitzung. Alle anderen Endpunkte unter `/api`
außer `GET /api/invite` bleiben dem Owner vorbehalten.

## Akzeptanzkriterien

- [ ] Ein abgelaufener Token wird mit 404 abgewiesen
- [ ] Der Klartext-Token erscheint in keinem Logeintrag — ein Test durchsucht die Logausgabe
- [ ] Ein Token für Sitzung A funktioniert nicht für Sitzung B
- [ ] Ein Sitzungstoken erlaubt `GET /api/books/{book_id}` und `/media` nur für das Buch dieser Sitzung, sonst 404
- [ ] Ein Sitzungstoken öffnet außer `GET /api/invite` und `GET /api/books/{book_id}` keinen Endpunkt unter `/api`, auch nicht `DELETE /api/books/{book_id}`: 404
- [ ] `GET /api/invite` liefert für den Vorleser-Token die Rolle `reader`, für den Kind-Token `listener`
- [ ] Nach dem Schließen wird jeder Token dieser Sitzung abgewiesen
- [ ] Nach `DELETE /api/books/{book_id}` sind alle Sitzungen dieses Buchs geschlossen

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
