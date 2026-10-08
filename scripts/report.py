"""Auswertung des Ereignisprotokolls (AP-9): eine Zeile je Sitzung, am Ende eine Zusammenfassung.

Aus dem Verzeichnis backend/:

    uv run python ../scripts/report.py [DATA_DIR]

DATA_DIR ist das Datenverzeichnis der Anwendung; ohne Angabe gilt die Umgebungsvariable
DATA_DIR, sonst ./data. Das Skript liest nur und ändert die Datenbank nicht.

Die Dauer reicht vom ersten `session_start` bis zum letzten `session_end` der Sitzung.
Fehlt ein `session_end` (die Sitzung läuft noch oder der Server wurde hart beendet), steht
"offen"; solche Sitzungen zählen nicht in die mittlere Dauer. Das Datum ist das UTC-Datum
des ersten `session_start`.
"""

import argparse
import os
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

# Aus dem Repository liegt die Anwendung in backend/; im Container neben diesem Skript.
BACKEND = Path(__file__).resolve().parents[1] / "backend"
if BACKEND.is_dir():
    sys.path.insert(0, str(BACKEND))

from sqlmodel import Session as DbSession  # noqa: E402

from app import repository as repo  # noqa: E402
from app.db import db_path, make_engine  # noqa: E402
from app.models import Event  # noqa: E402

SESSION_START = "session_start"
PAGE_TURN = "page_turn"
SESSION_END = "session_end"
DISCONNECT = "disconnect"


@dataclass(frozen=True)
class Evening:
    start: datetime
    minutes: float | None
    page_turns: int
    disconnects: int


def evening(events: Sequence[Event]) -> Evening:
    """Die Kennzahlen einer Sitzung aus ihren Ereignissen (nicht leer)."""
    starts = [e.at for e in events if e.kind == SESSION_START]
    ends = [e.at for e in events if e.kind == SESSION_END]
    start = min(starts) if starts else min(e.at for e in events)
    minutes = (max(ends) - min(starts)).total_seconds() / 60 if starts and ends else None
    return Evening(
        start=start,
        minutes=minutes,
        page_turns=sum(e.kind == PAGE_TURN for e in events),
        disconnects=sum(e.kind == DISCONNECT for e in events),
    )


def collect(db: DbSession) -> list[Evening]:
    """Alle Sitzungen mit Ereignissen, die früheste zuerst."""
    evenings = [evening(repo.list_events(db, sid)) for sid in repo.list_event_session_ids(db)]
    return sorted(evenings, key=lambda e: e.start)


def _decimal(value: float) -> str:
    return f"{value:.1f}".replace(".", ",")


def render(evenings: Sequence[Evening]) -> list[str]:
    if not evenings:
        return ["Noch keine Ereignisse."]
    lines = []
    for e in evenings:
        duration = "offen" if e.minutes is None else f"{round(e.minutes)} min"
        lines.append(
            f"{e.start:%Y-%m-%d}  Dauer {duration}  "
            f"Seitenwechsel {e.page_turns}  Trennungen {e.disconnects}"
        )
    known = [e.minutes for e in evenings if e.minutes is not None]
    mean_duration = f"{_decimal(sum(known) / len(known))} min" if known else "–"
    mean_turns = _decimal(sum(e.page_turns for e in evenings) / len(evenings))
    return [
        *lines,
        "",
        f"Abende: {len(evenings)}",
        f"Mittlere Dauer: {mean_duration}",
        f"Mittlere Seitenzahl: {mean_turns} Seitenwechsel je Abend",
    ]


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Auswertung des Ereignisprotokolls")
    parser.add_argument("data_dir", nargs="?", help="Datenverzeichnis (Standard: $DATA_DIR)")
    args = parser.parse_args(argv)
    data_dir = Path(args.data_dir or os.environ.get("DATA_DIR") or "./data")

    if not db_path(data_dir).is_file():
        print(f"Keine Datenbank in {data_dir}", file=sys.stderr)
        return 1
    engine = make_engine(data_dir)
    try:
        with DbSession(engine) as db:
            print("\n".join(render(collect(db))))
    finally:
        engine.dispose()
    return 0


if __name__ == "__main__":
    sys.exit(main())
