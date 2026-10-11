import asyncio
import logging
import signal
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from anyio.from_thread import BlockingPortal
from fastapi.testclient import TestClient
from sqlmodel import Session as DbSession
from sqlmodel import select
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app import invites, rooms
from app import repository as repo
from app.config import get_settings
from app.db import make_engine
from app.main import app
from app.models import Event, utcnow
from app.repository import NewPage

TOKEN = "test-owner-token"
OWNER = {"Authorization": f"Bearer {TOKEN}"}
BASE_URL = "https://testserver"
INVITE_PREFIX = f"{BASE_URL}/invite/"
MALFORMED = {"type": "error", "code": "malformed"}
BYE = {"type": "bye", "reason": "session_closed"}
WAVE = {"type": "wave"}
HANG_SECONDS = 20


class Started(NamedTuple):
    session_id: str
    reader: str
    listener: str


class Clock:
    """Eine angehaltene Uhr für die Ereignisschleife, in der die Anwendung im Testclient läuft.

    asyncio.sleep und asyncio.timeout richten sich nach loop.time(). Diese Uhr steht, bis
    der Test sie vorstellt: 60 Sekunden lassen sich prüfen, ohne 60 Sekunden zu warten,
    und die Zeit, die der Test selbst braucht, zählt nicht mit.
    """

    def __init__(self, portal: BlockingPortal) -> None:
        self._loop = portal.call(asyncio.get_running_loop)
        self._now = self._loop.time()
        self._loop.time = lambda: self._now  # type: ignore[method-assign]

    def advance(self, seconds: float) -> None:
        self._now += seconds
        # Weckt die Schleife, damit sie fällige Zeitgeber gleich ausführt.
        self._loop.call_soon_threadsafe(lambda: None)


@pytest.fixture(autouse=True)
def fail_instead_of_hanging() -> Iterator[None]:
    """receive_json() wartet ohne Frist. Bleibt eine Nachricht aus, scheitert der Test."""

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
def writes(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Jeder abgeschlossene Schreibvorgang der aktuellen Seite, als geschriebene Seite."""
    pages: list[int] = []
    original = repo.set_current_page

    def record(db: DbSession, session_id: str, page: int) -> Any:
        result = original(db, session_id, page)
        pages.append(page)
        return result

    monkeypatch.setattr(repo, "set_current_page", record)
    return pages


@pytest.fixture
def set_clock(monkeypatch: pytest.MonkeyPatch) -> Callable[[datetime], None]:
    """Stellt die Uhr, nach der Token geprüft werden."""

    def set_to(moment: datetime) -> None:
        monkeypatch.setattr(invites, "utcnow", lambda: moment)

    return set_to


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


def _state(book_id: str, page: int, peers: int, shelf: bool = False) -> dict[str, Any]:
    return {"type": "state", "book_id": book_id, "page": page, "peers": peers, "shelf": shelf}


def _ws(client: TestClient, session_id: str) -> WebSocketTestSession:
    return client.websocket_connect(f"/ws/{session_id}")


def _join(ws: WebSocketTestSession, token: str) -> dict[str, Any]:
    ws.send_json({"type": "join", "token": token})
    reply: dict[str, Any] = ws.receive_json()
    return reply


def _turn(ws: WebSocketTestSession, page: int) -> None:
    ws.send_json({"type": "turn", "page": page})


@contextmanager
def _pair(
    client: TestClient, started: Started, book_id: str
) -> Iterator[tuple[WebSocketTestSession, WebSocketTestSession]]:
    """Vorleser und Zuhörer im Raum, beide auf Seite 0."""
    with _ws(client, started.session_id) as reader, _ws(client, started.session_id) as listener:
        assert _join(reader, started.reader) == _state(book_id, 0, 1)
        assert _join(listener, started.listener) == _state(book_id, 0, 2)
        assert reader.receive_json() == _state(book_id, 0, 2)
        yield reader, listener


def _assert_closed(ws: WebSocketTestSession) -> None:
    """Der Server hat die Verbindung geschlossen, ohne vorher noch etwas zu senden."""
    with pytest.raises(WebSocketDisconnect):
        ws.receive_json()


def _room(client: TestClient, session_id: str) -> rooms.Room | None:
    assert client.portal is not None
    return client.portal.call(rooms.current().room, session_id)


def _peers_in_memory(client: TestClient, session_id: str) -> int | None:
    room = _room(client, session_id)
    return None if room is None else len(room.clients)


def _current_page(db: DbSession, session_id: str) -> int:
    db.expire_all()
    session = repo.get_session(db, session_id)
    assert session is not None
    return session.current_page


def _eventually(check: Callable[[], bool], timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "Zustand nicht erreicht"
        time.sleep(0.01)


def _settle() -> None:
    """Lässt der Anwendung Zeit für fällige Zeitgeber, bevor der Test prüft, dass nichts geschah."""
    time.sleep(0.1)


# --- Akzeptanz: Zustellung unter 100 ms ----------------------------------


def test_turn_of_reader_reaches_listener_within_100_ms(client: TestClient, db: DbSession) -> None:
    book_id = _book(db, pages=5)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        for page in (1, 4, 2, 0, 3):
            begin = time.perf_counter()
            _turn(reader, page)
            received = listener.receive_json()
            elapsed = time.perf_counter() - begin

            assert received == _state(book_id, page, 2)
            assert elapsed < 0.1
            # Der Absender erhält den neuen Zustand ebenfalls.
            assert reader.receive_json() == _state(book_id, page, 2)


# --- Akzeptanz: Zuhörer blättert nicht -----------------------------------


def test_turn_of_listener_changes_nothing_and_keeps_connection(
    client: TestClient, db: DbSession, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    book_id = _book(db)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        _turn(listener, 2)
        _turn(listener, 99)
        listener.send_json({"type": "point", "x": 0.25, "y": 0.75})
        listener.send_json(WAVE)

        # Keine Fehlermeldung, kein neuer Zustand: Als Nächstes kommt das wave an.
        assert listener.receive_json() == WAVE
        assert reader.receive_json() == WAVE
        with _ws(client, started.session_id) as third:
            assert _join(third, started.listener) == _state(book_id, 0, 3)

    rejected = [record for record in caplog.records if record.name == "app.sync"]
    assert [record.getMessage() for record in rejected] == [
        f"message_rejected session_id={started.session_id} role=listener"
    ] * 3
    for record in rejected:
        assert record.levelno == logging.WARNING
        assert (record.event, record.session_id, record.role) == (
            "message_rejected",
            started.session_id,
            "listener",
        )
    # Nicht in der Tabelle event.
    assert list(db.exec(select(Event))) == []


def test_second_join_does_not_change_the_role(client: TestClient, db: DbSession) -> None:
    book_id = _book(db)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        listener.send_json({"type": "join", "token": started.reader})
        assert listener.receive_json() == MALFORMED
        _turn(listener, 1)
        listener.send_json(WAVE)

        assert listener.receive_json() == WAVE
        assert reader.receive_json() == WAVE


# --- Akzeptanz: Wiederverbindung -----------------------------------------


def test_rejoin_after_disconnect_gets_the_current_page_at_once(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)
    session_id = started.session_id

    with _ws(client, session_id) as reader:
        assert _join(reader, started.reader) == _state(book_id, 0, 1)
        _turn(reader, 2)
        assert reader.receive_json() == _state(book_id, 2, 1)

        with _ws(client, session_id) as listener:
            assert _join(listener, started.listener) == _state(book_id, 2, 2)
            assert reader.receive_json() == _state(book_id, 2, 2)
            listener.close()  # Abbruch ohne bye
            assert reader.receive_json() == _state(book_id, 2, 1)

        with _ws(client, session_id) as listener:
            assert _join(listener, started.listener) == _state(book_id, 2, 2)
            assert reader.receive_json() == _state(book_id, 2, 2)
            _turn(reader, 1)
            assert listener.receive_json() == _state(book_id, 1, 2)

            # Auch der Vorleser kommt nach einem Abbruch zurück.
            reader.close()
            assert listener.receive_json() == _state(book_id, 1, 1)
            with _ws(client, session_id) as again:
                assert _join(again, started.reader) == _state(book_id, 1, 2)


# --- Akzeptanz: höchstens 3 Schreibvorgänge ------------------------------


def test_30_turns_in_10_seconds_write_the_page_at_most_3_times(
    client: TestClient, db: DbSession, clock: Clock, writes: list[int]
) -> None:
    book_id = _book(db, pages=31)
    started = _start(client, book_id)

    with _ws(client, started.session_id) as reader:
        _join(reader, started.reader)
        for page in range(1, 31):
            _turn(reader, page)
            assert reader.receive_json() == _state(book_id, page, 1)
            clock.advance(0.3)  # 30 Seitenwechsel in 9 Sekunden

        # Mitgezählt wird auch der Schreibvorgang, der danach noch aussteht.
        clock.advance(10)
        _eventually(lambda: writes[-1:] == [30])
        _settle()

        assert len(writes) <= 3
        assert _current_page(db, started.session_id) == 30


def test_page_is_written_soon_after_a_single_turn(
    client: TestClient, db: DbSession, clock: Clock, writes: list[int]
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)

    with _ws(client, started.session_id) as reader:
        _join(reader, started.reader)
        _turn(reader, 1)
        reader.receive_json()
        _eventually(lambda: writes == [1])

        _turn(reader, 2)
        reader.receive_json()
        clock.advance(4.9)
        _settle()
        assert writes == [1]
        clock.advance(0.2)
        _eventually(lambda: writes == [1, 2])

    assert _current_page(db, started.session_id) == 2


# --- Akzeptanz: Raum verfällt nach 60 Sekunden ---------------------------


def test_room_without_clients_is_gone_after_60_seconds(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)
    session_id = started.session_id

    with _ws(client, session_id) as reader:
        _join(reader, started.reader)
        _turn(reader, 2)
        reader.receive_json()
        reader.close()
        _eventually(lambda: _peers_in_memory(client, session_id) == 0)

    clock.advance(59.9)
    _settle()
    assert _peers_in_memory(client, session_id) == 0

    clock.advance(0.2)
    _eventually(lambda: _room(client, session_id) is None)

    # Die Seite steht in der Datenbank; der nächste Raum beginnt dort.
    assert _current_page(db, session_id) == 2
    with _ws(client, session_id) as listener:
        assert _join(listener, started.listener) == _state(book_id, 2, 1)


def test_join_within_60_seconds_keeps_the_room(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)
    session_id = started.session_id

    def visit() -> None:
        with _ws(client, session_id) as listener:
            _join(listener, started.listener)
            listener.send_json({"type": "bye", "reason": "closed"})
            _assert_closed(listener)

    visit()
    clock.advance(50)
    visit()
    clock.advance(59.9)
    _settle()
    assert _peers_in_memory(client, session_id) == 0

    clock.advance(0.2)
    _eventually(lambda: _room(client, session_id) is None)


# --- Akzeptanz: Schließen der Sitzung trennt die Clients -----------------


@pytest.mark.parametrize("closed_by", ["close", "delete_book"])
def test_closing_the_session_sends_bye_and_closes_connections(
    client: TestClient, db: DbSession, writes: list[int], closed_by: str
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)
    session_id = started.session_id

    with _pair(client, started, book_id) as (reader, listener):
        _turn(reader, 1)
        for ws in (reader, listener):
            assert ws.receive_json() == _state(book_id, 1, 2)
        _eventually(lambda: writes == [1])
        # Seite 2 käme erst nach 5 Sekunden in die Datenbank.
        _turn(reader, 2)
        for ws in (reader, listener):
            assert ws.receive_json() == _state(book_id, 2, 2)

        if closed_by == "close":
            _close(client, session_id)
        else:
            assert client.delete(f"/api/books/{book_id}", headers=OWNER).status_code == 204

        for ws in (reader, listener):
            assert ws.receive_json() == BYE
            _assert_closed(ws)

    assert _room(client, session_id) is None
    # Beim Schließen des Raums geht die aktuelle Seite in die Datenbank.
    _eventually(lambda: writes == [1, 2])
    assert _current_page(db, session_id) == 2

    with _ws(client, session_id) as ws:
        assert _join(ws, started.reader) == {"type": "error", "code": "session_closed"}
        _assert_closed(ws)


def test_closing_one_session_leaves_other_rooms_alone(client: TestClient, db: DbSession) -> None:
    book_id = _book(db)
    first, second = _start(client, book_id), _start(client, book_id)

    with _ws(client, first.session_id) as closed, _ws(client, second.session_id) as kept:
        _join(closed, first.reader)
        _join(kept, second.reader)
        _close(client, first.session_id)

        assert closed.receive_json() == BYE
        _assert_closed(closed)
        _turn(kept, 1)
        assert kept.receive_json() == _state(book_id, 1, 1)


# --- Akzeptanz: ohne join nach 10 Sekunden getrennt ----------------------


def test_connection_without_join_is_closed_after_10_seconds(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    started = _start(client, _book(db))

    with _ws(client, started.session_id) as ws:
        clock.advance(9.9)
        # Bis dahin bleibt sie offen; andere Nachrichten zählen nicht als join.
        ws.send_json(WAVE)
        assert ws.receive_json() == MALFORMED
        ws.send_text("kein json")
        assert ws.receive_json() == MALFORMED

        clock.advance(0.2)
        _assert_closed(ws)

    assert _room(client, started.session_id) is None


def test_joined_connection_stays_open_after_10_seconds(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    started = _start(client, _book(db))

    with _ws(client, started.session_id) as ws:
        clock.advance(5)
        _join(ws, started.listener)
        clock.advance(30)
        ws.send_json(WAVE)
        assert ws.receive_json() == WAVE


def test_bye_before_join_closes_the_connection(client: TestClient, db: DbSession) -> None:
    started = _start(client, _book(db))

    with _ws(client, started.session_id) as ws:
        ws.send_json({"type": "bye", "reason": "closed"})
        _assert_closed(ws)

    assert _room(client, started.session_id) is None


# --- Akzeptanz: turn außerhalb des Buchs ---------------------------------


def test_turn_outside_the_book_is_malformed_and_changes_nothing(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(db, pages=3)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        _turn(reader, 1)
        for ws in (reader, listener):
            assert ws.receive_json() == _state(book_id, 1, 2)

        for page in (3, -1, 10**30):
            _turn(reader, page)
            assert reader.receive_json() == MALFORMED

        # Der Zuhörer hat nichts erhalten, die Seite ist unverändert, beide bleiben verbunden.
        with _ws(client, started.session_id) as third:
            assert _join(third, started.listener) == _state(book_id, 1, 3)
            for ws in (reader, listener):
                assert ws.receive_json() == _state(book_id, 1, 3)
            third.close()
        for ws in (reader, listener):
            assert ws.receive_json() == _state(book_id, 1, 2)
        _turn(reader, 2)
        assert listener.receive_json() == _state(book_id, 2, 2)


def test_pages_added_during_the_session_count_from_the_next_join(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(db, pages=2)
    started = _start(client, book_id)

    with _ws(client, started.session_id) as reader:
        _join(reader, started.reader)
        repo.append_pages(db, repo.get_or_create_owner(db).id, book_id, [NewPage(64, 48)])
        _turn(reader, 2)
        assert reader.receive_json() == MALFORMED

        with _ws(client, started.session_id) as listener:
            _join(listener, started.listener)
            reader.receive_json()
            _turn(reader, 2)
            assert reader.receive_json() == _state(book_id, 2, 2)


# --- join -----------------------------------------------------------------


def test_join_with_unusable_token_gets_error_and_is_closed(
    client: TestClient, db: DbSession, set_clock: Callable[[datetime], None]
) -> None:
    book_id = _book(db)
    start = utcnow()
    a, b, c = (_start(client, book_id) for _ in range(3))
    _close(client, c.session_id)

    def refused(session_id: str, token: str) -> str:
        with _ws(client, session_id) as ws:
            reply = _join(ws, token)
            _assert_closed(ws)
        assert set(reply) == {"type", "code"}
        assert reply["type"] == "error"
        code: str = reply["code"]
        return code

    assert refused(a.session_id, "unbekannt") == "invalid_token"
    assert refused(a.session_id, TOKEN) == "invalid_token"
    assert refused(a.session_id, b.reader) == "invalid_token"
    assert refused("unbekannt", a.reader) == "invalid_token"
    assert refused(c.session_id, c.listener) == "session_closed"
    # Ein Token einer anderen Sitzung ist invalid_token, auch wenn sie geschlossen ist ...
    assert refused(a.session_id, c.reader) == "invalid_token"

    set_clock(start + timedelta(hours=4, minutes=1))
    assert refused(a.session_id, a.reader) == "expired_token"
    # ... oder wenn er abgelaufen ist.
    assert refused(a.session_id, b.listener) == "invalid_token"

    for started in (a, b, c):
        assert _room(client, started.session_id) is None


# --- malformed ------------------------------------------------------------


@pytest.mark.parametrize(
    "raw",
    [
        "kein json",
        "[]",
        '"turn"',
        '{"page": 1}',
        '{"type": "blättern"}',
        '{"type": "turn"}',
        '{"type": "turn", "page": "2"}',
        '{"type": "turn", "page": 2.0}',
        '{"type": "turn", "page": true}',
        '{"type": "turn", "page": 2, "von": "mir"}',
        '{"type": "point", "x": 0.5}',
        '{"type": "point", "x": 1.01, "y": 0.5}',
        '{"type": "point", "x": 0.5, "y": -0.01}',
        '{"type": "point", "x": NaN, "y": 0.5}',
        '{"type": "point", "x": "0.5", "y": 0.5}',
        '{"type": "wave", "laut": true}',
        '{"type": "bye"}',
        '{"type": "bye", "reason": "müde"}',
        '{"type": "state", "book_id": "x", "page": 1, "peers": 1}',
    ],
)
def test_invalid_message_is_malformed_and_keeps_connection_and_state(
    client: TestClient, db: DbSession, raw: str
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        reader.send_text(raw)
        assert reader.receive_json() == MALFORMED

        _turn(reader, 1)
        assert reader.receive_json() == _state(book_id, 1, 2)
        assert listener.receive_json() == _state(book_id, 1, 2)


def test_binary_frame_and_second_join_are_malformed(client: TestClient, db: DbSession) -> None:
    book_id = _book(db)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        reader.send_bytes(b'{"type": "turn", "page": 1}')
        assert reader.receive_json() == MALFORMED
        reader.send_json({"type": "join", "token": started.reader})
        assert reader.receive_json() == MALFORMED

        _turn(reader, 1)
        assert listener.receive_json() == _state(book_id, 1, 2)


# --- point, wave, bye -----------------------------------------------------


def test_point_and_wave_reach_everyone_in_the_room(client: TestClient, db: DbSession) -> None:
    book_id = _book(db)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        reader.send_json({"type": "point", "x": 0.42, "y": 0.31})
        for ws in (reader, listener):
            assert ws.receive_json() == {"type": "point", "x": 0.42, "y": 0.31}

        reader.send_json({"type": "point", "x": 0, "y": 1})
        for ws in (reader, listener):
            assert ws.receive_json() == {"type": "point", "x": 0, "y": 1}

        for sender in (listener, reader):
            sender.send_json(WAVE)
            for ws in (reader, listener):
                assert ws.receive_json() == WAVE


def test_bye_from_client_leaves_the_room_and_closes_only_its_connection(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(db)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as (reader, listener):
        listener.send_json({"type": "bye", "reason": "closed"})
        _assert_closed(listener)
        assert reader.receive_json() == _state(book_id, 0, 1)

        _turn(reader, 1)
        assert reader.receive_json() == _state(book_id, 1, 1)


# --- Kein Token in den Logs -----------------------------------------------


def test_tokens_never_appear_in_logs(
    client: TestClient,
    db: DbSession,
    caplog: pytest.LogCaptureFixture,
    capfd: pytest.CaptureFixture[str],
    set_clock: Callable[[datetime], None],
) -> None:
    caplog.set_level(logging.DEBUG)
    book_id = _book(db)
    a, b = _start(client, book_id), _start(client, book_id)
    tokens = [a.reader, a.listener, b.reader, b.listener]

    with _pair(client, a, book_id) as (reader, listener):
        _turn(reader, 1)
        for ws in (reader, listener):
            ws.receive_json()
        _turn(listener, 2)
        listener.send_json({"type": "join", "token": a.listener})
        assert listener.receive_json() == MALFORMED
        listener.send_json({"type": "join", "token": a.reader, "x": 1})
        assert listener.receive_json() == MALFORMED
        with _ws(client, a.session_id) as other:
            assert _join(other, b.reader)["code"] == "invalid_token"
        _close(client, a.session_id)
        for ws in (reader, listener):
            assert ws.receive_json() == BYE

    set_clock(utcnow() + timedelta(hours=5))
    with _ws(client, b.session_id) as late:
        assert _join(late, b.reader)["code"] == "expired_token"

    server_records = [r for r in caplog.records if not r.name.startswith("httpx2")]
    server_log = "\n".join(caplog.handler.format(record) for record in server_records)
    # Die Suche läuft über echte Einträge: Der verworfene turn steht darin.
    assert f"message_rejected session_id={a.session_id} role=listener" in server_log
    out, err = capfd.readouterr()
    for token in tokens:
        assert token not in server_log
        assert token not in out
        assert token not in err
