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
```

`CLAUDE.md` wird automatisch mitgelesen, muss also nicht erwähnt werden — der
Hinweis kostet aber nichts und hilft schwächeren Modellen.

## Modellwahl je Paket

| Paket | Modell | Grund |
| --- | --- | --- |
| AP-0, AP-1, AP-7, AP-10, AP-12 | günstig | feste Spezifikation, gerader Code |
| AP-3, AP-6, AP-11 | mittel | Oberflächen, viele kleine Entscheidungen |
| AP-8, AP-9 | mittel | Eingriffe quer durch laufenden Code: Middleware, Puffer, Nebenläufigkeit |
| AP-2, AP-4, AP-5 | stark | Protokoll und Sicherheitsgrenzen |

Umschalten mit `/model` in der laufenden Sitzung.

## Was vor dem Merge geprüft wird

1. Laufen alle Akzeptanzkriterien als Tests?
2. Wurden nur die im Paket genannten Dateien angefasst? `git diff --stat` zeigt
   das in einer Zeile.
3. Wurde eine Abhängigkeit hinzugefügt? `git diff` auf `pyproject.toml` und
   `package.json`.
4. Steht irgendwo ein Token, ein Dateiname eines Nutzerbilds oder eine
   IP-Adresse in einem Log-Aufruf?
5. Filtert jede neue Abfrage nach `owner_id`?

Punkt 5 ist der, den günstigere Modelle am häufigsten vergessen.

## Stand festhalten

Der Stand aller Pakete steht in der Tabelle im `README.md`. Kein Paket nennt
das README in seiner Dateiliste, also wird die Tabelle außerhalb der Pakete
gepflegt: beim Anlegen des Branches auf „in Arbeit“, nach dem Merge auf
„erledigt“ mit dem Commit des Pakets.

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
weiteren Pakete orientieren. Danach laufen AP-2 und AP-7 parallel. Auf AP-2
folgen AP-3 und AP-5, auf AP-5 folgt AP-4. AP-8 sobald AP-2, AP-5 und AP-7
stehen, AP-9 sobald AP-4 steht, AP-12 sobald AP-7 steht. AP-6 und AP-11
zuletzt. AP-10 nur, wenn eine Instanz ohne eigenen Reverse Proxy gebraucht
wird.
