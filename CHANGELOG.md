# Änderungen

Was sich mit jeder Version von read2me ändert, die neueste oben. Innerhalb
einer Hauptversion genügt für ein Update das neue Image (siehe „Aktualisieren“
im [README](README.md)). Die Zeile „Beim Update zu tun“ sagt, ob darüber
hinaus etwas nötig ist.

## 1.3.1 – 27. Dezember 2026

- Seiten-Upload: Die Anmeldung wird geprüft, bevor der Server die hochgeladenen
  Dateien einliest. Der bereits vorhandene Fix ist damit auch im veröffentlichten
  Image enthalten.
- Der Server startet nicht mehr, wenn `OWNER_TOKEN` noch den Platzhalter
  `ERSETZEN-DURCH-EIGENEN-ZUFALLSWERT` aus der Beispielkonfiguration enthält.

**Beim Update zu tun:** nichts bei bereits eingerichteten Instanzen. Wer noch
den Beispiel-Platzhalter als `OWNER_TOKEN` verwendet, muss ihn vor dem Start
durch einen eigenen Zufallswert ersetzen.

## 1.3.0 – 14. November 2026

- Bücher sichern: Auf der Startseite lädt „Alle Bücher sichern“ eine ZIP-Datei
  mit allen Büchern samt Texten und Fragen herunter, auf der Buchseite „Buch
  exportieren“ ein einzelnes. „Sicherung einspielen“ legt die Bücher daraus
  neu an, auch in einer anderen Instanz; auf Wunsch ersetzt es die
  vorhandenen.
- PDF-Import: „Nur die Bilder zeigen“ für Vorlesegeschichten. Das Kind sieht
  nur die Illustrationen, groß; Seiten ohne Illustration zeigen das vorige
  Bild weiter. Der Text bleibt beim Vorleser.
- Vorlesen: Nach dem Umblättern beginnt der Text wieder oben.
- Die Startseite zeigt die laufende Version und weist auf eine neuere hin.
  Dafür fragt der Browser höchstens einmal am Tag bei GitHub nach; dabei sieht
  GitHub die Adresse der Instanz. Solange das Repo privat ist, erscheint kein
  Hinweis.

**Beim Update zu tun:** nichts.

## 1.2.0 – 1. November 2026

- PDF-Import: read2me schlägt den Titel vor, meist die größte Schrift auf der
  ersten Seite, sonst den Titel aus dem PDF oder den Dateinamen. Ein schon
  getippter Titel bleibt.
- Buchseite: „Kopfzeilen entfernen“ findet Zeilen, die auf mehreren Seiten am
  Anfang oder Ende gleich sind, etwa den Buchtitel mit Seitenzahl, und
  entfernt sie nach Rückfrage.
- Buchseite: Die Mitmach-Frage ist freiwillig. Ohne Frage steht dort nur der
  Knopf „+ Mitmach-Frage“.
- Das Image ist rund 76 MB kleiner, weil das Bauwerkzeug `uv` nicht mehr
  darin steckt.
- Der Server nimmt über WebSocket nur noch Nachrichten bis 4096 Byte an. Die
  App schickt nie größere.
- Intern: Ein Durchlauf gegen das fertige Image läuft jetzt bei jedem Push in
  der CI und prüft dabei auch, dass keine Geheimnisse in den Logs stehen.

**Beim Update zu tun:** nichts.

## 1.1.1 – 12. Oktober 2026

- Behoben: Seit 1.1.0 legte sich auf der Startseite die Bücherliste über
  alles. Kopf, „Abmelden“ und die laufende Sitzung waren verdeckt; „Sitzung
  starten“ legte die Sitzung an, ihre Links blieben aber unsichtbar. Ursache
  war ein Stil des neuen Bücherregals, der auch die Startseite traf.

**Beim Update zu tun:** nichts. Eine Sitzung, die unter 1.1.0 unsichtbar
gestartet wurde, erscheint danach als „Laufende Sitzung“; „Sitzung beenden“
schließt sie, wenn sie nicht gebraucht wird.

## 1.1.0 – 12. Oktober 2026

- Bücherregal in der laufenden Sitzung: „Bücherregal“ oder, auf der letzten
  Seite, „Nächstes Buch aussuchen“ öffnet bei beiden das Regal. Das Kind tippt
  auf sein Wunschbuch, wer vorliest, öffnet es. Die Links bleiben dieselben.
- Damit das Regal funktioniert, kann ein Sitzungslink jetzt alle Bücher lesen,
  solange die Sitzung läuft, nicht mehr nur das eine.
- Importseite: ein Hinweis, wie man die Seiten am besten fotografiert und dass
  read2me den Text erkennen kann, dazu Links zu zwei Seiten mit kostenlosen
  Bilderbüchern als PDF (bilingual-picturebooks.org, einfachvorlesen.de).
- Entfernt: der Import über einen Link aus Online-Bibliotheken. Dort gab es
  kaum Material für Kinder. Schon importierte Bücher bleiben.
- Gefahrlose Updates: Vor jeder Änderung der Datenbank legt read2me eine Kopie
  an; der Rückweg steht in `docs/betrieb.md`. Das Image gibt es jetzt auch
  unter der Hauptversion, also `ghcr.io/cooling75/read2me:1`.
- Ein Favicon: ein aufgeschlagenes Buch.

**Beim Update zu tun:** nichts. Wer künftige Updates ohne neue Nummer in
`.env` bekommen möchte, trägt `READ2ME_IMAGE=ghcr.io/cooling75/read2me:1` ein.

## 1.0.0 – 10. Oktober 2026

- Bilderbücher aus Fotos importieren: zuschneiden, drehen, entfernen und
  sortieren.
- Bücher aus einem PDF oder über einen Link aus einer Online-Bibliothek
  importieren, auf Wunsch nur einen Teil der Seiten.
- Je Seite ein Vorlesetext und eine Mitmach-Frage; den Text kann read2me aus
  dem Foto erkennen.
- Gemeinsam vorlesen mit zwei Links, einer für das Kind und einer zum
  Vorlesen, mit Zeigen und Herz.
- Sichern und Zurückspielen mit `scripts/backup.sh` und `scripts/restore.sh`.

**Beim Update zu tun:** nichts, erstes Release.
