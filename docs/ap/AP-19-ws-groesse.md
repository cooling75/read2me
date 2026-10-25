# AP-19 — Größe von WebSocket-Nachrichten

**Modell:** günstig · **Hängt ab von:** AP-4, AP-7

## Ziel

Uvicorn nimmt WebSocket-Nachrichten bis 16 MiB an, das Sync-Protokoll kennt nur
Nachrichten mit wenigen Dutzend Byte. Jede Verbindung kann den Server also
große Nachrichten lesen und als JSON prüfen lassen, bevor die strenge Prüfung
aus Regel 13 sie verwirft. Künftig beendet Uvicorn eine Verbindung, sobald eine
Nachricht größer als 4096 Byte ist, und die Anwendung sieht sie nie.

## Dateien, die entstehen oder sich ändern

- `Dockerfile`: nur die Zeile `CMD`
- `scripts/tests/test_deploy.py`

## Dateien, die unverändert bleiben

- `backend/`: Die Anwendung prüft weiter nach Regel 13; die Grenze liegt davor
- `frontend/`: Die Leseansicht schickt nie eine so große Nachricht
- `docker-compose.yml`, `.env.example`: keine neue Variable, der Wert steht fest
  im Image
- `docs/SPEC.md`: Regel 15 nennt die Ausnahme schon

## Spezifikation

Verbindlich ist `docs/SPEC.md`, „Sync-Protokoll“, Regel 15: Der Server
schließt Verbindungen mit Code 1000, außer bei einer Nachricht über 4096 Byte.
Die beendet Uvicorn mit 1009 („frame exceeds limit of 4096 bytes“), geprüft am
25. Oktober 2026 mit Uvicorn 0.54.0 und websockets 17.2.

**Dockerfile.** In der Zeile `CMD` kommt `--ws-max-size 4096` direkt nach
`--ws-ping-interval 20`. Sonst bleibt die Zeile, wie sie ist.

Die größte Nachricht eines Clients ist `join` mit dem Sitzungstoken, weit unter
100 Byte. 4096 lässt viel Abstand für längere Token und Kennungen. Nach einem
1009 verbindet sich die Leseansicht wieder (Regel 15, keine Nachricht davor);
das betrifft nur einen Client, der sich nicht an das Protokoll hält.

**Tests in `scripts/tests/test_deploy.py`.**

- `test_dockerfile_cmd_runs_uvicorn_with_proxy_ws_and_no_access_log` und
  `test_uvicorn_runs_with_the_image_flags` prüfen zusätzlich
  `--ws-max-size 4096`.
- Ein neuer Test in `DockerRuntimeTests` öffnet im Container zwei Verbindungen
  zu `ws://127.0.0.1:8000/ws/unbekannt`. Er läuft wie `HEALTH_CHECK` über
  `compose exec -T read2me python -c …`, mit `websockets` aus der Umgebung der
  Anwendung. Auf dem Host bleibt es bei der Standardbibliothek.
  1. Ein `join`, das als UTF-8 genau 4096 Byte lang ist: Der Server antwortet
     mit `{"type": "error", "code": "invalid_token"}` und schließt mit 1000.
  2. Ein `join` mit 4097 Byte: keine Antwort, der Server schließt mit 1009.

## Akzeptanzkriterien

- [ ] Die Zeile `CMD` im `Dockerfile` enthält `--ws-max-size 4096`; der statische Test prüft das
- [ ] Im laufenden Container läuft Uvicorn mit `--ws-max-size 4096`
- [ ] Eine Nachricht mit genau 4096 Byte erreicht die Anwendung: Antwort `invalid_token`, Code 1000
- [ ] Eine Nachricht mit 4097 Byte beendet die Verbindung ohne Antwort mit Code 1009
- [ ] Alle Befehle aus `CLAUDE.md` sind grün, auch die Betriebstests mit `READ2ME_DOCKER_TESTS=1`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
