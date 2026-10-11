# AP-14 — Import über einen Link

> **Entfernt am 11. Oktober 2026.** Die drei Bibliotheken haben kein geeignetes
> Material für Kinder. Das Paket bleibt zur Nachvollziehbarkeit stehen; Code,
> Tests und der Abschnitt in `docs/SPEC.md` sind entfernt.

**Modell:** mittel · **Hängt ab von:** AP-15

## Ziel

Ein Buch aus dem Digitalisat einer Bibliothek anlegen: bei der Bibliothek
suchen, Link einfügen, danach weiter wie beim Import aus Fotos. Gedacht für
gemeinfreie Werke. read2me liefert keine Bücher mit und hat keine eigene Suche.

## Dateien, die entstehen oder sich ändern

- `frontend/src/lib/iiif.ts` (neu): Link erkennen, Manifest lesen,
  Bildadressen bilden
- `frontend/src/lib/iiif.test.ts` (neu)
- `frontend/src/pages/import.ts`
- `frontend/src/pages/import.test.ts`
- `frontend/src/styles/import.css`
- `README.md` (Einleitung und Abschnitt „Bedienen“)

## Dateien, die unverändert bleiben

- `backend/`: Der Server ruft nichts ab, es gibt keinen neuen Endpunkt
- `frontend/src/lib/api.ts`, `frontend/src/lib/crop.ts`, `frontend/src/lib/pdf.ts`
- `frontend/src/pages/read.ts`, `frontend/src/pages/book.ts`
- `frontend/package.json`, `frontend/package-lock.json`: keine neue
  Abhängigkeit

## Spezifikation

Quellen, Linkformen, Manifest-Adressen, Bildadressen und Regeln stehen in
`docs/SPEC.md`, Abschnitte „Import über einen Link“ und „Lange Werke“. Alle
drei Quellen erlauben den Abruf von Manifest und Bildern aus dem Browser
(CORS); geprüft am 9. Oktober 2026.

AP-15 hat die Bereichsauswahl für lange Werke schon für PDFs gebaut. Dieses
Paket nutzt sie mit, statt eine zweite zu bauen.

**`lib/iiif.ts`.** Reine Funktionen, ohne DOM:

- Link prüfen und in die Manifest-Adresse übersetzen. Über `new URL(…)`
  parsen und Protokoll, Benutzer, Port und Host einzeln prüfen, nie über
  Textvergleiche auf der ganzen Adresse.
- Manifest nach Presentation API 2 (`sequences[0].canvases`) und 3 (`items`)
  in eine Liste von Seiten übersetzen: Bildadresse und Breite. Image API 3
  erkennt man am Typ `ImageService3` oder am Kontext
  `http://iiif.io/api/image/3/context.json`, sonst gilt Image API 2.
- Titel, Rechte und Hinweis als reinen Text herausziehen. Sprachabhängige
  Werte (`{"de": [...], "en": [...]}` in Version 3, Listen mit `@language` in
  Version 2): Deutsch, sonst Englisch, sonst der erste Wert.

**Importseite.** Neben Fotos und PDF ein dritter Weg „Aus einer Bibliothek“:

- Drei Knöpfe, die die Startseiten der Bibliotheken in einem neuen Tab öffnen
  (Adressen in der SPEC). Darunter ein Feld „Link zum Buch“ und ein Knopf
  „Laden“, dazu der Hinweis: „Nur gemeinfreie Werke. Die Bibliothek nennt die
  Rechte; sie stehen hier, sobald das Buch geladen ist.“ Ein abgelehnter Link
  zeigt, welche Bibliotheken read2me kennt.
- Nach dem Laden: Titel vorbelegt, wenn das Titelfeld leer ist; Rechte und
  Hinweis aus dem Manifest; die Zahl der Seiten; bei Bedarf der Bereich „Seiten
  von … bis …“; ein Knopf „Übernehmen“.
- „Übernehmen“ lädt die Seiten nacheinander mit sichtbarem Fortschritt, macht
  aus jeder ein `File` und übergibt alle zusammen in der Reihenfolge des Werks
  an `addFiles`. Ab da gilt der Ablauf von AP-3 unverändert; Einband und
  Leerseiten entfernt man im Editor.
- Texte aus dem Manifest werden nur über `textContent` gesetzt, nie über
  `innerHTML`.

**Tests.** Mit selbst geschriebenen, kleinen Manifesten für Version 2 und 3,
keine Kopien echter Manifeste. `fetch` wird ersetzt; kein Test geht ins Netz.

**Von Hand, zusätzlich zu den Tests.** Je ein gemeinfreies Buch aus allen drei
Quellen importieren und eine Sitzung damit öffnen.

**README.** In der Einleitung statt „Ihr fotografiert eure eigenen Bücher …
keine Inhalte von Dritten“ etwa: Ihr bringt eure Bücher selbst mit, als Fotos,
PDF oder über den Link auf das Digitalisat einer Bibliothek; read2me liefert
keine Bücher mit und hat keinen Katalog. Unter „Bedienen“ ein Absatz „Buch aus
einer Bibliothek“ mit den drei Quellen und dem Hinweis auf gemeinfreie Werke.
Die Bilder lädt der Browser direkt bei der Bibliothek.

## Akzeptanzkriterien

- [ ] Die drei Linkformen und die Manifest-Adressen aus `docs/SPEC.md` werden erkannt, auch mit `?page=…`, weiteren Pfadteilen und Anker
- [ ] Abgelehnt werden `http`, andere Hosts, Hosts mit passendem Anfang oder Ende (`archive.org.example.net`, `fakearchive.org`), Benutzer oder Port in der Adresse und eine `{id}` aus Punkten
- [ ] Manifeste nach Version 2 und 3 ergeben Seitenliste, Titel, Rechte und Bildadressen; die Bildbreite entscheidet zwischen `1920,` und `full` beziehungsweise `max`
- [ ] Ein `label` oder `attribution` mit HTML erscheint als Text, es entsteht kein Element daraus
- [ ] Ein Werk, das in den Editor passt, wird ganz übernommen; bei einem längeren gilt der Bereich, und mehr Seiten, als im Editor Platz haben, lassen sich nicht wählen
- [ ] Übernommene Seiten stehen im Editor in der Reihenfolge des Werks; Zuschneiden, Drehen, Entfernen und Hochladen funktionieren wie bei Fotos
- [ ] Jeder Abruf nutzt `credentials: "omit"` und `referrerPolicy: "no-referrer"`; kein Abruf geht an den Server von read2me
- [ ] Die Knöpfe zu den Bibliotheken öffnen einen neuen Tab mit `rel="noopener noreferrer"`
- [ ] Eine Seite, die nicht lädt, zu groß ist oder kein Bild ist, wird übersprungen und gemeldet; die übrigen kommen an
- [ ] Die Seite ist bei 375 Pixeln Breite ohne horizontales Scrollen bedienbar

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
