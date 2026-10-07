# AP-11 — Owner-Bereich

**Modell:** mittel · **Hängt ab von:** AP-5

## Ziel

Die Seiten für den Owner: anmelden, Bücher sehen, eine Sitzung starten und die Links teilen, Texte und Fragen je Seite eintragen.

## Dateien, die entstehen oder sich ändern

- `frontend/src/pages/home.ts`
- `frontend/src/pages/book.ts`
- `frontend/src/lib/api.ts`
- `frontend/src/styles/home.css`
- `frontend/src/pages/home.test.ts`
- `frontend/src/pages/book.test.ts`
- `frontend/src/main.ts`

## Dateien, die unverändert bleiben

- `backend/`
- `frontend/src/pages/import.ts`
- `frontend/src/pages/read.ts`

## Spezifikation

Adressen nach `docs/SPEC.md`, Abschnitt Frontend-Adressen: Startseite unter
`/`, Texte und Fragen unter `/#/books/{book_id}`. Beide Seiten exportieren
`mount(root: HTMLElement): void` und werden in `main.ts` eingetragen.

AP-11 ist das erste Frontend-Paket nach AP-0: Es macht `main.ts` zur Weiche
nach der Adresse und legt `lib/api.ts` an. AP-3 und AP-6 tragen später nur
ihre Seiten ein und erweitern `api.ts` bei Bedarf.

Anmeldung: Antwortet `GET /api/books` mit 404, zeigt die Startseite nur ein
Eingabefeld für den Owner-Token und meldet über `POST /api/login` an. Das
Cookie setzt der Server; das Frontend speichert den Token nirgends. Ein Knopf
„Abmelden“ ruft `POST /api/logout`.

Damit Browser und Passwort-Manager den Token speichern und wieder einfügen:
Das Eingabefeld ist ein Passwortfeld (`type="password"`,
`autocomplete="current-password"`) in einem `<form>` mit Absende-Knopf.
Daneben steht ein unsichtbares Feld mit `autocomplete="username"` und dem
festen Wert `read2me`, weil Passwort-Manager einen Eintrag ohne Benutzernamen
oft nicht anlegen.

Startseite:

- Buchliste aus `GET /api/books`. Titelbild ist das erste Bild des Buchs
  (`/media/books/{book_id}/0_480.webp`) als einfaches `<img>`, das Cookie
  reicht. Bücher ohne Seiten zeigen einen Platzhalter.
- Je Buch: „Sitzung starten“, „Texte bearbeiten“ (führt zu
  `/#/books/{book_id}`) und „Löschen“ mit Rückfrage.
- Ein Weg zu `/#/import` (die Seite selbst baut AP-3).
- „Sitzung starten“ ruft `POST /api/sessions` und zeigt danach zwei Links:
  `invite_url` für das Kind und `reader_url` zum Vorlesen. Geteilt wird über
  `navigator.share`, wo vorhanden, sonst durch Kopieren in die Zwischenablage.
  `reader_url` lässt sich auch direkt öffnen.
- Die Token kommen nur in dieser einen Antwort. Die Seite merkt sich
  `session_id`, `reader_url` und `invite_url` in `sessionStorage` und zeigt sie
  nach dem Neuladen wieder an. Gemerkt wird höchstens eine Sitzung; solange
  eine gemerkt ist, zeigt die Seite deren Links statt „Sitzung starten“.
- „Sitzung beenden“ ruft `POST /api/sessions/{session_id}/close` und löscht
  den Eintrag aus `sessionStorage`.

Texte und Fragen (`/#/books/{book_id}`): je Seite das Bild in 480 Pixeln
Breite und zwei Felder, Vorlesetext und Mitmach-Frage. Gespeichert wird über
`PATCH /api/pages/{page_id}`; ein leeres Feld wird als `null` gespeichert.

Gestaltung nach dem Prototyp (`docs/prototyp-vorlage.html`, Startseite):
Farbwelt und Aufteilung übernehmen, Inhalte nicht. Bedienelemente mindestens
44 mal 44 Pixel, keine Hover-abhängige Funktion.

## Akzeptanzkriterien

- [ ] Ohne Anmeldung zeigt `/` nur das Anmeldefeld; nach richtigem Token erscheint die Buchliste, nach falschem eine Fehlermeldung
- [ ] Das Anmeldefeld hat `type="password"` und `autocomplete="current-password"` und steht in einem `<form>` mit Absende-Knopf und einem Feld mit `autocomplete="username"`
- [ ] Nach der Anmeldung steht der Owner-Token weder in `localStorage` noch in `sessionStorage` noch in `document.cookie`
- [ ] „Sitzung starten“ zeigt `invite_url` und `reader_url`; nach Neuladen des Tabs sind beide noch da
- [ ] Nach „Sitzung beenden“ sind die Links verschwunden und die Sitzung ist geschlossen
- [ ] Ein geänderter Vorlesetext ist nach Neuladen von `/#/books/{book_id}` noch da; ein geleertes Feld wird als `null` gespeichert
- [ ] Beide Seiten sind bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
