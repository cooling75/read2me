# AP-25 — Mitmach-Frage nur bei Bedarf

**Modell:** günstig · **Hängt ab von:** AP-11, AP-23

## Ziel

Auf der Buchseite steht heute unter jeder Seite ein Feld für die Mitmach-Frage.
Die meisten Seiten brauchen keine. Künftig zeigt eine Seite ohne Frage statt
des Felds einen kleinen Knopf „+ Mitmach-Frage“, der das Feld öffnet. Seiten mit
Frage sehen aus wie bisher. Datenmodell, Speichern und Leseansicht bleiben, wie
sie sind: Die Frage war dort schon immer optional.

## Dateien, die entstehen oder sich ändern

- `frontend/src/pages/book.ts`
- `frontend/src/pages/book.test.ts`
- `README.md`: Abschnitt „Bedienen“, Absatz „Texte und Fragen“

## Dateien, die unverändert bleiben

- `backend/`, `docs/SPEC.md`: kein neuer Endpunkt, kein neues Feld
- `frontend/src/lib/`: `updatePage` reicht
- `frontend/src/styles/`: Der Knopf nutzt die vorhandenen Klassen `actions`
  und `btn`
- `frontend/src/pages/read.ts`: Die Leseansicht zeigt „Mitmachen“ schon nur bei
  einer Frage
- `frontend/package.json`, `frontend/package-lock.json`

## Spezifikation

Maßgeblich ist die gespeicherte Frage der Seite, wie sie `GET /api/books/{book_id}`
oder das letzte Speichern geliefert hat.

**Seite mit Frage** (`question` ist nicht `null`): unverändert. Beschriftung
„Mitmach-Frage, Seite {n}“ und Feld sind sichtbar, es gibt keinen Knopf.

**Seite ohne Frage** (`question` ist `null`):

- Beschriftung und Feld stehen weiter im Formular, aber mit `hidden`. An ihrer
  Stelle steht in einem `div` mit Klasse `actions` der Knopf „+ Mitmach-Frage“,
  `type="button"`, Klasse `btn`, mit
  `aria-label="Mitmach-Frage zu Seite {n} hinzufügen"`.
- Ein Tippen auf den Knopf zeigt Beschriftung und Feld, blendet den Knopf aus
  und setzt den Fokus ins Feld. Es geht keine Anfrage an den Server.

**Speichern.** Unverändert: „Speichern“ schickt beide Felder, ein leeres Feld
als `null`. Ein ausgeblendetes Feld ist leer und schickt damit `null`.

**Nach dem Speichern** bleibt sichtbar, was sichtbar war, auch ein geöffnetes,
leer gespeichertes Feld. Erst beim nächsten Laden der Seite steht dort wieder
der Knopf. So springt nichts weg, während jemand noch tippt.

**Sammelläufe.** „Alle leeren Seiten erkennen“ (AP-13) und „Kopfzeilen
entfernen“ (AP-23) speichern die gespeicherte Frage unverändert mit. An Feld
und Knopf ändern sie nichts.

**README.** Im Absatz „Texte und Fragen“: Die Mitmach-Frage ist freiwillig;
„+ Mitmach-Frage“ unter dem Vorlesetext öffnet das Feld.

## Akzeptanzkriterien

- [ ] Eine Seite mit Frage zeigt Beschriftung und Feld mit der Frage, ohne Knopf
- [ ] Eine Seite ohne Frage zeigt den Knopf; Beschriftung und Feld sind `hidden`, die Beschriftung gehört weiter per `for` zum Feld
- [ ] Ein Tippen auf den Knopf zeigt Feld und Beschriftung, blendet den Knopf aus, setzt den Fokus ins Feld und schickt keine Anfrage
- [ ] Speichern ohne geöffnetes Feld schickt den Vorlesetext und `question: null`
- [ ] Eine nach dem Öffnen eingetragene Frage wird gespeichert; nach dem Neuladen zeigt die Seite das Feld mit der Frage
- [ ] Ein geleertes Feld wird als `null` gespeichert, bleibt bis zum Neuladen sichtbar und zeigt danach wieder den Knopf
- [ ] „Alle leeren Seiten erkennen“ und „Kopfzeilen entfernen“ ändern an Feld und Knopf nichts
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar; der Knopf ist mindestens 44 mal 44 Pixel groß
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
