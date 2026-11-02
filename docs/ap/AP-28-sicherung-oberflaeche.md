# AP-28 — Sicherung der Bücher: Oberfläche

**Modell:** mittel · **Hängt ab von:** AP-27, AP-25, AP-26

## Ziel

Die Knöpfe zu AP-27. Auf der Startseite sichert der Owner alle Bücher mit
einem Tippen und spielt eine Sicherung wieder ein. Auf der Buchseite
exportiert er ein einzelnes Buch, etwa um es mit einer anderen Familie zu
teilen.

## Dateien, die entstehen oder sich ändern

- `frontend/src/lib/api.ts`: Einspielen
- `frontend/src/pages/home.ts`, `frontend/src/pages/home.test.ts`
- `frontend/src/pages/book.ts`, `frontend/src/pages/book.test.ts`
- `frontend/src/styles/home.css`: nur neue Regeln unter der Klasse `backup`
- `README.md`: Abschnitt „Bedienen“ und der Absatz „Sichern“

## Dateien, die unverändert bleiben

- `backend/`: Die Endpunkte hat AP-27 gebaut
- `frontend/src/pages/read.ts`, `frontend/src/pages/import.ts`
- `frontend/src/styles/read.css`, `frontend/src/styles/import.css`
- `frontend/package.json`, `frontend/package-lock.json`

## Spezifikation

Verbindlich ist in `docs/SPEC.md` der Abschnitt „Sicherung der Bücher“ samt
den Zeilen der drei Endpunkte. Die Anmeldung läuft über das Owner-Cookie wie
bei allen Seiten des Owners.

**Startseite.** Nach der Anmeldung unter der Buchliste, vor der Version aus
AP-26, ein Abschnitt `section` mit Klasse `backup` und der Überschrift
„Sicherung“:

- Ein Link „Alle Bücher sichern“ mit Klasse `btn` auf `/api/export`, mit
  Attribut `download`. Der Browser lädt die Datei selbst herunter; die Seite
  liest sie nicht.
- Ein Dateifeld „Sicherung einspielen“ (`accept=".zip,application/zip"`), eine
  Checkbox „Vorhandene Bücher ersetzen“ (nicht gewählt) und ein Knopf
  „Einspielen“, gesperrt, solange keine Datei gewählt ist.
- Mit gewählter Checkbox fragt die Seite vor dem Hochladen mit
  `window.confirm`: „Alle {n} Bücher werden gelöscht und durch die Sicherung
  ersetzt. Laufende Sitzungen enden. Fortfahren?“, mit der Zahl der Bücher in
  der Liste. Bei „Abbrechen“ geht nichts hinaus.
- Während des Hochladens sind Dateifeld, Checkbox und Knopf gesperrt, und
  „Wird eingespielt …“ steht in einem Feld mit `role="status"`.
- Nach Erfolg lädt die Seite die Buchliste neu und meldet „{k} Bücher
  eingespielt.“ (bei einem: „1 Buch eingespielt.“), mit `replace` dazu
  „{r} vorhandene gelöscht.“. Mit `replace` vergisst die Seite außerdem die
  gemerkte Sitzung (`storeSession(null)`), denn sie ist beendet.
- Fehler: 413 „Die Sicherung ist zu groß.“, 422 „Die Datei ist keine gültige
  Sicherung von read2me.“ mit der Meldung des Servers als Text dahinter,
  sonst „Das Einspielen hat nicht geklappt.“. Dann ist nichts geändert, und
  die Bedienelemente sind wieder frei.

**Buchseite.** In der Werkzeugleiste neben „Zurück zu den Büchern“ ein Link
„Buch exportieren“ mit Klasse `btn` auf `/api/books/{book_id}/export`, mit
`download`.

**`lib/api.ts`.** Eine Funktion für `POST /api/import` mit `FormData`
(Felder `file` und `replace`). Sie liefert die Antwort aus der SPEC oder wirft
`ApiError`. Bei 422 liest sie vorher die Meldung aus dem Body (`detail`, bei
einer Liste die Texte unter `msg`, mit „; “ verbunden) und gibt sie mit:
`ApiError` bekommt dafür ein zweites, optionales Feld `detail`, Standard
leerer Text. Alle übrigen Aufrufe bleiben unverändert.

**Gestaltung.** Bedienelemente mindestens 44 mal 44 Pixel. Die Checkbox
bekommt ihre Regeln unter `.backup` in `home.css`; Regeln aus `import.css`
werden nicht mitbenutzt.

**README.** Unter „Bedienen“ ein Absatz „Bücher sichern“: Was „Alle Bücher
sichern“ und „Buch exportieren“ liefern, wie man einspielt, dass Einspielen
nur ergänzt und „Vorhandene Bücher ersetzen“ vorher alles löscht. Im Absatz
„Sichern“ unter Betrieb ein Satz zum Unterschied: Die ZIP-Datei enthält die
Bücher, `scripts/backup.sh` die ganze Instanz mit Sitzungen.

## Akzeptanzkriterien

- [ ] Die Startseite zeigt nach der Anmeldung den Abschnitt „Sicherung“, die Anmeldeseite nicht
- [ ] „Alle Bücher sichern“ zeigt auf `/api/export` mit `download`; „Buch exportieren“ auf `/api/books/{book_id}/export`
- [ ] „Einspielen“ ist ohne Datei gesperrt; mit Datei schickt es `file` und `replace=false`
- [ ] Mit Checkbox fragt die Seite mit der Zahl der Bücher; bei „Abbrechen“ geht keine Anfrage hinaus, bei „OK“ schickt sie `replace=true`
- [ ] Während des Einspielens sind alle drei Bedienelemente gesperrt und der Status steht da
- [ ] Nach Erfolg ist die Buchliste neu geladen und die Meldung nennt die Zahlen; mit `replace` ist die gemerkte Sitzung vergessen
- [ ] 413, 422 und andere Fehler zeigen ihre Meldung; die Bedienelemente sind danach wieder frei
- [ ] Ein Titel oder eine Meldung mit HTML erscheint als Text
- [ ] Start- und Buchseite sind bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar; im echten Browser lädt „Alle Bücher sichern“ eine Datei herunter, und ein Einspielen dieser Datei legt die Bücher noch einmal an
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
