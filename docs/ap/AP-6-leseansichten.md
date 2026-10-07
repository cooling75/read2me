# AP-6 — Leseansichten

**Modell:** mittel · **Hängt ab von:** AP-4, AP-5

## Ziel

Die beiden Ansichten, um die es geht: Vorleser mit Text und Blätterknöpfen, Kind bildschirmfüllend ohne Bedienelemente.

## Dateien, die entstehen oder sich ändern

- `frontend/src/pages/read.ts`
- `frontend/src/lib/ws.ts`
- `frontend/src/lib/preload.ts`
- `frontend/src/styles/read.css`
- `frontend/src/pages/read.test.ts`
- `frontend/src/main.ts`

## Dateien, die unverändert bleiben

- `backend/`
- `frontend/src/pages/import.ts`

## Spezifikation

Zwei Ansichten aus einer Datei, unterschieden durch die Rolle im Token.

Die Leseansicht liegt unter `/invite/{token}` (`docs/SPEC.md`,
Frontend-Adressen). `pages/read.ts` exportiert `mount(root: HTMLElement): void`
und wird in `main.ts` eingetragen. Wählt `main.ts` die Seite noch nicht nach
der Adresse aus, baut dieses Paket die Weiche.

Die Ansicht liest den Token aus der Adresse `/invite/{token}` und holt sich
über `GET /api/invite` (Token im Header) `session_id`, `book_id` und Rolle.
Dann verbindet sie sich mit `/ws/{session_id}` und schickt den Token als erste
Nachricht in `join`, nie in der URL.

Vorleser: Bild oben, Vorlesetext groß darunter, Mitmach-Frage abgesetzt,
Blätterknöpfe unten, Seitenzähler. Pfeiltasten und Leertaste blättern. Ein Tipp
aufs Bild sendet `point` mit Anteilen.

Kind: Bild bildschirmfüllend, keine Bedienelemente außer Beenden. Ein Tipp
sendet `wave`. Ein empfangenes `point` leuchtet an der Stelle auf.

Vor dem Start wird das gesamte Buch in der zur Bildschirmbreite passenden
Auflösung geladen, mit Fortschrittsanzeige. Erst danach ist Blättern möglich.
Beim Wechsel wird nur zwischen bereits geladenen Bildern umgeschaltet, nie
nachgeladen.

Bilder werden per `fetch()` mit dem Sitzungstoken im Header
`Authorization: Bearer …` geladen und über Blob-URLs angezeigt. Ein `<img>` mit
der Bildadresse direkt geht nicht, weil `/media` den Sitzungstoken nur im
Header annimmt. Seitenzahl, Texte und Fragen kommen aus
`GET /api/books/{book_id}` mit demselben Header.

Verbindungsabbruch: ein dezenter Hinweis am Rand, das aktuelle Bild bleibt
stehen. Automatische Wiederverbindung mit wachsendem Abstand, höchstens alle
10 Sekunden.

Nach einem `error` mit `invalid_token`, `expired_token` oder `session_closed`
und nach einem `bye` verbindet sich die Ansicht nicht neu, sondern zeigt einen
Endbildschirm (Sync-Regel 8).

Der bestehende Prototyp liegt als gestalterische Vorlage bei — Farbwelt und
Aufteilung übernehmen, Inhalte nicht.

## Akzeptanzkriterien

- [ ] Bei gedrosselter Verbindung erscheint ein Ladefortschritt, danach ist jeder Seitenwechsel ohne Nachladen sofort
- [ ] Die Kind-Ansicht enthält kein Bedienelement außer Beenden
- [ ] Bei getrennter Verbindung bleibt das Bild stehen und ein Hinweis erscheint
- [ ] Nach Wiederverbindung zeigt die Ansicht ohne Zutun die aktuelle Seite
- [ ] Nach `bye` mit `session_closed` erscheint der Endbildschirm, und es folgt kein neuer Verbindungsversuch

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
