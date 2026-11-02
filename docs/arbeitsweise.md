# Arbeitsweise mit Claude Code

## Ein Paket, ein Durchlauf

Für jedes Paket ein eigener Branch und eine eigene Claude-Code-Sitzung. Keine
zwei Pakete in einer Sitzung — der Kontext vermischt sich, und das Modell fängt
an, in fremden Dateien aufzuräumen.

```
git checkout -b ap-2-import-backend
claude
```

Dann in der Sitzung:

```
Lies docs/SPEC.md und docs/ap/AP-2-import-backend.md und arbeite AP-2 ab.
Halte dich an CLAUDE.md. Bei Unklarheit: abbrechen und fragen.
Ist die Prüfliste aus CLAUDE.md durch, committe auf dem Branch des Pakets.
```

`CLAUDE.md` wird automatisch mitgelesen, muss also nicht erwähnt werden — der
Hinweis kostet aber nichts und hilft schwächeren Modellen.

Die letzte Zeile braucht es: Claude Code committet nur, wenn man es darum
bittet. Ohne sie endete die Sitzung von AP-20 mit fertigem, aber nicht
committetem Code.

## Modellwahl je Paket

| Paket | Modell | Grund |
| --- | --- | --- |
| AP-0, AP-7, AP-10, AP-12, AP-19, AP-20, AP-21, AP-25, AP-29 | günstig | feste Spezifikation, gerader Code |
| AP-1 | mittel | Datenschicht mit dem `owner_id`-Filter für alle Folgepakete |
| AP-3, AP-6, AP-11, AP-18, AP-23 | mittel | Oberflächen, viele kleine Entscheidungen |
| AP-14, AP-15, AP-24, AP-30 | mittel | Oberflächen mit fremden Eingaben: Links, Manifeste, PDFs |
| AP-8, AP-9 | mittel | Eingriffe quer durch laufenden Code: Middleware, Puffer, Nebenläufigkeit |
| AP-13 | mittel | Endpunkt mit externem Programm, Oberfläche, Image und CI |
| AP-26 | mittel | Image, Release-Kette, Server und der einzige Abruf nach außen |
| AP-28 | mittel | Oberfläche mit Upload, Rückfrage und Fehlern |
| AP-22 | mittel | Test gegen einen echten Container, Prüfung der Logs, CI |
| AP-2, AP-4, AP-5 | stark | Protokoll und Sicherheitsgrenzen |
| AP-16 | stark | Datenbank beim Start, Release-Pipeline; ein Fehler kostet Daten |
| AP-17 | stark | Sync-Protokoll und Zugriff mit Sitzungstoken |
| AP-27 | stark | fremde ZIP-Dateien, alles oder nichts, Löschen beim Ersetzen |

Umschalten mit `/model` in der laufenden Sitzung.

## Was vor dem Merge geprüft wird

Die Prüfliste steht in `CLAUDE.md` unter „Vor dem Commit“, damit jede Sitzung
sie automatisch kennt. Die Sitzung geht sie vor dem Commit selbst durch; vor
dem Merge gehst du sie noch einmal durch.

Punkt 5 ist der, den günstigere Modelle am häufigsten vergessen.

## Stand festhalten

Der Stand aller Pakete steht in der Tabelle in `docs/entwicklung.md`. Kein
Paket nennt diese Datei in seiner Dateiliste, also wird die Tabelle außerhalb
der Pakete gepflegt: beim Anlegen des Branches auf „in Arbeit“, nach dem Merge
auf „erledigt“ mit dem Commit des Pakets. Das `README.md` ist die Anleitung
für Benutzer und enthält keinen Entwicklungsstand.

## Wenn ein Paket schiefgeht

Nicht nachbessern lassen, sondern verwerfen und neu ansetzen:

```
git checkout . && git clean -fd
```

Ein Modell, das sich einmal verrannt hat, verrennt sich beim Reparieren
zuverlässig weiter. Ein zweiter Anlauf mit geschärfter Paketbeschreibung ist
billiger als eine Rettung.

## Reihenfolge

AP-0 und AP-1 selbst prüfen — sie legen die Form fest, an der sich alle
weiteren Pakete orientieren. Danach AP-2. Von dort laufen der Betrieb (AP-7,
dann AP-12) und AP-5 parallel. Nach AP-5 laufen der Sync (AP-4, dann AP-9)
und das Frontend (AP-11, AP-3, AP-6) parallel; AP-6 braucht zusätzlich AP-4.
AP-8 sobald AP-4 und AP-7 stehen. AP-10 nur, wenn eine Instanz ohne eigenen
Reverse Proxy gebraucht wird.

AP-13 (Texterkennung), AP-15 (Import aus einem PDF) und AP-14 (Import über
einen Link) kamen später dazu. AP-13 und AP-15 hängen nur von erledigten
Paketen ab und können parallel laufen. AP-14 folgt nach AP-15, weil beide die
Importseite ändern und AP-14 die Bereichsauswahl von AP-15 mitnutzt. Alle drei
ändern `README.md` in verschiedenen Abschnitten; wer als Zweiter fertig wird,
braucht vor dem Merge ein Rebase.

AP-16 (gefahrlose Updates) und AP-17 (Bücherregal, Server) berühren
verschiedene Dateien und können parallel laufen. AP-18 (Bücherregal in den
Leseansichten) folgt nach AP-17.

AP-19 bis AP-23 kamen nach dem Release `v1.1.1` aus der Liste
„Zurückgestellt“ in `docs/entwicklung.md`. Sie hängen nur von erledigten
Paketen ab. AP-19 und AP-20 ändern dieselben Dateien, ebenso AP-21 und AP-23;
diese Paare nacheinander oder mit Rebase vor dem Merge. AP-22 läuft parallel
zu allen.

AP-24 (Titel aus dem PDF) und AP-25 (Mitmach-Frage nur bei Bedarf) kamen
am 31. Oktober 2026 dazu. AP-24 läuft parallel zu den übrigen; AP-25 ändert
`frontend/src/pages/book.ts` und folgt nach AP-23.

AP-26 (Version anzeigen und auf neue hinweisen) kam am 1. November 2026 dazu
und hängt nur von erledigten Paketen ab.

AP-27 und AP-28 (Sicherung der Bücher) kamen am 2. November 2026 dazu. AP-28
folgt nach AP-27, wie AP-18 nach AP-17.
