# AP-5 — Einladungslinks

**Modell:** stark · **Hängt ab von:** AP-1

## Ziel

Sitzungen anlegen und Einladungslinks erzeugen, die ohne Konto funktionieren und nach vier Stunden verfallen.

## Dateien, die entstehen oder sich ändern

- `backend/app/invites.py`
- `backend/app/api/sessions.py`
- `backend/app/main.py`
- `backend/app/config.py`
- `backend/tests/test_invites.py`

## Dateien, die unverändert bleiben

- `backend/app/sync.py`
- `backend/app/api/books.py`
- `frontend/`

## Spezifikation

`POST /api/sessions` legt eine Sitzung an und erzeugt zwei Token: einen für
die Rolle `reader`, einen für `listener`. Zurück kommt
`{"session_id", "reader_url", "invite_url"}`, wobei `invite_url` der Link für
das Kind ist.

Token: 32 Byte aus `secrets.token_urlsafe`. Gespeichert wird ausschließlich
`sha256(token)`. Der Klartext erscheint nur in der Antwort auf diesen einen
Aufruf.

`GET /invite/{token}` prüft den Token und liefert die Leseansicht mit der im
Token hinterlegten Rolle. Ungültig, abgelaufen oder zu geschlossener Sitzung
gehörend: 404.

Gültigkeit standardmäßig 4 Stunden, konfigurierbar über `INVITE_TTL_HOURS`.

`POST /api/sessions/{session_id}/close` setzt `status` auf `closed`; danach
werden alle Token dieser Sitzung abgewiesen und verbundene Clients erhalten
`{"type": "bye", "reason": "session_closed"}`.

Auch die Bildauslieferung unter `/media/...` akzeptiert einen gültigen
Sitzungstoken, aber nur für das Buch dieser Sitzung.

## Akzeptanzkriterien

- [ ] Ein abgelaufener Token wird mit 404 abgewiesen
- [ ] Der Klartext-Token erscheint in keinem Logeintrag — ein Test durchsucht die Logausgabe
- [ ] Ein Token für Sitzung A funktioniert nicht für Sitzung B
- [ ] Ein Sitzungstoken erlaubt `/media` nur für das Buch dieser Sitzung, sonst 404
- [ ] Nach dem Schließen wird jeder Token dieser Sitzung abgewiesen

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
