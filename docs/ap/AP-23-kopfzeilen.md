# AP-23 — Kopfzeilen entfernen

**Modell:** mittel · **Hängt ab von:** AP-13

## Ziel

In Büchern mit Kopfzeilen steht auf jeder Seite der Titel des Buchs oder der
Geschichte, oft mit Seitenzahl. Die Texterkennung übernimmt ihn in jeden
Vorlesetext. Tesseract sieht immer nur eine Seite und kann solche
Wiederholungen nicht erkennen. Künftig sucht ein Knopf auf der Buchseite in den
gespeicherten Texten aller Seiten nach Zeilen, die am Anfang oder Ende vieler
Seiten wiederkehren. Erst nach einer Rückfrage entfernt er sie. Der Server und
die Spezifikation bleiben unverändert.

## Dateien, die entstehen oder sich ändern

- `frontend/src/lib/headers.ts` (neu): Suche und Entfernen als reine Funktionen
- `frontend/src/lib/headers.test.ts` (neu)
- `frontend/src/pages/book.ts`
- `frontend/src/pages/book.test.ts`
- `README.md`: Abschnitt „Bedienen“, Absatz „Text erkennen lassen“

## Dateien, die unverändert bleiben

- `backend/`: kein neuer Endpunkt, keine neue Regel in der Nachbearbeitung
- `docs/SPEC.md`
- `frontend/src/lib/api.ts`: `updatePage` reicht
- `frontend/src/styles/`: Der Knopf nutzt die vorhandenen Klassen
- `frontend/package.json`, `frontend/package-lock.json`

## Spezifikation

Grundlage sind immer die gespeicherten Vorlesetexte, nicht der Inhalt der
Felder.

**Schlüssel einer Zeile.** Zwei Zeilen gelten als gleich, wenn ihre Schlüssel
gleich sind. Der Schlüssel entsteht so:

1. Am Anfang und am Ende fallen alle Ziffern, Leerzeichen und die Zeichen
   `-`, `–`, `—`, `·`, `|` und `.` weg, bis ein anderes Zeichen kommt.
2. Innerer Leerraum wird zu einem Leerzeichen, alles wird klein geschrieben.

Ist der Schlüssel leer oder länger als 60 Zeichen, ist die Zeile keine
Kopfzeile. So gelten `Der kleine Drache 12`, `13 · Der kleine Drache` und
`DER KLEINE DRACHE` als dieselbe Kopfzeile.

**Suche (`findHeaders`).** Je Seite zählen nur die erste und die letzte nicht
leere Zeile des gespeicherten Texts. Eine Kopfzeile ist ein Schlüssel, der auf
mindestens drei verschiedenen Seiten an einer dieser beiden Stellen steht. Eine
Seite zählt einmal, auch wenn derselbe Schlüssel oben und unten steht. Die
Funktion liefert je Kopfzeile den Schlüssel, die Zeile von ihrem ersten
Vorkommen und die Zahl der Seiten. Sortiert wird nach der Zahl der Seiten
absteigend, bei Gleichstand nach dem ersten Vorkommen.

**Entfernen (`removeHeaders`).** Solange die erste nicht leere Zeile zu einem
der bestätigten Schlüssel passt, fällt sie weg; ebenso die letzte. Alle übrigen
Zeilen bleiben Zeichen für Zeichen, wie sie sind; nur leere Zeilen am Anfang
und am Ende fallen weg. Bleibt nichts übrig, ist das Ergebnis `null`.

**Knopf auf `/#/books/{book_id}`.**

- „Kopfzeilen entfernen“ steht neben „Alle leeren Seiten erkennen“.
- Ohne Fund: „Keine Kopfzeilen gefunden.“
- Sonst fragt die Seite je Kopfzeile in der Reihenfolge der Suche mit
  `window.confirm`, etwa: „„Der kleine Drache“ steht auf 9 Seiten am Anfang
  oder Ende. Überall entfernen?“ Ist keine bestätigt: „Nichts entfernt.“
- Mit mindestens einer bestätigten Kopfzeile ändert der Lauf die Seiten
  nacheinander, nie parallel. Er speichert jede geänderte Seite über
  `PATCH /api/pages/{page_id}`, mit der gespeicherten Mitmach-Frage
  unverändert, und zeigt den gespeicherten Text danach im Feld.
- Seiten, deren Feld vom gespeicherten Text abweicht, fasst der Lauf nicht an.
  Er zählt sie als übersprungen; dort hat jemand gerade etwas getippt.
- Am Ende eine Zusammenfassung, etwa „Auf 9 Seiten entfernt, 1 fehlgeschlagen,
  2 mit ungespeicherten Änderungen übersprungen.“ Teile mit 0 entfallen. Ein
  Fehlschlag bricht den Lauf nicht ab.
- Solange einer der beiden Läufe arbeitet, sind beide Knöpfe gesperrt.

**README.** Im Absatz „Text erkennen lassen“ ein Satz zu „Kopfzeilen
entfernen“: Der Knopf findet Zeilen, die auf mehreren Seiten am Anfang oder
Ende gleich sind, und fragt vor dem Entfernen. Wiederkehrende Reime am
Seitenende sind kein Fehler; dann die Rückfrage verneinen.

## Akzeptanzkriterien

- [ ] `findHeaders` findet eine Zeile, die auf drei Seiten oben oder unten steht, auch mit Seitenzahl davor oder danach und anderer Groß- und Kleinschreibung
- [ ] `findHeaders` meldet nichts bei nur zwei Seiten, bei Zeilen mitten im Text und bei Schlüsseln über 60 Zeichen; eine Seite zählt einmal
- [ ] `removeHeaders` entfernt nur am Anfang und Ende, lässt die übrigen Zeilen unverändert und liefert `null`, wenn nichts übrig bleibt
- [ ] Ohne Bestätigung geht kein `PATCH` hinaus
- [ ] Mit Bestätigung laufen die `PATCH` nacheinander, die Mitmach-Frage bleibt, und die Felder zeigen danach den gespeicherten Text
- [ ] Seiten mit ungespeicherten Änderungen bleiben unberührt und erscheinen in der Zusammenfassung
- [ ] Während eines Laufs sind beide Knöpfe gesperrt
- [ ] `git diff` zeigt keine Änderung unter `backend/` und an `docs/SPEC.md`
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
