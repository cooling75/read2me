# read2me

Gemeinsam ein Bilderbuch anschauen, während einer vorliest — auf zwei Geräten,
über beliebige Entfernung. Der Ton läuft über ein normales Telefonat.

Ein Familienwerkzeug für den Eigenbetrieb. Die Bücher sind eigene Fotos eigener
Bücher; es gibt keinen Katalog und keine Inhalte von Dritten.

## Stand

Noch nichts gebaut. Dieses Repo enthält die Spezifikation und die
Arbeitspakete. Die erste Instanz entsteht unter
`https://vorlesen.example.org`.

## Loslegen

```
git init
git add . && git commit -m "Spezifikation und Arbeitspakete"
git checkout -b ap-0-geruest
claude
```

In der Sitzung:

```
Lies docs/SPEC.md und docs/ap/AP-0-geruest.md und arbeite AP-0 ab.
Bei Unklarheit: abbrechen und fragen.
```

## Wegweiser

| Datei | Inhalt |
| --- | --- |
| `CLAUDE.md` | Projektregeln, gelten in jeder Sitzung |
| `docs/SPEC.md` | Datenmodell, Endpunkte, Sync-Protokoll — verbindlich |
| `docs/arbeitsweise.md` | Modellwahl, Prüfliste, Umgang mit Fehlschlägen |
| `docs/ap/` | die Arbeitspakete |

## Reihenfolge

```
AP-0 ──┬── AP-1 ──┬── AP-2 ──┬── AP-3 ── AP-11
       │          │          └── AP-5
       │          └── AP-4 ──┬── AP-6
       │                     └── AP-9
       └── AP-7 ── AP-10
```

AP-6 braucht AP-4 und AP-5. AP-8 braucht AP-2, AP-5 und AP-7.
AP-11 braucht AP-3 und AP-5.
AP-10 ist optional und nur für Instanzen ohne eigenen Reverse Proxy.
