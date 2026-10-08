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
  44 von 44 Prüfungen bestanden. Als dauerhafter Test in der CI braucht es
  ein eigenes Paket: Skript unter `scripts/tests/`, ein Job in `ci.yml`. Es
  nutzt httpx2, websockets und Pillow aus der Umgebung des Backends. Die
  Vorlage samt Anleitung liegt in `docs/vorlagen/e2e.py`; die Log-Prüfung und
  das Aufräumen macht sie noch nicht selbst.

## Nächstes Paket starten

Voraussetzungen: `uv`, Node 24 und Docker.

Als Nächstes dran ist ein offenes Paket aus der Tabelle oben, dessen
Abhängigkeiten erledigt sind (siehe „Reihenfolge“). Am Beispiel AP-10:

```
git checkout main && git pull
git checkout -b ap-10-all-in-one
claude
```

In der Sitzung:

```
Lies docs/SPEC.md und docs/ap/AP-10-all-in-one.md und arbeite AP-10 ab.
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
                       │          │          └── AP-9
                       │          └── AP-11 ── AP-3 ── AP-6
                       └── AP-7 ──┬── AP-10
                                  └── AP-12
```

AP-6 braucht AP-3 und AP-4. AP-8 braucht AP-4 und AP-7.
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
