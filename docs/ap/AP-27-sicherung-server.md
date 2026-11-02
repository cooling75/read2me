# AP-27 — Sicherung der Bücher: Server

**Modell:** stark · **Hängt ab von:** AP-2, AP-8, AP-26

## Ziel

Der Owner soll seine Bücher ohne Zugang zum Server sichern und wieder
einspielen können, auch in eine andere Instanz. Dieses Paket baut die drei
Endpunkte; die Knöpfe folgen in AP-28. Das Einspielen nimmt eine fremde Datei
entgegen und legt daraus Bücher an. Deshalb steht die Prüfung des Archivs im
Mittelpunkt.

## Dateien, die entstehen oder sich ändern

- `backend/app/archive.py` (neu): Archiv schreiben, lesen und prüfen
- `backend/app/api/books.py`: die drei Endpunkte
- `backend/app/limits.py`: Grenze für den Body von `POST /api/import`
- `backend/app/repository.py`: nur falls ein Lesen oder Löschen fehlt, das
  `owner_id` filtert
- `backend/app/logging.py`: nur die Felder des Eintrags `import` in `FIELDS`
- `backend/tests/test_archive.py` (neu)
- `backend/tests/test_limits.py`: die neue Grenze

## Dateien, die unverändert bleiben

- `backend/app/models.py`, `backend/alembic/`: keine Migration
- `backend/app/images.py`: `render_page` wird benutzt, nicht geändert
- `frontend/`: Die Knöpfe baut AP-28
- `scripts/backup.sh`, `scripts/restore.sh`: Sie sichern weiter die ganze
  Instanz
- `backend/pyproject.toml`: `zipfile` und `tempfile` gehören zu Python

## Spezifikation

Verbindlich sind in `docs/SPEC.md` die Zeilen der drei Endpunkte in
„HTTP-Endpunkte“ und „Antwortformate“, die Grenze des Bodys und der Abschnitt
„Sicherung der Bücher“: Format 1, Herunterladen, Einspielen mit allen
Grenzen, alles oder nichts, `replace` und der Logeintrag.

**Herunterladen.**

- `read2me.json` nennt `version` aus `Settings.version` (AP-26) und
  `exported_at` in UTC mit `Z`.
- Das Archiv wird in eine temporäre Datei geschrieben und als Datei
  ausgeliefert. Sie wird nach dem Senden gelöscht, auch bei abgebrochener
  Verbindung.
- Jede Abfrage filtert nach `owner_id`. Ein fremdes Buch ergibt 404, nie 403.

**Einspielen.**

- Der Upload landet in einer temporären Datei. Das Archiv wird mit `zipfile`
  gelesen, nie mit `extractall` oder unter den Namen aus dem Archiv
  ausgepackt.
- Jeder Eintrag wird mit einer Obergrenze gelesen: so viel wie erlaubt plus
  ein Byte. Ist es mehr, gilt 413. Die Größenangaben im Archiv zählen nicht.
- Erst wird alles gelesen und geprüft, auch jedes Bild über
  `images.render_page`. Danach werden Bücher und Dateien geschrieben. Geht
  dabei etwas schief, werden die schon angelegten Bücher samt Verzeichnissen
  wieder entfernt.
- Die Meldung bei 422 und 413 nennt die Nummer des Buchs und, wo es passt, die
  Seite, aber keinen Titel und keinen Namen aus dem Archiv. Für 422 gilt das
  Format von FastAPI wie bei den anderen Endpunkten.
- Mit `replace=true` werden erst nach erfolgreichem Anlegen die vorherigen
  Bücher gelöscht, über denselben Weg wie `DELETE /api/books/{book_id}`, damit
  ihre Sitzungen enden. Ein anderer Wert als `true` oder `false` ergibt 422.
- Das Einspielen hält `_write_lock` aus `api/books.py` vom Lesen bis zum
  Löschen.

**Speicher.** Ein Buch hat höchstens 60 Bilder zu 15 MiB, die Umrechnung
läuft Bild für Bild. Alle umgerechneten Seiten eines großen Archivs auf
einmal im Speicher zu halten, ist nicht verlangt. Die Reihenfolge „erst
prüfen, dann schreiben“ darf je Buch gelten, solange am Ende alles oder
nichts bleibt.

## Akzeptanzkriterien

- [ ] `GET /api/export` liefert ein ZIP im Format 1 mit allen Büchern, auch einem ohne Seiten; Bilder sind byte-gleich mit `{index}_1920.webp` und `ZIP_STORED`
- [ ] `GET /api/books/{book_id}/export` liefert ein Buch; Dateiname nach SPEC, auch für einen Titel mit Umlauten, `/`, `"` und Zeilenumbruch
- [ ] Ohne Anmeldung, mit Sitzungstoken und für ein Buch eines anderen Owners ergeben beide Exporte 404
- [ ] Ein exportiertes Archiv eingespielt ergibt dieselben Titel, Seitenzahlen, Maße, Vorlesetexte und Mitmach-Fragen in derselben Reihenfolge, mit neuen Kennungen
- [ ] Ohne `replace` bleiben vorhandene Bücher; mit `replace=true` sind danach nur die eingespielten da, `removed` stimmt, und eine Sitzung eines gelöschten Buchs ist geschlossen
- [ ] Kein ZIP, fehlende oder falsche `read2me.json`, `format` 2, kein Buch, ungültiger Titel, mehr als 60 Seiten, ein fehlendes oder unlesbares Bild und falsche Typen bei `text` oder `question` ergeben 422
- [ ] Ein Eintrag über seiner Grenze ergibt 413, auch wenn das Archiv eine kleinere Größe angibt (Zip-Bombe), ebenso mehr als 500 Bücher und ein Body über 2 GiB
- [ ] Nach jedem abgewiesenen Einspielen sind Bücher und Verzeichnisse unverändert, auch mit `replace=true`, und auch wenn erst das letzte Buch ungültig ist
- [ ] Einträge wie `../x`, `/etc/x`, `__MACOSX/…` und `books/01/book.json` werden ignoriert und erzeugen keine Datei außerhalb der Buchverzeichnisse
- [ ] Ein Archiv eines anderen Owners lässt sich einspielen; die Bücher gehören danach dem eingeloggten Owner
- [ ] Der Logeintrag `import` nennt nur die drei Zahlen; kein Logeintrag enthält einen Titel, einen Namen aus dem Archiv oder ein Token
- [ ] Temporäre Dateien sind nach Export und Import entfernt, auch nach einem Fehler
- [ ] Alle Befehle aus `CLAUDE.md` sind grün, auch die Betriebstests mit `READ2ME_DOCKER_TESTS=1`

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
