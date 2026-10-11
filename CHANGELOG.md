# Änderungen

Was sich mit jeder Version von read2me ändert, die neueste oben. Innerhalb
einer Hauptversion genügt für ein Update das neue Image (siehe „Aktualisieren“
im [README](README.md)). Die Zeile „Beim Update zu tun“ sagt, ob darüber
hinaus etwas nötig ist.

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
