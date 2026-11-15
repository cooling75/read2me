# Entwicklung

read2me entsteht in Arbeitspaketen, die Claude-Code-Sitzungen nacheinander
abarbeiten. Die Regeln für jede Sitzung stehen in `CLAUDE.md`, die
Arbeitsweise in `docs/arbeitsweise.md`, die verbindliche Spezifikation in
`docs/SPEC.md`. Die Anleitung für Benutzer steht im `README.md`.

## Stand

Welches Paket wie weit ist, steht in dieser Tabelle. Sie wird außerhalb der
Pakete gepflegt (siehe `docs/arbeitsweise.md`).

| Paket | Thema | Status |
| --- | --- | --- |
| [AP-0](ap/AP-0-geruest.md) | Repo-Gerüst | erledigt (`faaaba2`) |
| [AP-1](ap/AP-1-datenmodell.md) | Datenmodell und Migrationen | erledigt (`5bb8e6f`) |
| [AP-2](ap/AP-2-import-backend.md) | Buch-Import im Backend | erledigt (`60cd691`) |
| [AP-3](ap/AP-3-import-frontend.md) | Buch-Import im Frontend | erledigt (`19fa8dd`); offen: 20 Seiten auf dem Telefon in unter fünf Minuten, von dir zu prüfen |
| [AP-4](ap/AP-4-sync.md) | Sync-Server | erledigt (`91ec0b4`) |
| [AP-5](ap/AP-5-einladungen.md) | Einladungslinks | erledigt (`4367b66`) |
| [AP-6](ap/AP-6-leseansichten.md) | Leseansichten | erledigt (`3e1ada7`) |
| [AP-7](ap/AP-7-deployment.md) | Deployment hinter vorhandenem Reverse Proxy | erledigt (`8ed67cb`); auf dem Server offen: HTTPS, WebSocket durch Traefik |
| [AP-8](ap/AP-8-betrieb.md) | Betriebsminimum | erledigt (`c16e632`) |
| [AP-9](ap/AP-9-protokoll.md) | Ereignisprotokoll | erledigt (`4174a78`) |
| [AP-10](ap/AP-10-all-in-one.md) | All-in-One-Betrieb mit Caddy (optional) | erledigt (`6bdaf4d`); 17 Tests gegen einen Stapel mit Caddy und `localhost`, lokal mit `CI=true` grün, auch mit AP-31 zusammen. Gegenprobe: Mit `trusted_proxies` im Caddyfile scheitert der Test zu `X-Forwarded-For`. Offen, von dir zu prüfen: frischer Server mit echter Domain, Zertifikat von Let's Encrypt, Sitzung fünf Minuten ohne Umblättern |
| [AP-11](ap/AP-11-owner-bereich.md) | Owner-Bereich | erledigt (`00e8eee`); 375 Pixel Breite von Hand geprüft |
| [AP-12](ap/AP-12-ci-releases.md) | CI und Releases | erledigt (`5840929`); CI auf GitHub grün, Test-Release `v0.0.1` durchgelaufen und wieder entfernt |
| [AP-13](ap/AP-13-texterkennung.md) | Texterkennung | erledigt (`341f763`); im Container geprüft: Erkennung einer echten Seite, 404 ohne Anmeldung, 503 ohne Tesseract, Logs ohne Text |
| [AP-14](ap/AP-14-import-link.md) | Import über einen Link | erledigt (`e23dfa5`); am 11. Oktober 2026 wieder entfernt, weil die drei Bibliotheken kein geeignetes Material für Kinder haben |
| [AP-15](ap/AP-15-import-pdf.md) | Import aus einem PDF | erledigt (`382f5ae`, Nacharbeit `18a1c8c`); im Chromium geprüft mit einem Bibliotheks-PDF (JPEG 2000, JBIG2, Textebene) |
| [AP-16](ap/AP-16-updates.md) | Gefahrlose Updates | erledigt (`8330164`, Nacharbeit `7a46549`); Update-Test lokal von einem selbst gebauten `v1.0.0` aus grün; auf GitHub mit dem Release `v1.1.0` bestätigt: Anmeldung am privaten Paket, Update-Test, Kette bis zum Release |
| [AP-17](ap/AP-17-regal-server.md) | Bücherregal: Server und Protokoll | erledigt (`f4e30b6`); gegen einen echten Container mit der Vorlage `e2e.py` geprüft, 50 von 50. Die Vorlage ist seit AP-22 der Test `scripts/tests/test_e2e.py` |
| [AP-18](ap/AP-18-regal-ansichten.md) | Bücherregal in den Leseansichten | erledigt (`9a7959a`, Nacharbeit `568df58`); mit Kind und Vorleser in zwei echten Browsern gegen einen Container geprüft, bei 375 Pixeln. Die Nacharbeit behebt die Startseite, über die sich in `v1.1.0` die Bücherliste legte |
| [AP-19](ap/AP-19-ws-groesse.md) | Größe von WebSocket-Nachrichten | erledigt (`3a99965`); im Container geprüft: 4096 Byte erreichen die Anwendung, 4097 Byte enden mit 1009 |
| [AP-20](ap/AP-20-uv-image.md) | `uv` nicht im fertigen Image | erledigt (`90c37e0`); Image 558 statt 634 MB, verglichen mit einem lokal gebauten `v1.1.1`; Update-Test lokal von diesem `v1.1.1` aus grün; auf GitHub bestätigt: Update-Test gegen `:latest` (`v1.1.1`) im Job `deploy` grün (`a116585`) |
| [AP-21](ap/AP-21-dom-hilfe.md) | Gemeinsame DOM-Hilfsfunktion | erledigt (`4ed0ce3`) |
| [AP-22](ap/AP-22-durchlauf-ci.md) | Durchlauf gegen den Container in der CI | erledigt (`e0b1290`); lokal gegen ein Image mit AP-19 und AP-21 grün, Logs ohne Geheimnisse, Container und Volume danach entfernt; auf GitHub im Job `docker` bestätigt (`97c60b1`) |
| [AP-23](ap/AP-23-kopfzeilen.md) | Kopfzeilen entfernen | erledigt (`4aaaa80`); in Chromium gegen einen Container bei 375 Pixeln geprüft: Kopfzeile in drei Schreibweisen gefunden, eine Seite mit getipptem Text übersprungen, Mitmach-Frage blieb |
| [AP-24](ap/AP-24-pdf-titel.md) | Titel aus dem PDF vorschlagen | erledigt (`d4e56b1`); in Chromium gegen einen Container mit zwei PDFs von einfachvorlesen.de und einem ohne Textebene geprüft: größte Schrift, Ersatz des unveränderten Vorschlags, Dateiname, getippter Titel bleibt; kein Abruf an fremde Server |
| [AP-25](ap/AP-25-mitmach-frage.md) | Mitmach-Frage nur bei Bedarf | erledigt (`084de7e`); in Chromium bei 375 Pixeln geprüft: Knopf 44 Pixel hoch, Tippen öffnet das Feld mit Fokus und ohne Anfrage, Frage nach dem Neuladen im Feld |
| [AP-26](ap/AP-26-version.md) | Version anzeigen und auf neue hinweisen | erledigt (`ad079e8`); Sitzung endete vor dem Commit, im Review abgeschlossen. Browsertest bei 375 Pixeln mit nachgestellter Antwort von GitHub (Sitzung); Bundles von `dev` und `1.2.0` und die Antwort von GitHub (CORS, 404 beim privaten Repo) im Review geprüft. Der echte Hinweis zeigt sich erst mit öffentlichem Repo |
| [AP-27](ap/AP-27-sicherung-server.md) | Sicherung der Bücher: Server | erledigt (`be56fcf`, Nacharbeit `24c5b4c`); gegen einen Container geprüft: Export, Dateinamen, Einspielen mit und ohne Ersetzen, Log nur mit Zahlen. Die Nacharbeit prüft die Anmeldung vor dem Upload: vorher nahm der Server ohne Anmeldung bis zu 2 GiB an, jetzt 404 ohne ein Byte |
| [AP-28](ap/AP-28-sicherung-oberflaeche.md) | Sicherung der Bücher: Oberfläche | erledigt (`3181643`, Nacharbeit `e26b1c6`); in Chromium bei 375 Pixeln gegen einen Container geprüft: Download aller Bücher und eines Buchs, Einspielen der heruntergeladenen Datei, Ersetzen. Die Nacharbeit bringt die Rückfrage in die Einzahl und lässt sie ohne Bücher weg |
| [AP-29](ap/AP-29-umblaettern-oben.md) | Nach dem Umblättern oben weiterlesen | erledigt (`f15ba3c`); von der Sitzung in Chromium bei 375 Pixeln geprüft |
| [AP-30](ap/AP-30-pdf-nur-bilder.md) | PDF: nur die Bilder zeigen | erledigt (`a786da5`); in Chromium mit „Der Gruselpusel“ gegen einen Container geprüft: Ausschnitte ohne Logo und Text, Seiten ohne Illustration mit dem vorigen Bild. Grenze der Regel: Auf Seite 5 ist ein breites Zierband (13 % der Fläche) das größte Bild; solche Seiten im Editor entfernen |
| [AP-31](ap/AP-31-upload-anmeldung.md) | Seiten-Upload erst nach der Anmeldung | erledigt (`86a3b1d`); im Container geprüft: 60 MiB ohne Anmeldung ergeben 404, ohne dass der Server den Body liest (vorher 400 nach dem Lesen). Durchlauf gegen das Image grün |

## Releases

| Version | Datum | Commit | Hinweis |
| --- | --- | --- | --- |
| `v1.3.0` | 14. November 2026 | `e7cc3bb` | AP-26 bis AP-30: Sicherung der Bücher als ZIP (alle oder eines, Einspielen mit und ohne Ersetzen), „Nur die Bilder zeigen“ beim PDF-Import, Text beginnt nach dem Umblättern oben, Version auf der Startseite mit Hinweis auf neuere. Erstes Release, das seine Version kennt. Release-Kette auf GitHub grün. |
| `v1.2.0` | 1. November 2026 | `5e813cb` | AP-19 bis AP-25: Titelvorschlag beim PDF-Import, „Kopfzeilen entfernen“, Mitmach-Frage nur bei Bedarf, Image ohne `uv` (76 MB kleiner), WebSocket-Nachrichten höchstens 4096 Byte, Durchlauf gegen das Image in der CI. Release-Kette auf GitHub grün. |
| `v1.1.1` | 12. Oktober 2026 | `5e7d0f6` | Behebt die Startseite: Seit `v1.1.0` legte sich die Bücherliste über alles und verdeckte die Links einer gestarteten Sitzung (AP-18 Nacharbeit `568df58`). |
| `v1.1.0` | 12. Oktober 2026 | `ab89cd0` | Bücherregal, gefahrlose Updates, Favicon, Bilderbuch-Seiten auf der Importseite; Link-Import entfernt. Erstes Release mit Update-Test gegen `v1.0.0`, Notizen aus `CHANGELOG.md` und Image-Tag `:1`. |
| `v1.0.0` | 10. Oktober 2026 | `0ff0ad1` | Erstes Release, Image `ghcr.io/cooling75/read2me:1.0.0`. Ein erstes Tag `v1.0.0` auf `7cba30e` scheiterte an einem Betriebstest und wurde ohne Release wieder entfernt. |

## Zurückgestellt

Ideen, die noch kein Paket haben:

- **Farbprofil der Fotos:** nicht nötig. Die Importseite zeichnet jedes Foto
  vor dem Hochladen in ein Canvas und schickt es als JPEG (AP-3). Der Browser
  rechnet dabei nach sRGB um: Chromium machte aus einem Display-P3-Foto am
  25. Oktober 2026 dieselben Farbwerte wie Pillow mit `ImageCms`. Beim Server
  kommt also kein Bild mit fremdem Farbprofil an. Safari ist nicht geprüft.
- **Texterkennung, was AP-13 nicht kann:** Probelauf am 9. Oktober 2026 mit 23
  Fotos. Gerade fotografierte Textseiten werden fast fehlerfrei erkannt,
  gewölbte und schräge Bereiche ergeben Zeichensalat, Spalten mischen sich
  zeilenweise. Kopfzeilen entfernt AP-23. Weitere Ideen:
  - Fraktur erkennen, für alte Bücher als PDF. Braucht ein zusätzliches
    Sprachmodell für Tesseract.
  - Optional ein Bildmodell über eine API. Es liest auch gewölbte Seiten,
    schickt die Fotos aber an einen fremden Dienst und braucht einen
    Schlüssel.
- **`[hidden]` auf den Owner-Seiten:** `home.css` setzt `display: block` für
  Beschriftungen und Textfelder. Dass `hidden` dort trotzdem wirkt, liegt nur an
  der Regel `[hidden] { display: none !important; }` in `read.css`, die über das
  gemeinsame Bundle auch die Owner-Seiten trifft. AP-25 verlässt sich darauf.
  Abhilfe: dieselbe Regel in `home.css`, damit die Owner-Seiten nicht von den
  Stilen der Leseansicht abhängen. Gefunden von der Sitzung zu AP-25.
- **Zahl der Einträge beim Einspielen:** `zipfile` liest das ganze
  Inhaltsverzeichnis in den Speicher. Ein präpariertes Archiv mit Millionen
  Einträgen kostet viel Speicher. Seit der Nacharbeit zu AP-27 kann das nur
  der angemeldete Owner. Abhilfe: die Zahl aus dem Ende des Archivs lesen
  und über einer Grenze abweisen. Gefunden von der Sitzung zu AP-27.
- **Links zu beliebigen PDFs:** bewusst nicht. Der Browser darf fremde Dateien
  meist nicht lesen (CORS), und ein Abruf durch den Server würde ihn Adressen im
  Heimnetz erreichen lassen. Entschieden am 10. Oktober 2026: Der Server lädt
  nichts aus dem Netz (SPEC, „Grundannahmen“). Stattdessen das PDF
  herunterladen und unter „Aus einem PDF“ wählen.

## Nächstes Paket starten

Voraussetzungen: `uv`, Node 26 und Docker.

Als Nächstes dran ist ein offenes Paket aus der Tabelle oben, dessen
Abhängigkeiten erledigt sind (siehe „Reihenfolge“). Am Beispiel AP-16:

```
git checkout main && git pull
git checkout -b ap-16-updates
claude
```

In der Sitzung:

```
Lies docs/SPEC.md und docs/ap/AP-16-updates.md und arbeite AP-16 ab.
Halte dich an CLAUDE.md. Bei Unklarheit: abbrechen und fragen.
Ist die Prüfliste aus CLAUDE.md durch, committe auf dem Branch des Pakets.
```

Während die Sitzung läuft, den Branch nicht wechseln, sonst landet der Commit
auf dem falschen Branch. Mehrere Pakete parallel laufen in eigenen Worktrees
(`git worktree add ../read2me-ap-N -b ap-N-name main`). Vor dem Merge die
Prüfliste aus `CLAUDE.md` durchgehen, danach den Status in der Tabelle
nachtragen.

## Reihenfolge

```
AP-0 ── AP-1 ── AP-2 ──┬── AP-5 ──┬── AP-4 ──┬── AP-8
                       │          │          └── AP-9 ── AP-17 ── AP-18 ── AP-29
                       │          └── AP-11 ──┬── AP-3 ──┬── AP-6
                       │                      │          └── AP-15 ──┬── AP-14
                       │                      │                      └── AP-24 ── AP-30
                       │                      └── AP-13 ── AP-23 ── AP-25
                       └── AP-7 ──┬── AP-10
                                  └── AP-12 ── AP-16 ── AP-26 ── AP-27 ──┬── AP-28
                                                                         └── AP-31
```

AP-6 braucht AP-3 und AP-4. AP-8 braucht AP-4 und AP-7. AP-13 braucht
zusätzlich AP-12, weil es die CI ändert.
AP-16 braucht AP-1, AP-8 und AP-12, alle erledigt.
AP-17 braucht AP-4, AP-5 und AP-9; AP-18 braucht AP-17 und AP-6.
AP-10 ist optional und nur für Instanzen ohne eigenen Reverse Proxy. Es
braucht außer AP-7 auch AP-8, weil die Sicherungsskripte auf beiden Wegen
gelten.
AP-19 bis AP-23 hängen nur von erledigten Paketen ab. AP-19 und AP-20 ändern
beide `Dockerfile` und `scripts/tests/test_deploy.py`, AP-21 und AP-23 beide
`frontend/src/pages/book.ts`; wer als Zweiter fertig wird, braucht vor dem
Merge ein Rebase. AP-22 berührt keine Datei der anderen.
AP-25 ändert `frontend/src/pages/book.ts` nach AP-23 und startet erst nach dessen
Merge.
AP-24 kann sofort starten; es teilt mit AP-23 nur `README.md`, in einem
anderen Absatz.
AP-26 braucht außerdem AP-8, AP-11 und AP-20, alle erledigt.
AP-27 braucht AP-2, AP-8 und AP-26; AP-28 folgt nach AP-27.
AP-29 ändert nur `read.ts` und läuft parallel zu AP-27 und AP-28.
AP-30 ändert `lib/pdf.ts` und `import.ts` und läuft parallel zu AP-28.
AP-31 braucht AP-2, AP-8 und AP-27. AP-10 und AP-31 teilen keine Datei und
laufen parallel.

## Wegweiser

| Datei | Inhalt |
| --- | --- |
| `README.md` | Anleitung für Benutzer: Voraussetzungen, Einrichten, Bedienen |
| `CLAUDE.md` | Projektregeln und Prüfliste, gelten in jeder Sitzung |
| `docs/SPEC.md` | Datenmodell, Endpunkte, Sync-Protokoll — verbindlich |
| `docs/arbeitsweise.md` | Modellwahl, Merge, Umgang mit Fehlschlägen |
| `docs/betrieb.md` | Betrieb im Detail: Proxys, Sicherung, Releases |
| `docs/ap/` | die Arbeitspakete |
