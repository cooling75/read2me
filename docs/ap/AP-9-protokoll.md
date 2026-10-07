# AP-9 — Ereignisprotokoll

**Modell:** mittel · **Hängt ab von:** AP-4

## Ziel

Die wenigen Zahlen, an denen sich nach einigen Abenden ablesen lässt, ob das Ding benutzt wird.

## Dateien, die entstehen oder sich ändern

- `backend/app/events.py`
- `backend/app/sync.py`
- `backend/app/rooms.py`
- `scripts/report.py`
- `backend/tests/test_events.py`

## Dateien, die unverändert bleiben

- `backend/app/api/`
- `frontend/`

## Spezifikation

Ereignisse `session_start`, `page_turn`, `session_end` und `disconnect` in
die Tabelle `event` schreiben, wie in `docs/SPEC.md` beschrieben; dort steht
auch, wann welche Art entsteht. Nur Sitzungskennung, Art und Zeitpunkt — keine
Inhalte, keine Namen, keine IP-Adressen, kein externer Dienst.

`scripts/report.py` gibt je Sitzung eine Zeile aus: Datum, Dauer in Minuten,
Anzahl Seitenwechsel, Anzahl Trennungen. Die Dauer reicht vom ersten
`session_start` bis zum letzten `session_end` der Sitzung. Am Ende eine Zusammenfassung über
alle Sitzungen: Anzahl Abende, mittlere Dauer, mittlere Seitenzahl.

Das Schreiben der Ereignisse darf den Sync nicht bremsen: gepuffert und in
Stapeln geschrieben, nicht je Ereignis einzeln. Geschrieben und gelesen wird
über die Funktionen aus `repository.py` (AP-1). `session_start` und
`session_end` entstehen in `rooms.py`, wo Räume angelegt werden und verfallen.

## Akzeptanzkriterien

- [ ] Nach einem simulierten Vorleseabend gibt `report.py` Dauer, Seitenwechsel und Trennungen korrekt aus
- [ ] Die Tabelle `event` enthält nach einem vollständigen Ablauf keine Inhalte und keine Namen
- [ ] Bei 100 Seitenwechseln in schneller Folge bleibt die Zustellzeit unter 100 ms

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
