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
| [AP-10](ap/AP-10-all-in-one.md) | All-in-One-Betrieb mit Caddy (optional) | offen |
| [AP-11](ap/AP-11-owner-bereich.md) | Owner-Bereich | erledigt (`00e8eee`); 375 Pixel Breite von Hand geprüft |
| [AP-12](ap/AP-12-ci-releases.md) | CI und Releases | erledigt (`5840929`); CI auf GitHub grün, Test-Release `v0.0.1` durchgelaufen und wieder entfernt |
| [AP-13](ap/AP-13-texterkennung.md) | Texterkennung | erledigt (`341f763`); im Container geprüft: Erkennung einer echten Seite, 404 ohne Anmeldung, 503 ohne Tesseract, Logs ohne Text |
| [AP-14](ap/AP-14-import-link.md) | Import über einen Link | erledigt (`e23dfa5`); am 11. Oktober 2026 wieder entfernt, weil die drei Bibliotheken kein geeignetes Material für Kinder haben |
| [AP-15](ap/AP-15-import-pdf.md) | Import aus einem PDF | erledigt (`382f5ae`, Nacharbeit `18a1c8c`); im Chromium geprüft mit einem Bibliotheks-PDF (JPEG 2000, JBIG2, Textebene) |
| [AP-16](ap/AP-16-updates.md) | Gefahrlose Updates | erledigt (`8330164`, Nacharbeit `7a46549`); Update-Test lokal von einem selbst gebauten `v1.0.0` aus grün; auf GitHub mit dem Release `v1.1.0` bestätigt: Anmeldung am privaten Paket, Update-Test, Kette bis zum Release |
| [AP-17](ap/AP-17-regal-server.md) | Bücherregal: Server und Protokoll | erledigt (`f4e30b6`); gegen einen echten Container mit der Vorlage `e2e.py` geprüft, 50 von 50 |
| [AP-18](ap/AP-18-regal-ansichten.md) | Bücherregal in den Leseansichten | erledigt (`9a7959a`, Nacharbeit `568df58`); mit Kind und Vorleser in zwei echten Browsern gegen einen Container geprüft, bei 375 Pixeln. Die Nacharbeit behebt die Startseite, über die sich in `v1.1.0` die Bücherliste legte |

## Releases

| Version | Datum | Commit | Hinweis |
| --- | --- | --- | --- |
| `v1.1.1` | 12. Oktober 2026 | `5e7d0f6` | Behebt die Startseite: Seit `v1.1.0` legte sich die Bücherliste über alles und verdeckte die Links einer gestarteten Sitzung (AP-18 Nacharbeit `568df58`). |
| `v1.1.0` | 12. Oktober 2026 | `ab89cd0` | Bücherregal, gefahrlose Updates, Favicon, Bilderbuch-Seiten auf der Importseite; Link-Import entfernt. Erstes Release mit Update-Test gegen `v1.0.0`, Notizen aus `CHANGELOG.md` und Image-Tag `:1`. |
| `v1.0.0` | 10. Oktober 2026 | `0ff0ad1` | Erstes Release, Image `ghcr.io/cooling75/read2me:1.0.0`. Ein erstes Tag `v1.0.0` auf `7cba30e` scheiterte an einem Betriebstest und wurde ohne Release wieder entfernt. |

## Zurückgestellt

Ideen, die noch kein Paket haben:

- **Farbprofil der Fotos:** AP-2 verwirft beim Umrechnen alle Metadaten und
  damit auch das Farbprofil. Fotos im Display-P3-Farbraum, etwa vom iPhone,
  wirken dadurch etwas blasser. Abhilfe: in `backend/app/images.py` vor dem
  Verwerfen mit Pillow nach sRGB umrechnen (`ImageCms`, keine neue
  Abhängigkeit). Braucht ein eigenes kleines Paket.
- **Gemeinsame DOM-Hilfsfunktion:** `h()` steht mehrfach im Frontend
  (`home.ts`, `book.ts`, `import.ts`, vermutlich auch `read.ts`), weil kein
  Paket ein `lib/dom.ts` vorsah. Später in ein gemeinsames
  `frontend/src/lib/dom.ts` ziehen.
- **Größe von WebSocket-Nachrichten:** Uvicorn nimmt Nachrichten bis 16 MiB
  an, das Protokoll kennt nur winzige. Im `Dockerfile` mit `--ws-max-size`
  auf einen kleinen Wert begrenzen, etwa 4096 Byte.
- **Durchlauf gegen den Container als Test:** Ein Skript spielt den ganzen
  Ablauf gegen das gebaute Image durch: anmelden, Buch anlegen, Fotos
  hochladen, Sitzung starten, beide Links, Sync über WebSocket, Sitzung
  schließen, Grenzen. Danach durchsucht es die Container-Logs nach Token,
  Buchtitel und IP-Adressen. Am 8. Oktober 2026 einmal von Hand gelaufen,
  44 von 44 Prüfungen bestanden, am 11. Oktober 2026 mit dem Regal 50 von 50. Als dauerhafter Test in der CI braucht es
  ein eigenes Paket: Skript unter `scripts/tests/`, ein Job in `ci.yml`. Es
  nutzt httpx2, websockets und Pillow aus der Umgebung des Backends. Die
  Vorlage samt Anleitung liegt in `docs/vorlagen/e2e.py`; die Log-Prüfung und
  das Aufräumen macht sie noch nicht selbst.
- **Texterkennung, was AP-13 nicht kann:** Probelauf am 9. Oktober 2026 mit 23
  Fotos. Gerade fotografierte Textseiten werden fast fehlerfrei erkannt,
  gewölbte und schräge Bereiche ergeben Zeichensalat, Spalten mischen sich
  zeilenweise. Ideen dazu:
  - Kopfzeilen mit dem Titel der Geschichte automatisch entfernen; sie stehen
    auf jeder Seite.
  - Fraktur erkennen, für alte Bücher als PDF. Braucht ein zusätzliches
    Sprachmodell für Tesseract.
  - Optional ein Bildmodell über eine API. Es liest auch gewölbte Seiten,
    schickt die Fotos aber an einen fremden Dienst und braucht einen
    Schlüssel.
- **`uv` im fertigen Image:** Das `Dockerfile` kopiert `uv` in die letzte Stufe, obwohl
  es nur zum Bauen gebraucht wird. Das sind 54 MB im Image. Abhilfe: `uv` nur über
  `RUN --mount=from=…` einbinden oder die Umgebung in einer eigenen Stufe bauen.
- **Links zu beliebigen PDFs:** bewusst nicht. Der Browser darf fremde Dateien
  meist nicht lesen (CORS), und ein Abruf durch den Server würde ihn Adressen im
  Heimnetz erreichen lassen. Entschieden am 10. Oktober 2026: Der Server lädt
  nichts aus dem Netz (SPEC, „Grundannahmen“). Stattdessen das PDF
  herunterladen und unter „Aus einem PDF“ wählen.

## Nächstes Paket starten

Voraussetzungen: `uv`, Node 24 und Docker.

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
```

Während die Sitzung läuft, den Branch nicht wechseln, sonst landet der Commit
auf dem falschen Branch. Mehrere Pakete parallel laufen in eigenen Worktrees
(`git worktree add ../read2me-ap-N -b ap-N-name main`). Vor dem Merge die
Prüfliste aus `CLAUDE.md` durchgehen, danach den Status in der Tabelle
nachtragen.

## Reihenfolge

```
AP-0 ── AP-1 ── AP-2 ──┬── AP-5 ──┬── AP-4 ──┬── AP-8
                       │          │          └── AP-9 ── AP-17 ── AP-18
                       │          └── AP-11 ──┬── AP-3 ──┬── AP-6
                       │                      │          └── AP-15 ── AP-14
                       │                      └── AP-13
                       └── AP-7 ──┬── AP-10
                                  └── AP-12 ── AP-16
```

AP-6 braucht AP-3 und AP-4. AP-8 braucht AP-4 und AP-7. AP-13 braucht
zusätzlich AP-12, weil es die CI ändert.
AP-16 braucht AP-1, AP-8 und AP-12, alle erledigt.
AP-17 braucht AP-4, AP-5 und AP-9; AP-18 braucht AP-17 und AP-6.
AP-10 ist optional und nur für Instanzen ohne eigenen Reverse Proxy.

## Wegweiser

| Datei | Inhalt |
| --- | --- |
| `README.md` | Anleitung für Benutzer: Voraussetzungen, Einrichten, Bedienen |
| `CLAUDE.md` | Projektregeln und Prüfliste, gelten in jeder Sitzung |
| `docs/SPEC.md` | Datenmodell, Endpunkte, Sync-Protokoll — verbindlich |
| `docs/arbeitsweise.md` | Modellwahl, Merge, Umgang mit Fehlschlägen |
| `docs/betrieb.md` | Betrieb im Detail: Proxys, Sicherung, Releases |
| `docs/ap/` | die Arbeitspakete |
