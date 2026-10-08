# read2me

Gemeinsam ein Bilderbuch anschauen, während einer vorliest — auf zwei Geräten,
über beliebige Entfernung. Der Ton läuft über ein normales Telefonat.

Ein Familienwerkzeug für den Eigenbetrieb. Die Bücher sind eigene Fotos eigener
Bücher; es gibt keinen Katalog und keine Inhalte von Dritten.

## Stand

Welches Paket wie weit ist, steht in dieser Tabelle. Sie wird außerhalb der
Pakete gepflegt (siehe `docs/arbeitsweise.md`). Die erste Instanz entsteht
unter `https://vorlesen.example.org`.

| Paket | Thema | Status |
| --- | --- | --- |
| [AP-0](docs/ap/AP-0-geruest.md) | Repo-Gerüst | erledigt (`faaaba2`) |
| [AP-1](docs/ap/AP-1-datenmodell.md) | Datenmodell und Migrationen | erledigt (`5bb8e6f`) |
| [AP-2](docs/ap/AP-2-import-backend.md) | Buch-Import im Backend | erledigt (`60cd691`) |
| [AP-3](docs/ap/AP-3-import-frontend.md) | Buch-Import im Frontend | erledigt (`19fa8dd`); offen: 20 Seiten auf dem Telefon in unter fünf Minuten, von dir zu prüfen |
| [AP-4](docs/ap/AP-4-sync.md) | Sync-Server | erledigt (`91ec0b4`) |
| [AP-5](docs/ap/AP-5-einladungen.md) | Einladungslinks | erledigt (`4367b66`) |
| [AP-6](docs/ap/AP-6-leseansichten.md) | Leseansichten | erledigt (`3e1ada7`) |
| [AP-7](docs/ap/AP-7-deployment.md) | Deployment hinter vorhandenem Reverse Proxy | erledigt (`8ed67cb`); auf dem Server offen: HTTPS, WebSocket durch Traefik |
| [AP-8](docs/ap/AP-8-betrieb.md) | Betriebsminimum | erledigt (`c16e632`) |
| [AP-9](docs/ap/AP-9-protokoll.md) | Ereignisprotokoll | erledigt (`4174a78`) |
| [AP-10](docs/ap/AP-10-all-in-one.md) | All-in-One-Betrieb mit Caddy (optional) | offen |
| [AP-11](docs/ap/AP-11-owner-bereich.md) | Owner-Bereich | erledigt (`00e8eee`); 375 Pixel Breite von Hand geprüft |
| [AP-12](docs/ap/AP-12-ci-releases.md) | CI und Releases | erledigt (`5840929`); offen auf GitHub: erster CI-Lauf, Test-Tag `v0.0.1` |

## Zurückgestellt

Ideen, die noch kein Paket haben:

- **Farbprofil der Fotos:** AP-2 verwirft beim Umrechnen alle Metadaten und
  damit auch das Farbprofil. Fotos im Display-P3-Farbraum, etwa vom iPhone,
  wirken dadurch etwas blasser. Abhilfe: in `backend/app/images.py` vor dem
  Verwerfen mit Pillow nach sRGB umrechnen (`ImageCms`, keine neue
  Abhängigkeit). Braucht ein eigenes kleines Paket.
- **Gemeinsame DOM-Hilfsfunktion:** `h()` steht doppelt in
  `frontend/src/pages/home.ts` und `book.ts` (AP-11), weil kein Paket ein
  `lib/dom.ts` vorsieht; AP-3 und AP-6 legen sie vermutlich noch einmal an.
  Später in ein gemeinsames `frontend/src/lib/dom.ts` ziehen.
- **Größe von WebSocket-Nachrichten:** Uvicorn nimmt Nachrichten bis 16 MiB
  an, das Protokoll kennt nur winzige. Im `Dockerfile` mit `--ws-max-size`
  auf einen kleinen Wert begrenzen, etwa 4096 Byte.

## Loslegen

Voraussetzungen: `uv`, Node 24 und Docker.

Als Nächstes dran ist ein offenes Paket aus der Tabelle oben, dessen
Abhängigkeiten erledigt sind (siehe „Reihenfolge“). Am Beispiel AP-1:

```
git checkout main && git pull
git checkout -b ap-1-datenmodell
claude
```

In der Sitzung:

```
Lies docs/SPEC.md und docs/ap/AP-1-datenmodell.md und arbeite AP-1 ab.
Halte dich an CLAUDE.md. Bei Unklarheit: abbrechen und fragen.
```

Während die Sitzung läuft, den Branch nicht wechseln, sonst landet der Commit
auf dem falschen Branch. Vor dem Merge die Prüfliste aus
`docs/arbeitsweise.md` durchgehen, danach den Status in der Tabelle
nachtragen.

## Wegweiser

| Datei | Inhalt |
| --- | --- |
| `CLAUDE.md` | Projektregeln, gelten in jeder Sitzung |
| `docs/SPEC.md` | Datenmodell, Endpunkte, Sync-Protokoll — verbindlich |
| `docs/arbeitsweise.md` | Modellwahl, Prüfliste, Umgang mit Fehlschlägen |
| `docs/ap/` | die Arbeitspakete |

## Reihenfolge

```
AP-0 ── AP-1 ── AP-2 ──┬── AP-5 ──┬── AP-4 ──┬── AP-8
                       │          │          └── AP-9
                       │          └── AP-11 ── AP-3 ── AP-6
                       └── AP-7 ──┬── AP-10
                                  └── AP-12
```

AP-6 braucht AP-3 und AP-4. AP-8 braucht AP-4 und AP-7.
AP-10 ist optional und nur für Instanzen ohne eigenen Reverse Proxy.
