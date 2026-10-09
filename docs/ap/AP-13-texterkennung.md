# AP-13 — Texterkennung

**Modell:** mittel · **Hängt ab von:** AP-2, AP-11, AP-12

## Ziel

Den Vorlesetext einer Seite aus dem Foto erkennen. Wer vorliest, liest dann
reinen Text in der Leseansicht statt der abfotografierten Seite. Die Erkennung
macht nur einen Vorschlag; gespeichert wird wie bisher.

## Dateien, die entstehen oder sich ändern

- `backend/app/ocr.py` (neu): Aufruf von Tesseract, Sperre, Zeitlimit,
  Nachbearbeitung
- `backend/app/api/books.py`: Endpunkt `POST /api/pages/{page_id}/ocr`
- `backend/tests/test_ocr.py` (neu)
- `frontend/src/pages/book.ts`
- `frontend/src/lib/api.ts`
- `frontend/src/styles/home.css`
- `frontend/src/pages/book.test.ts`
- `frontend/src/styles/read.css` (nur die Regel für `.story`)
- `frontend/src/pages/read.test.ts`
- `Dockerfile`
- `.github/workflows/ci.yml`
- `README.md` (Abschnitt „Bedienen“)

## Dateien, die unverändert bleiben

- `backend/pyproject.toml`, `backend/uv.lock`: keine neue Python-Abhängigkeit
- `frontend/package.json`, `frontend/package-lock.json`
- `backend/app/models.py`, `backend/alembic/`: keine Migration
- `backend/app/images.py`, `backend/app/logging.py`
- `frontend/src/pages/read.ts`, `frontend/src/pages/import.ts`

## Spezifikation

Endpunkt, Aufruf, Zeitlimit und Nachbearbeitung stehen in `docs/SPEC.md`,
Abschnitt „Texterkennung“. Tesseract ist ein Programm im Image, keine
Python-Abhängigkeit; `CLAUDE.md` führt es im Stack.

**Backend.**

- Die Seite wird über `repo.get_page(db, owner_id, page_id)` geholt; keine
  Seite heißt 404. Nur der Owner, kein Sitzungstoken.
- Das Bild `{index}_1920.webp` liest Pillow und gibt es als PNG im Speicher an
  Tesseract weiter (`subprocess.run` mit Liste, ohne Shell, `input=…`,
  `timeout=60`, `check=True`).
- Eine Sperre (`threading.Lock`) auf Modulebene sorgt dafür, dass höchstens
  eine Erkennung gleichzeitig läuft. Der Endpunkt ist eine normale
  `def`-Funktion und läuft damit im Threadpool.
- Die Nachbearbeitung ist eine eigene reine Funktion, etwa
  `clean_text(raw: str) -> str`, damit sich jede Regel einzeln testen lässt.
- Fehler (`FileNotFoundError`, `subprocess.TimeoutExpired`,
  `subprocess.CalledProcessError`) ergeben 503 mit einem festen Körper ohne
  Details. Geloggt wird `ocr_failed` mit `exc_info=True`; der Formatter gibt
  davon nur die Art des Fehlers aus. Ausgabe und Fehlerausgabe von Tesseract
  kommen nie ins Log, der erkannte Text auch nicht.

**Frontend, `/#/books/{book_id}`.**

- Je Seite unter dem Feld Vorlesetext ein Knopf „Text erkennen“. Steht schon
  Text im Feld, fragt die Seite vorher, ob er ersetzt werden soll. Während der
  Erkennung ist der Knopf gesperrt und zeigt „Erkenne …“. Das Ergebnis steht
  danach im Feld; gespeichert wird erst mit „Speichern“. Leeres Ergebnis:
  „Kein Text gefunden.“ Fehlschlag: „Die Texterkennung hat nicht geklappt.“
- Oben auf der Seite ein Knopf „Alle leeren Seiten erkennen“. Er nimmt die
  Seiten, deren gespeicherter Vorlesetext `null` und deren Feld leer ist,
  nacheinander, nie parallel. Jedes nicht leere Ergebnis wird sofort über
  `PATCH /api/pages/{page_id}` gespeichert, mit der gespeicherten Mitmach-Frage
  unverändert, und erscheint im Feld. Fortschritt: „Seite 3 von 12“. „Abbrechen“
  hält nach der laufenden Seite an. Ein Fehlschlag bricht den Lauf nicht ab;
  am Ende steht eine Zusammenfassung, etwa „10 Seiten erkannt, 1 ohne Text,
  1 fehlgeschlagen.“ Seiten mit Text fasst der Lauf nie an.

**Leseansicht.** `.story` in `read.css` bekommt `white-space: pre-line`. Bisher
verschluckt die Leseansicht Zeilenumbrüche im Vorlesetext; erkannter Text
trennt Absätze mit Zeilenumbrüchen.

**Image.** In der letzten Stufe des `Dockerfile` vor dem Kopieren der
Anwendung: `apt-get install -y --no-install-recommends tesseract-ocr
tesseract-ocr-deu`, danach `/var/lib/apt/lists/*` löschen. Das Image wächst
dadurch um etwa 107 MB.

**CI.** Der Job `backend` installiert vor den Tests `tesseract-ocr` und
`tesseract-ocr-deu` per `apt-get` und setzt für die Tests
`READ2ME_REQUIRE_TESSERACT=1`. Der Job `docker` prüft nach dem Bauen, dass
`tesseract --list-langs` im Image `deu` enthält.

**Test mit echtem Tesseract.** Ein Test erzeugt mit Pillow ein Seitenbild mit
bekanntem deutschem Text in großer Schrift, darunter ein am Zeilenende
getrenntes Wort, legt es als Seite an und ruft den Endpunkt auf. Fehlt
`tesseract` und ist `READ2ME_REQUIRE_TESSERACT` nicht gesetzt, wird nur dieser
Test übersprungen. Ist die Variable gesetzt, schlägt er fehl. Lokal Tesseract
installieren (`sudo apt install tesseract-ocr tesseract-ocr-deu`) oder sich für
diesen einen Test auf die CI verlassen. Alle übrigen Tests ersetzen den Aufruf
von Tesseract.

**README.** Unter „Texte und Fragen“ beide Knöpfe beschreiben, dazu der Tipp:
Fotos senkrecht von oben und das Buch flach gedrückt; gewölbte Stellen erkennt
Tesseract schlecht. Der erkannte Text ist ein Vorschlag zum Korrigieren.

## Akzeptanzkriterien

- [ ] Ein mit Pillow erzeugtes Seitenbild liefert über `POST /api/pages/{page_id}/ocr` die erwarteten Wörter, das getrennte Wort steht zusammengefügt (echtes Tesseract; in der CI nie übersprungen)
- [ ] Jede Regel der Nachbearbeitung aus `docs/SPEC.md` hat einen eigenen Test
- [ ] Unbekannte Seite, Seite eines anderen Owners, ohne Anmeldung und mit Sitzungstoken: 404
- [ ] Nach dem Aufruf sind `text` und `question` der Seite unverändert
- [ ] Zwei gleichzeitige Anfragen laufen nacheinander, nie parallel
- [ ] Zeitlimit, fehlendes Programm und Fehlercode von Tesseract ergeben 503 ohne Details; im Log steht `ocr_failed`
- [ ] Kein Logeintrag enthält den erkannten Text oder die Ausgabe von Tesseract
- [ ] „Text erkennen“ füllt das Feld und speichert nicht; bei vorhandenem Text fragt die Seite vorher
- [ ] „Alle leeren Seiten erkennen“ läuft nacheinander, lässt Seiten mit Text unberührt, behält die Mitmach-Frage und lässt sich abbrechen
- [ ] `.story` hat `white-space: pre-line`
- [ ] Das Image enthält Tesseract mit `deu`; die CI prüft das nach dem Bauen
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
