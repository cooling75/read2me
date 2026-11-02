# AP-29 — Nach dem Umblättern oben weiterlesen

**Modell:** günstig · **Hängt ab von:** AP-6, AP-18

## Ziel

In der Ansicht des Vorlesers scrollt nur der Textbereich. Wer eine lange Seite
bis unten gelesen hat und umblättert, landet heute mitten im neuen Text und
muss erst nach oben scrollen. Künftig beginnt jede neue Seite oben.

## Dateien, die entstehen oder sich ändern

- `frontend/src/pages/read.ts`
- `frontend/src/pages/read.test.ts`

## Dateien, die unverändert bleiben

- `frontend/src/styles/read.css`: Der Textbereich scrollt weiter selbst
- `backend/`, `docs/SPEC.md`, `README.md`
- alle übrigen Dateien unter `frontend/`

## Spezifikation

- Der Textbereich ist das `section` mit Klasse `text` in der Ansicht des
  Vorlesers. Zeigt die Ansicht eine andere Seite als zuvor, setzt sie dessen
  `scrollTop` auf 0, nachdem Text und Frage der neuen Seite eingesetzt sind.
- Das gilt für jeden Weg zu einer anderen Seite: „Weiter“, „Zurück“, die
  Pfeiltasten und die Leertaste, ein `state` nach dem Neuverbinden und den
  Wechsel zu einem anderen Buch aus dem Regal.
- Ein `state` mit derselben Seite lässt die Scrollposition, wie sie ist,
  etwa wenn sich nur die Zahl der Verbundenen ändert oder das Regal öffnet
  und schließt. Ebenso `wave`, `point` und `wish`.
- Die Ansicht des Kindes hat keinen Textbereich und bleibt unverändert.
- Kein sanftes Scrollen: Die neue Seite steht sofort oben.

**Tests.** jsdom rechnet kein Layout. Der Test setzt deshalb `scrollTop` am
Textbereich vorher auf einen Wert über 0, etwa über `Object.defineProperty`
mit Getter und Setter, und prüft danach den Wert.

## Akzeptanzkriterien

- [ ] Nach „Weiter“, „Zurück“, Pfeiltaste und Leertaste steht der Textbereich oben
- [ ] Ein `state` mit anderer Seite, etwa nach dem Neuverbinden, setzt ihn nach oben
- [ ] Nach dem Wechsel zu einem anderen Buch steht der Textbereich oben
- [ ] Ein `state` mit derselben Seite, `wave`, `point` und `wish` ändern die Scrollposition nicht
- [ ] Die Ansicht des Kindes verhält sich wie vorher; ihre Tests laufen unverändert
- [ ] Im echten Browser bei 375 Pixeln: eine lange Seite bis unten scrollen, umblättern, der neue Text beginnt oben
- [ ] Alle Befehle aus `CLAUDE.md` sind grün

## Bei Unklarheit

Abbrechen und fragen. Nichts annehmen, nichts erfinden, nichts
außerhalb der genannten Dateien ändern.
