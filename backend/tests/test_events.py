import asyncio
import importlib.util
import logging
import os
import signal
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from datetime import datetime
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from anyio.from_thread import BlockingPortal
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session as DbSession
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app import events, rooms
from app import repository as repo
from app.config import get_settings
from app.db import make_engine, run_migrations
from app.main import app
from app.models import Event
from app.repository import NewPage

TOKEN = "test-owner-token"
OWNER = {"Authorization": f"Bearer {TOKEN}"}
BASE_URL = "https://testserver"
INVITE_PREFIX = f"{BASE_URL}/invite/"
MALFORMED = {"type": "error", "code": "malformed"}
BYE = {"type": "bye", "reason": "session_closed"}
WAVE = {"type": "wave"}
HANG_SECONDS = 20
SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "report.py"
KINDS = {"session_start", "page_turn", "session_end", "disconnect"}


class Started(NamedTuple):
    session_id: str
    reader: str
    listener: str


class Clock:
    """Eine angehaltene Uhr für die Ereignisschleife (wie in test_sync.py).

    Auch der Zeitgeber, der den Puffer des Ereignisprotokolls leert, richtet sich danach.
    """

    def __init__(self, portal: BlockingPortal) -> None:
        self._loop = portal.call(asyncio.get_running_loop)
        self._now = self._loop.time()
        self._loop.time = lambda: self._now  # type: ignore[method-assign]

    def advance(self, seconds: float) -> None:
        self._now += seconds
        self._loop.call_soon_threadsafe(lambda: None)


class WallClock:
    """Die Uhrzeit, die die Ereignisse als `at` erhalten."""

    def __init__(self) -> None:
        self.now = datetime(2026, 10, 8, 19, 30)

    def __call__(self) -> datetime:
        return self.now

    def at(self, hour: int, minute: int, day: int = 8) -> None:
        self.now = datetime(2026, 10, day, hour, minute)


def _load_report() -> Any:
    spec = importlib.util.spec_from_file_location("report", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


report = _load_report()


@pytest.fixture(autouse=True)
def fail_instead_of_hanging() -> Iterator[None]:
    def fail(signum: int, frame: object) -> None:
        raise TimeoutError(f"Test nach {HANG_SECONDS} Sekunden abgebrochen")

    previous = signal.signal(signal.SIGALRM, fail)
    signal.alarm(HANG_SECONDS)
    yield
    signal.alarm(0)
    signal.signal(signal.SIGALRM, previous)


@pytest.fixture
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("OWNER_TOKEN", TOKEN)
    monkeypatch.setenv("BASE_URL", BASE_URL)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("INVITE_TTL_HOURS", raising=False)
    get_settings.cache_clear()
    yield tmp_path
    get_settings.cache_clear()


@pytest.fixture
def client(data_dir: Path) -> Iterator[TestClient]:
    with TestClient(app, base_url=BASE_URL) as client:
        yield client


@pytest.fixture
def db(client: TestClient, data_dir: Path) -> Iterator[DbSession]:
    engine = make_engine(data_dir)
    with DbSession(engine) as session:
        yield session
    engine.dispose()


@pytest.fixture
def clock(client: TestClient) -> Clock:
    assert client.portal is not None
    return Clock(client.portal)


@pytest.fixture
def wall(monkeypatch: pytest.MonkeyPatch) -> WallClock:
    wall = WallClock()
    monkeypatch.setattr(events, "utcnow", wall)
    return wall


@pytest.fixture
def plain_db(tmp_path: Path) -> Iterator[DbSession]:
    """Eine Datenbank ohne Anwendung, für die Auswertung."""
    run_migrations(tmp_path)
    engine = make_engine(tmp_path)
    with DbSession(engine) as session:
        yield session
    engine.dispose()


def _book(db: DbSession, pages: int = 3) -> str:
    owner_id = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner_id, "Der Grüffelo")
    repo.append_pages(db, owner_id, book.id, [NewPage(64, 48)] * pages)
    return book.id


def _start(client: TestClient, book_id: str) -> Started:
    response = client.post("/api/sessions", json={"book_id": book_id}, headers=OWNER)
    assert response.status_code == 201
    body = response.json()
    return Started(
        body["session_id"],
        reader=body["reader_url"].removeprefix(INVITE_PREFIX),
        listener=body["invite_url"].removeprefix(INVITE_PREFIX),
    )


def _close(client: TestClient, session_id: str) -> None:
    assert client.post(f"/api/sessions/{session_id}/close", headers=OWNER).status_code == 204


def _state(book_id: str, page: int, peers: int) -> dict[str, Any]:
    return {"type": "state", "book_id": book_id, "page": page, "peers": peers, "shelf": False}


def _ws(client: TestClient, session_id: str) -> WebSocketTestSession:
    return client.websocket_connect(f"/ws/{session_id}")


def _join(ws: WebSocketTestSession, token: str) -> dict[str, Any]:
    ws.send_json({"type": "join", "token": token})
    reply: dict[str, Any] = ws.receive_json()
    return reply


def _turn(ws: WebSocketTestSession, page: int) -> None:
    ws.send_json({"type": "turn", "page": page})


def _eventually(check: Callable[[], bool], timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "Zustand nicht erreicht"
        time.sleep(0.01)


def _settle() -> None:
    """Lässt der Anwendung Zeit, bevor der Test prüft, dass nichts geschah."""
    time.sleep(0.1)


def _room(client: TestClient, session_id: str) -> rooms.Room | None:
    assert client.portal is not None
    return client.portal.call(rooms.current().room, session_id)


def _peers(client: TestClient, session_id: str) -> int | None:
    room = _room(client, session_id)
    return None if room is None else len(room.clients)


def _kinds(db: DbSession, session_id: str) -> list[str]:
    db.expire_all()
    return [e.kind for e in repo.list_events(db, session_id)]


def _flush(clock: Clock) -> None:
    """Lässt den Zeitgeber des Puffers ablaufen. Er stößt das Schreiben an."""
    clock.advance(events.FLUSH_INTERVAL_SECONDS + 1)


def _wait_for_kinds(db: DbSession, session_id: str, expected: list[str]) -> None:
    _eventually(lambda: _kinds(db, session_id) == expected)


def _assert_closed(ws: WebSocketTestSession) -> None:
    with pytest.raises(WebSocketDisconnect):
        ws.receive_json()


# --- Akzeptanz: Auswertung eines simulierten Vorleseabends ---------------


def test_report_of_a_simulated_evening_is_correct(
    client: TestClient, db: DbSession, clock: Clock, wall: WallClock
) -> None:
    book_id = _book(db, pages=6)

    # Erster Abend: 19:30 bis 20:12, vier Seitenwechsel, ein Abbruch, Schluss durch den Owner.
    first = _start(client, book_id)
    with _ws(client, first.session_id) as reader:
        assert _join(reader, first.reader) == _state(book_id, 0, 1)
        wall.at(19, 32)
        with _ws(client, first.session_id) as listener:
            assert _join(listener, first.listener) == _state(book_id, 0, 2)
            reader.receive_json()
            for minute, page in ((35, 1), (38, 2), (41, 3)):
                wall.at(19, minute)
                _turn(reader, page)
                assert reader.receive_json() == _state(book_id, page, 2)
                assert listener.receive_json() == _state(book_id, page, 2)
            wall.at(19, 44)
            listener.close()  # Abbruch ohne bye
            assert reader.receive_json() == _state(book_id, 3, 1)

        wall.at(19, 45)
        with _ws(client, first.session_id) as listener:
            _join(listener, first.listener)
            reader.receive_json()
            wall.at(19, 50)
            _turn(reader, 4)
            assert listener.receive_json() == _state(book_id, 4, 2)
            assert reader.receive_json() == _state(book_id, 4, 2)
            wall.at(19, 55)
            listener.send_json({"type": "bye", "reason": "closed"})  # geordnet, kein Abbruch
            assert reader.receive_json() == _state(book_id, 4, 1)

        wall.at(20, 12)
        _close(client, first.session_id)
        assert reader.receive_json() == BYE

    # Zweiter Abend am nächsten Tag: 18:00 bis 18:20, zwei Seitenwechsel, der Raum verfällt.
    second = _start(client, book_id)
    wall.at(18, 0, day=9)
    with _ws(client, second.session_id) as reader:
        _join(reader, second.reader)
        for page in (1, 2):
            wall.at(18, 5 * page, day=9)
            _turn(reader, page)
            assert reader.receive_json() == _state(book_id, page, 1)
        wall.at(18, 20, day=9)
        reader.send_json({"type": "bye", "reason": "closed"})
        _assert_closed(reader)
    _eventually(lambda: _peers(client, second.session_id) == 0)
    clock.advance(rooms.ROOM_TTL_SECONDS + 1)
    _eventually(lambda: _room(client, second.session_id) is None)

    _flush(clock)
    _eventually(lambda: len(_kinds(db, first.session_id)) == 7)
    _eventually(lambda: len(_kinds(db, second.session_id)) == 4)

    assert report.render(report.collect(db)) == [
        "2026-10-08  Dauer 42 min  Seitenwechsel 4  Trennungen 1",
        "2026-10-09  Dauer 20 min  Seitenwechsel 2  Trennungen 0",
        "",
        "Abende: 2",
        "Mittlere Dauer: 31,0 min",
        "Mittlere Seitenzahl: 3,0 Seitenwechsel je Abend",
    ]


# --- Akzeptanz: keine Inhalte, keine Namen -------------------------------


def test_event_table_holds_no_content_after_a_full_run(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(db, pages=3)
    owner_id = repo.get_or_create_owner(db).id
    page = repo.list_pages(db, owner_id, book_id)[0]
    repo.update_page_texts(db, owner_id, page.id, "Es war einmal eine Maus", "Wo ist die Maus?")
    started = _start(client, book_id)
    sid = started.session_id

    with _ws(client, sid) as reader, _ws(client, sid) as listener:
        _join(reader, started.reader)
        _join(listener, started.listener)
        reader.receive_json()
        # Verworfen; das wave danach belegt, dass beide schon verarbeitet sind.
        listener.send_json({"type": "point", "x": 0.5, "y": 0.5})
        _turn(listener, 1)
        listener.send_json(WAVE)
        for ws in (reader, listener):
            assert ws.receive_json() == WAVE

        _turn(reader, 1)
        for ws in (reader, listener):
            assert ws.receive_json() == _state(book_id, 1, 2)
        _turn(reader, 99)
        assert reader.receive_json() == MALFORMED
        reader.send_json({"type": "join", "token": started.reader})
        assert reader.receive_json() == MALFORMED

        listener.send_json({"type": "bye", "reason": "closed"})
        assert reader.receive_json() == _state(book_id, 1, 1)
        _close(client, sid)
        assert reader.receive_json() == BYE

    _flush(clock)
    _wait_for_kinds(db, sid, ["session_start", "page_turn", "session_end"])

    # Nur die vier Spalten aus der SPEC.
    connection = db.connection()
    columns = [row[1] for row in connection.execute(text("PRAGMA table_info(event)"))]
    assert columns == ["id", "session_id", "kind", "at"]
    rows = [tuple(row) for row in connection.execute(text("SELECT * FROM event"))]
    assert len(rows) == 3
    for _, session_id, kind, at in rows:
        assert session_id == sid
        assert kind in KINDS
        datetime.fromisoformat(at)
    stored = repr(rows)
    for forbidden in (
        started.reader,
        started.listener,
        TOKEN,
        "Grüffelo",
        "Maus",
        "127.0.0.1",
        "testclient",
        "testserver",
    ):
        assert forbidden not in stored


# --- Akzeptanz: Zustellzeit bei 100 Seitenwechseln -----------------------


def test_100_quick_turns_stay_under_100_ms_even_with_slow_writes(
    client: TestClient, db: DbSession, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    batches: list[list[str]] = []
    original = repo.add_events

    def slow(db_: DbSession, new_events: Any) -> None:
        time.sleep(0.3)  # eine langsame Platte darf den Sync nicht bremsen
        batches.append([e.kind for e in new_events])
        original(db_, new_events)

    monkeypatch.setattr(repo, "add_events", slow)
    book_id = _book(db, pages=101)
    started = _start(client, book_id)

    slowest = 0.0
    with _ws(client, started.session_id) as reader, _ws(client, started.session_id) as listener:
        _join(reader, started.reader)
        _join(listener, started.listener)
        reader.receive_json()
        for page in range(1, 101):
            begin = time.perf_counter()
            _turn(reader, page)
            received = listener.receive_json()
            slowest = max(slowest, time.perf_counter() - begin)
            assert received == _state(book_id, page, 2)
            assert reader.receive_json() == _state(book_id, page, 2)

    assert slowest < 0.1
    _flush(clock)
    _eventually(lambda: sum(len(batch) for batch in batches) >= 103)
    # In Stapeln, nicht je Ereignis: 1 session_start, 100 page_turn, 2 disconnect.
    assert len(batches) <= 3
    kinds = [kind for batch in batches for kind in batch]
    assert kinds.count("session_start") == 1
    assert kinds.count("page_turn") == 100
    assert kinds.count("disconnect") == 2


def test_a_full_batch_is_written_without_waiting_for_the_interval(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(db, pages=events.BATCH_SIZE)
    started = _start(client, book_id)

    with _ws(client, started.session_id) as reader:
        _join(reader, started.reader)
        for page in range(1, events.BATCH_SIZE):
            _turn(reader, page)
            reader.receive_json()
        # Die Uhr steht still, der Zeitgeber läuft nicht ab: nur die volle Menge schreibt.
        _eventually(lambda: len(_kinds(db, started.session_id)) >= events.BATCH_SIZE)


# --- Wann welche Art entsteht --------------------------------------------


def test_session_start_and_end_follow_the_room(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)
    sid = started.session_id

    def visit() -> None:
        with _ws(client, sid) as listener:
            _join(listener, started.listener)
            listener.send_json({"type": "bye", "reason": "closed"})
            _assert_closed(listener)

    visit()
    clock.advance(50)
    visit()  # innerhalb der 60 Sekunden: derselbe Raum, kein zweiter Start
    _wait_for_kinds(db, sid, ["session_start"])
    clock.advance(59.9)
    _settle()
    assert _room(client, sid) is not None

    clock.advance(0.2)
    _eventually(lambda: _room(client, sid) is None)
    _flush(clock)
    _wait_for_kinds(db, sid, ["session_start", "session_end"])

    visit()  # ein neuer Raum, ein neuer Start
    _flush(clock)
    _wait_for_kinds(db, sid, ["session_start", "session_end", "session_start"])

    _close(client, sid)
    _eventually(lambda: _room(client, sid) is None)
    _flush(clock)
    after_close = ["session_start", "session_end", "session_start", "session_end"]
    _wait_for_kinds(db, sid, after_close)

    # Ein zweites Schließen ändert nichts; ein Join danach legt keinen Raum an.
    _close(client, sid)
    with _ws(client, sid) as late:
        assert _join(late, started.reader) == {"type": "error", "code": "session_closed"}
    _flush(clock)
    _settle()
    assert _kinds(db, sid) == after_close


def test_closing_a_session_without_a_room_writes_nothing(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    started = _start(client, _book(db))

    _close(client, started.session_id)
    _flush(clock)
    _settle()

    assert _kinds(db, started.session_id) == []


def test_only_accepted_turns_are_page_turns(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(db, pages=3)
    started = _start(client, book_id)
    sid = started.session_id

    with _ws(client, sid) as reader, _ws(client, sid) as listener:
        _join(reader, started.reader)
        _join(listener, started.listener)
        reader.receive_json()
        _turn(listener, 1)  # nicht der Vorleser
        _turn(reader, 3)  # außerhalb des Buchs
        assert reader.receive_json() == MALFORMED
        reader.send_text("kein json")
        assert reader.receive_json() == MALFORMED
        _turn(reader, 2)
        for ws in (reader, listener):
            assert ws.receive_json() == _state(book_id, 2, 2)
        _turn(reader, 2)  # dieselbe Seite noch einmal ist ein angenommenes turn
        for ws in (reader, listener):
            assert ws.receive_json() == _state(book_id, 2, 2)

        _flush(clock)
        _wait_for_kinds(db, sid, ["session_start", "page_turn", "page_turn"])


def test_disconnect_only_for_a_connection_that_breaks_without_bye(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)
    sid = started.session_id

    with _ws(client, sid) as reader:
        _join(reader, started.reader)

        with _ws(client, sid) as listener:  # geordnet
            _join(listener, started.listener)
            reader.receive_json()
            listener.send_json({"type": "bye", "reason": "closed"})
            assert reader.receive_json() == _state(book_id, 0, 1)

        with _ws(client, sid) as listener:  # Abbruch
            _join(listener, started.listener)
            reader.receive_json()
            listener.close()
            assert reader.receive_json() == _state(book_id, 0, 1)

        with _ws(client, sid) as nobody:  # verbunden, aber nie beigetreten
            nobody.send_json({"type": "bye", "reason": "closed"})
            _assert_closed(nobody)
        with _ws(client, sid) as refused:  # abgewiesen
            assert _join(refused, "unbekannt")["code"] == "invalid_token"

        _flush(clock)
        _wait_for_kinds(db, sid, ["session_start", "disconnect"])

        # Das Schließen durch den Server ist kein Abbruch der Clients.
        _close(client, sid)
        assert reader.receive_json() == BYE
    _flush(clock)
    _wait_for_kinds(db, sid, ["session_start", "disconnect", "session_end"])


# --- Puffer: Herunterfahren, Fehler ---------------------------------------


def test_shutdown_writes_the_rest_but_no_session_end(data_dir: Path) -> None:
    with TestClient(app, base_url=BASE_URL) as client:
        assert client.portal is not None
        Clock(client.portal)  # der Zeitgeber des Puffers läuft nicht ab
        engine = make_engine(data_dir)
        with DbSession(engine) as db:
            started = _start(client, _book(db))
            with _ws(client, started.session_id) as reader:
                _join(reader, started.reader)
                _turn(reader, 1)
                reader.receive_json()
                reader.send_json({"type": "bye", "reason": "closed"})
                _assert_closed(reader)
            _eventually(lambda: _peers(client, started.session_id) == 0)
            assert _kinds(db, started.session_id) == []
        engine.dispose()

    # Die Anwendung ist beendet; der Raum wäre erst in 60 Sekunden verfallen.
    engine = make_engine(data_dir)
    with DbSession(engine) as db:
        assert _kinds(db, started.session_id) == ["session_start", "page_turn"]
    engine.dispose()


def test_a_failing_write_does_not_disturb_the_sync_and_logs_no_content(
    client: TestClient,
    db: DbSession,
    clock: Clock,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.ERROR)
    calls: list[int] = []
    original = repo.add_events

    def broken(db_: DbSession, new_events: Any) -> None:
        calls.append(len(new_events))
        raise OSError("Platte voll")

    monkeypatch.setattr(repo, "add_events", broken)
    book_id = _book(db)
    started = _start(client, book_id)
    sid = started.session_id

    with _ws(client, sid) as reader:
        _join(reader, started.reader)
        _turn(reader, 1)
        assert reader.receive_json() == _state(book_id, 1, 1)
        _flush(clock)
        _eventually(lambda: calls == [2])
        _eventually(lambda: any(r.name == "app.events" for r in caplog.records))

        monkeypatch.setattr(repo, "add_events", original)
        _turn(reader, 2)
        assert reader.receive_json() == _state(book_id, 2, 1)
        _flush(clock)
        # Der verlorene Stapel bleibt verloren, das Protokoll arbeitet weiter.
        _wait_for_kinds(db, sid, ["page_turn"])

    logged = [r for r in caplog.records if r.name == "app.events"]
    assert [r.getMessage() for r in logged] == ["event_write_failed count=2"]
    assert sid not in logged[0].getMessage()


# --- Repository ------------------------------------------------------------


def test_event_session_ids_lists_each_session_once(plain_db: DbSession) -> None:
    assert repo.list_event_session_ids(plain_db) == []
    repo.add_events(
        plain_db,
        [
            Event(session_id="s1", kind="session_start"),
            Event(session_id="s2", kind="session_start"),
            Event(session_id="s1", kind="page_turn"),
        ],
    )

    assert sorted(repo.list_event_session_ids(plain_db)) == ["s1", "s2"]


# --- scripts/report.py -----------------------------------------------------


def _add(db: DbSession, session_id: str, *happened: tuple[str, datetime]) -> None:
    repo.add_events(db, [Event(session_id=session_id, kind=k, at=at) for k, at in happened])


def _t(hour: int, minute: int, second: int = 0, day: int = 8) -> datetime:
    return datetime(2026, 10, day, hour, minute, second)


def test_report_measures_from_first_start_to_last_end(plain_db: DbSession) -> None:
    _add(
        plain_db,
        "a",
        ("session_start", _t(19, 0)),
        ("page_turn", _t(19, 2)),
        ("session_end", _t(19, 10, 40)),  # Raum verfallen
        ("session_start", _t(19, 30)),  # Wiederaufnahme
        ("page_turn", _t(19, 31)),
        ("disconnect", _t(19, 40)),
        ("session_end", _t(19, 50)),
    )

    assert report.render(report.collect(plain_db)) == [
        "2026-10-08  Dauer 50 min  Seitenwechsel 2  Trennungen 1",
        "",
        "Abende: 1",
        "Mittlere Dauer: 50,0 min",
        "Mittlere Seitenzahl: 2,0 Seitenwechsel je Abend",
    ]


def test_report_rounds_minutes_and_sorts_by_start(plain_db: DbSession) -> None:
    _add(
        plain_db, "spaet", ("session_start", _t(19, 0, day=10)), ("session_end", _t(19, 10, 40, 10))
    )
    _add(plain_db, "frueh", ("session_start", _t(18, 0)), ("session_end", _t(18, 20)))

    lines = report.render(report.collect(plain_db))

    assert lines[:2] == [
        "2026-10-08  Dauer 20 min  Seitenwechsel 0  Trennungen 0",
        "2026-10-10  Dauer 11 min  Seitenwechsel 0  Trennungen 0",
    ]
    assert "Mittlere Dauer: 15,3 min" in lines  # aus 20 und 10,67, nicht aus 20 und 11


def test_report_shows_a_session_without_end_as_open(plain_db: DbSession) -> None:
    _add(plain_db, "fertig", ("session_start", _t(18, 0)), ("session_end", _t(18, 30)))
    _add(plain_db, "offen", ("session_start", _t(19, 0, day=9)), ("page_turn", _t(19, 5, day=9)))

    assert report.render(report.collect(plain_db)) == [
        "2026-10-08  Dauer 30 min  Seitenwechsel 0  Trennungen 0",
        "2026-10-09  Dauer offen  Seitenwechsel 1  Trennungen 0",
        "",
        "Abende: 2",
        "Mittlere Dauer: 30,0 min",
        "Mittlere Seitenzahl: 0,5 Seitenwechsel je Abend",
    ]


def test_report_without_known_duration_or_events(plain_db: DbSession) -> None:
    assert report.render(report.collect(plain_db)) == ["Noch keine Ereignisse."]

    _add(plain_db, "offen", ("session_start", _t(19, 0)))

    assert report.render(report.collect(plain_db))[-2] == "Mittlere Dauer: –"


def _run_report(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    base = {k: v for k, v in os.environ.items() if k != "DATA_DIR"}
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        text=True,
        env={**base, **(env or {})},
        check=False,
    )


def test_report_script_prints_the_report_for_a_data_dir(
    plain_db: DbSession, tmp_path: Path
) -> None:
    _add(plain_db, "a", ("session_start", _t(19, 0)), ("session_end", _t(19, 42)))
    expected = (
        "2026-10-08  Dauer 42 min  Seitenwechsel 0  Trennungen 0\n"
        "\n"
        "Abende: 1\n"
        "Mittlere Dauer: 42,0 min\n"
        "Mittlere Seitenzahl: 0,0 Seitenwechsel je Abend\n"
    )

    by_argument = _run_report(str(tmp_path))
    by_environment = _run_report(env={"DATA_DIR": str(tmp_path)})

    for result in (by_argument, by_environment):
        assert (result.returncode, result.stdout, result.stderr) == (0, expected, "")


def test_report_script_without_database_fails_and_creates_nothing(tmp_path: Path) -> None:
    missing = tmp_path / "gibt-es-nicht"

    result = _run_report(str(missing))

    assert result.returncode == 1
    assert "Keine Datenbank" in result.stderr
    assert not missing.exists()
