import asyncio
import io
import logging
import signal
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from anyio.from_thread import BlockingPortal
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session as DbSession
from starlette.testclient import WebSocketTestSession

from app import events, images, invites, rooms
from app import repository as repo
from app.auth import OWNER_COOKIE
from app.config import get_settings
from app.db import make_engine
from app.main import app
from app.models import Book, Owner, Session, utcnow
from app.repository import NewPage

TOKEN = "test-owner-token"
OWNER = {"Authorization": f"Bearer {TOKEN}"}
BASE_URL = "https://testserver"
INVITE_PREFIX = f"{BASE_URL}/invite/"
MALFORMED = {"type": "error", "code": "malformed"}
SHELF = {"type": "shelf"}
WAVE = {"type": "wave"}
POINT = {"type": "point", "x": 0.42, "y": 0.31}
HANG_SECONDS = 20
TITLE = "Der Grüffelo"
OTHER_TITLE = "Das Grüffelokind"
EMPTY_TITLE = "Noch ohne Seiten"
FOREIGN_TITLE = "Fremdes Buch"


class Started(NamedTuple):
    session_id: str
    reader: str
    listener: str


class Clock:
    """Eine angehaltene Uhr für die Ereignisschleife (wie in test_sync.py)."""

    def __init__(self, portal: BlockingPortal) -> None:
        self._loop = portal.call(asyncio.get_running_loop)
        self._now = self._loop.time()
        self._loop.time = lambda: self._now  # type: ignore[method-assign]

    def advance(self, seconds: float) -> None:
        self._now += seconds
        self._loop.call_soon_threadsafe(lambda: None)


class BlockedWrites:
    """Hält jedes Schreiben der aktuellen Seite an, bis der Test es freigibt."""

    def __init__(self) -> None:
        self.entered = threading.Event()
        self.release = threading.Event()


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
def blocked_writes(monkeypatch: pytest.MonkeyPatch) -> BlockedWrites:
    blocked = BlockedWrites()
    original = repo.set_current_page

    def wait_then_write(db: DbSession, session_id: str, page: int) -> Any:
        blocked.entered.set()
        assert blocked.release.wait(HANG_SECONDS)
        return original(db, session_id, page)

    monkeypatch.setattr(repo, "set_current_page", wait_then_write)
    return blocked


@pytest.fixture
def set_clock(monkeypatch: pytest.MonkeyPatch) -> Callable[[datetime], None]:
    """Stellt die Uhr, nach der Token geprüft werden."""

    def set_to(moment: datetime) -> None:
        monkeypatch.setattr(invites, "utcnow", lambda: moment)

    return set_to


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _jpeg() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), (200, 40, 40)).save(buffer, format="JPEG")
    return buffer.getvalue()


def _book(client: TestClient, title: str = TITLE, pages: int = 1) -> str:
    response = client.post("/api/books", json={"title": title}, headers=OWNER)
    assert response.status_code == 201
    book_id: str = response.json()["id"]
    if pages:
        files = [("files", (f"foto{i}.jpg", _jpeg(), "image/jpeg")) for i in range(pages)]
        upload = client.post(f"/api/books/{book_id}/pages", files=files, headers=OWNER)
        assert upload.status_code == 201
    return book_id


def _foreign_book(db: DbSession, data_dir: Path) -> str:
    """Ein Buch eines anderen owners, mit einer Seite auf der Platte."""
    other = Owner(name="fremd")
    db.add(other)
    db.commit()
    book = repo.create_book(db, other.id, FOREIGN_TITLE)
    repo.append_pages(db, other.id, book.id, [NewPage(64, 48)])
    page = images.render_page(io.BytesIO(_jpeg()))
    images.write_page(images.book_dir(data_dir, book.id), 0, page)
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


def _session(db: DbSession, session_id: str) -> Session:
    db.expire_all()
    session = repo.get_session(db, session_id)
    assert session is not None
    return session


def _state(book_id: str, page: int, peers: int, shelf: bool = False) -> dict[str, Any]:
    return {"type": "state", "book_id": book_id, "page": page, "peers": peers, "shelf": shelf}


def _open(book_id: str) -> dict[str, Any]:
    return {"type": "open", "book_id": book_id}


def _wish(book_id: str) -> dict[str, Any]:
    return {"type": "wish", "book_id": book_id}


def _ws(client: TestClient, session_id: str) -> WebSocketTestSession:
    return client.websocket_connect(f"/ws/{session_id}")


def _join(ws: WebSocketTestSession, token: str) -> dict[str, Any]:
    ws.send_json({"type": "join", "token": token})
    reply: dict[str, Any] = ws.receive_json()
    return reply


def _turn(ws: WebSocketTestSession, page: int) -> None:
    ws.send_json({"type": "turn", "page": page})


def _both(
    sockets: tuple[WebSocketTestSession, WebSocketTestSession], expected: dict[str, Any]
) -> None:
    for ws in sockets:
        assert ws.receive_json() == expected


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


def _room(client: TestClient, session_id: str) -> rooms.Room | None:
    assert client.portal is not None
    return client.portal.call(rooms.current().room, session_id)


def _eventually(check: Callable[[], bool], timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "Zustand nicht erreicht"
        time.sleep(0.01)


def _settle() -> None:
    """Lässt der Anwendung Zeit für fällige Zeitgeber, bevor der Test prüft, dass nichts geschah."""
    time.sleep(0.1)


def _kinds(db: DbSession, session_id: str) -> list[str]:
    db.expire_all()
    return [e.kind for e in repo.list_events(db, session_id)]


def _flushed_kinds(db: DbSession, clock: Clock, session_id: str, expected: list[str]) -> None:
    """Lässt den Puffer des Ereignisprotokolls ablaufen und wartet auf genau diese Arten."""
    clock.advance(events.FLUSH_INTERVAL_SECONDS + 1)
    _eventually(lambda: _kinds(db, session_id) == expected)


def _unknown_route(client: TestClient) -> Any:
    return client.get("/api/gibt-es-nicht").json()


# --- Akzeptanz: Sitzungstoken liest jedes Buch des Owners -----------------


@pytest.mark.parametrize("role", ["reader", "listener"])
def test_session_token_reads_every_book_of_its_owner_but_no_foreign_one(
    client: TestClient, db: DbSession, data_dir: Path, role: str
) -> None:
    book_id = _book(client, pages=2)
    other_id = _book(client, OTHER_TITLE)
    empty_id = _book(client, EMPTY_TITLE, pages=0)
    foreign_id = _foreign_book(db, data_dir)
    started = _start(client, book_id)
    headers = _bearer(started.reader if role == "reader" else started.listener)

    for book in (book_id, other_id, empty_id):
        response = client.get(f"/api/books/{book}", headers=headers)
        assert response.status_code == 200, book
        assert response.json() == client.get(f"/api/books/{book}", headers=OWNER).json()
    for book, pages in ((book_id, 2), (other_id, 1)):
        directory = images.book_dir(data_dir, book)
        for index in range(pages):
            for width in images.WIDTHS:
                media = client.get(f"/media/books/{book}/{index}_{width}.webp", headers=headers)
                assert media.status_code == 200
                assert media.content == images.page_path(directory, index, width).read_bytes()

    unknown_route = _unknown_route(client)
    for url in (
        f"/api/books/{foreign_id}",
        f"/media/books/{foreign_id}/0_480.webp",
        f"/media/books/{other_id}/1_480.webp",
    ):
        response = client.get(url, headers=headers)
        assert response.status_code == 404, url
        assert response.json() == unknown_route, url


@pytest.mark.parametrize("unusable", ["expired", "closed"])
def test_expired_or_closed_session_token_reads_no_book_and_no_shelf(
    client: TestClient, set_clock: Callable[[datetime], None], unusable: str
) -> None:
    book_id = _book(client)
    other_id = _book(client, OTHER_TITLE)
    started = _start(client, book_id)
    if unusable == "closed":
        _close(client, started.session_id)
    else:
        set_clock(utcnow() + timedelta(hours=4, minutes=1))

    unknown_route = _unknown_route(client)
    for token in (started.reader, started.listener):
        for url in (
            f"/api/books/{book_id}",
            f"/media/books/{book_id}/0_480.webp",
            f"/api/books/{other_id}",
            f"/media/books/{other_id}/0_480.webp",
            "/api/shelf",
        ):
            response = client.get(url, headers=_bearer(token))
            assert response.status_code == 404, url
            assert response.json() == unknown_route, url


# --- Akzeptanz: GET /api/shelf --------------------------------------------


def test_shelf_lists_every_book_with_pages_sorted_like_the_book_list(
    client: TestClient, db: DbSession, data_dir: Path
) -> None:
    first = _book(client, "Erstes")
    empty = _book(client, EMPTY_TITLE, pages=0)
    second = _book(client, "Zweites", pages=2)
    oldest = _book(client, "Ältestes")
    _foreign_book(db, data_dir)
    # Zuletzt angelegt, aber am ältesten: Die Reihenfolge kommt aus created_at.
    book = db.get(Book, oldest)
    assert book is not None
    book.created_at = datetime(2026, 1, 1)
    db.add(book)
    db.commit()
    started = _start(client, second)

    books = client.get("/api/books", headers=OWNER).json()
    assert [b["id"] for b in books] == [oldest, first, empty, second]
    for token in (started.reader, started.listener):
        response = client.get("/api/shelf", headers=_bearer(token))
        assert response.status_code == 200
        assert response.json() == [b for b in books if b["id"] != empty]


def test_shelf_without_session_token_answers_404(client: TestClient) -> None:
    _start(client, _book(client))
    unknown_route = _unknown_route(client)

    for headers in ({}, OWNER, {"Authorization": "Bearer falsch"}, {"Authorization": TOKEN}):
        response = client.get("/api/shelf", headers=headers)
        assert response.status_code == 404, headers
        assert response.json() == unknown_route, headers
    client.cookies.set(OWNER_COOKIE, TOKEN)
    response = client.get("/api/shelf")
    assert response.status_code == 404
    assert response.json() == unknown_route


# --- Akzeptanz: shelf öffnet das Regal für alle ---------------------------


def test_shelf_of_reader_sends_open_shelf_to_everyone_and_to_a_later_join(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(client, pages=3)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as pair:
        reader, listener = pair
        _turn(reader, 2)
        _both(pair, _state(book_id, 2, 2))
        reader.send_json(SHELF)
        # Buch und Seite bleiben die des zuletzt gelesenen Buchs.
        _both(pair, _state(book_id, 2, 2, shelf=True))

        # Ist das Regal schon offen, ändert sich nichts: Als Nächstes kommt das wave an.
        reader.send_json(SHELF)
        reader.send_json(WAVE)
        _both(pair, WAVE)

        with _ws(client, started.session_id) as later:
            assert _join(later, started.listener) == _state(book_id, 2, 3, shelf=True)
            _both(pair, _state(book_id, 2, 3, shelf=True))

    assert _session(db, started.session_id).book_id == book_id


def test_shelf_with_extra_fields_is_malformed(client: TestClient) -> None:
    book_id = _book(client)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as pair:
        reader, _ = pair
        for raw in ('{"type": "shelf", "open": true}', '{"type": "shelf", "book_id": "x"}'):
            reader.send_text(raw)
            assert reader.receive_json() == MALFORMED
        reader.send_json(WAVE)
        _both(pair, WAVE)


# --- Akzeptanz: Zuhörer öffnet weder Regal noch Buch ----------------------


def test_shelf_and_open_of_listener_are_dropped_and_logged(
    client: TestClient, db: DbSession, clock: Clock, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    book_id = _book(client, pages=3)
    other_id = _book(client, OTHER_TITLE)
    started = _start(client, book_id)
    session_id = started.session_id

    with _pair(client, started, book_id) as pair:
        reader, listener = pair
        listener.send_json(SHELF)
        listener.send_json(_open(other_id))
        listener.send_json(_open(book_id))
        # Keine Fehlermeldung, kein neuer Zustand: Als Nächstes kommt das wave an.
        listener.send_json(WAVE)
        _both(pair, WAVE)

        # Auch bei offenem Regal öffnet der Zuhörer kein Buch.
        reader.send_json(SHELF)
        _both(pair, _state(book_id, 0, 2, shelf=True))
        listener.send_json(_open(other_id))
        listener.send_json(WAVE)
        _both(pair, WAVE)

        _flushed_kinds(db, clock, session_id, ["session_start"])
        with _ws(client, session_id) as later:
            assert _join(later, started.listener) == _state(book_id, 0, 3, shelf=True)

    assert _session(db, session_id).book_id == book_id
    rejected = [record for record in caplog.records if record.name == "app.sync"]
    assert [record.getMessage() for record in rejected] == [
        f"message_rejected session_id={session_id} role=listener"
    ] * 4
    for record in rejected:
        assert record.levelno == logging.WARNING
        assert (record.event, record.session_id, record.role) == (
            "message_rejected",
            session_id,
            "listener",
        )


# --- Akzeptanz: open mit einem anderen Buch -------------------------------


def test_open_of_another_book_switches_the_session_at_once(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(client, pages=3)
    other_id = _book(client, OTHER_TITLE, pages=2)
    started = _start(client, book_id)
    session_id = started.session_id

    with _pair(client, started, book_id) as pair:
        reader, _ = pair
        _turn(reader, 2)
        _both(pair, _state(book_id, 2, 2))
        reader.send_json(SHELF)
        _both(pair, _state(book_id, 2, 2, shelf=True))

        reader.send_json(_open(other_id))
        _both(pair, _state(other_id, 0, 2))

        # Sofort in der Datenbank, nicht erst nach Regel 5.
        session = _session(db, session_id)
        assert (session.book_id, session.current_page) == (other_id, 0)
        for token, role in ((started.reader, "reader"), (started.listener, "listener")):
            invite = client.get("/api/invite", headers=_bearer(token))
            assert invite.json() == {"session_id": session_id, "book_id": other_id, "role": role}
        _flushed_kinds(db, clock, session_id, ["session_start", "page_turn", "book_change"])

        with _ws(client, session_id) as later:
            assert _join(later, started.listener) == _state(other_id, 0, 3)
            _both(pair, _state(other_id, 0, 3))


def test_open_of_another_book_works_with_closed_shelf_too(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(client, pages=3)
    other_id = _book(client, OTHER_TITLE, pages=2)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as pair:
        reader, _ = pair
        _turn(reader, 1)
        _both(pair, _state(book_id, 1, 2))
        reader.send_json(_open(other_id))
        _both(pair, _state(other_id, 0, 2))

    assert _session(db, started.session_id).book_id == other_id


def test_book_of_the_session_is_deleted_only_with_the_book_it_shows(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(client)
    other_id = _book(client, OTHER_TITLE)
    started = _start(client, book_id)

    with _ws(client, started.session_id) as reader:
        _join(reader, started.reader)
        reader.send_json(_open(other_id))
        assert reader.receive_json() == _state(other_id, 0, 1)

        # Das zuerst gelesene Buch zu löschen, schließt die Sitzung nicht mehr ...
        assert client.delete(f"/api/books/{book_id}", headers=OWNER).status_code == 204
        reader.send_json(WAVE)
        assert reader.receive_json() == WAVE
        # ... das gerade gelesene schon.
        assert client.delete(f"/api/books/{other_id}", headers=OWNER).status_code == 204
        assert reader.receive_json() == {"type": "bye", "reason": "session_closed"}

    assert _session(db, started.session_id).status == "closed"


# --- Akzeptanz: kein veraltetes Speichern nach dem Buchwechsel ------------


def test_pending_save_of_the_old_page_does_not_overwrite_the_new_book(
    client: TestClient, db: DbSession, clock: Clock, writes: list[int]
) -> None:
    book_id = _book(client, pages=5)
    other_id = _book(client, OTHER_TITLE, pages=3)
    started = _start(client, book_id)
    session_id = started.session_id

    with _ws(client, session_id) as reader:
        _join(reader, started.reader)
        _turn(reader, 1)
        reader.receive_json()
        _eventually(lambda: writes == [1])
        # Seite 3 käme erst nach 5 Sekunden in die Datenbank.
        _turn(reader, 3)
        assert reader.receive_json() == _state(book_id, 3, 1)

        reader.send_json(SHELF)
        reader.receive_json()
        reader.send_json(_open(other_id))
        assert reader.receive_json() == _state(other_id, 0, 1)

        clock.advance(10)
        _settle()
        assert writes == [1]
        session = _session(db, session_id)
        assert (session.book_id, session.current_page) == (other_id, 0)

        # Regel 5 gilt nach einem Wechsel weiter; der Wechsel zählt als Schreiben.
        reader.send_json(SHELF)
        reader.receive_json()
        reader.send_json(_open(book_id))
        assert reader.receive_json() == _state(book_id, 0, 1)
        _turn(reader, 2)
        assert reader.receive_json() == _state(book_id, 2, 1)
        clock.advance(4.9)
        _settle()
        assert writes == [1]
        clock.advance(0.2)
        _eventually(lambda: writes == [1, 2])

    session = _session(db, session_id)
    assert (session.book_id, session.current_page) == (book_id, 2)


def test_running_save_of_the_old_page_ends_before_the_book_change(
    client: TestClient, db: DbSession, blocked_writes: BlockedWrites
) -> None:
    book_id = _book(client, pages=5)
    other_id = _book(client, OTHER_TITLE, pages=3)
    started = _start(client, book_id)
    session_id = started.session_id

    with _ws(client, session_id) as reader:
        _join(reader, started.reader)
        _turn(reader, 3)
        assert reader.receive_json() == _state(book_id, 3, 1)
        # Seite 3 wird gerade geschrieben ...
        assert blocked_writes.entered.wait(2)

        reader.send_json(SHELF)
        assert reader.receive_json() == _state(book_id, 3, 1, shelf=True)
        reader.send_json(_open(other_id))
        _settle()
        # ... und der Wechsel wartet darauf.
        assert _session(db, session_id).book_id == book_id

        blocked_writes.release.set()
        assert reader.receive_json() == _state(other_id, 0, 1)
        session = _session(db, session_id)
        assert (session.book_id, session.current_page) == (other_id, 0)


# --- Akzeptanz: open mit dem aktuellen Buch -------------------------------


def test_open_of_the_current_book_only_closes_the_shelf(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(client, pages=3)
    _book(client, OTHER_TITLE)
    started = _start(client, book_id)
    session_id = started.session_id

    with _pair(client, started, book_id) as pair:
        reader, _ = pair
        _turn(reader, 2)
        _both(pair, _state(book_id, 2, 2))
        reader.send_json(SHELF)
        _both(pair, _state(book_id, 2, 2, shelf=True))

        reader.send_json(_open(book_id))
        _both(pair, _state(book_id, 2, 2))

        # Bei geschlossenem Regal ändert es nichts: Als Nächstes kommt das wave an.
        reader.send_json(_open(book_id))
        reader.send_json(WAVE)
        _both(pair, WAVE)
        _turn(reader, 1)
        _both(pair, _state(book_id, 1, 2))

        _flushed_kinds(db, clock, session_id, ["session_start", "page_turn", "page_turn"])

    assert _session(db, session_id).book_id == book_id


# --- Akzeptanz: unbrauchbares open und wish -------------------------------


UNUSABLE = ["fremd", "unbekannt", "ohne-seiten", "leere-kennung", "zahl", "null", "liste", "ohne"]


@pytest.mark.parametrize("kind", ["open", "wish"])
@pytest.mark.parametrize("unusable", [*UNUSABLE, "zusätzlich"])
def test_open_and_wish_with_unusable_book_are_malformed_and_change_nothing(
    client: TestClient, db: DbSession, data_dir: Path, clock: Clock, kind: str, unusable: str
) -> None:
    book_id = _book(client, pages=3)
    other_id = _book(client, OTHER_TITLE)
    empty_id = _book(client, EMPTY_TITLE, pages=0)
    foreign_id = _foreign_book(db, data_dir)
    message: dict[str, Any] = {
        "fremd": {"type": kind, "book_id": foreign_id},
        "unbekannt": {"type": kind, "book_id": str(uuid.uuid4())},
        "ohne-seiten": {"type": kind, "book_id": empty_id},
        "leere-kennung": {"type": kind, "book_id": ""},
        "zahl": {"type": kind, "book_id": 5},
        "null": {"type": kind, "book_id": None},
        "liste": {"type": kind, "book_id": [other_id]},
        "ohne": {"type": kind},
        "zusätzlich": {"type": kind, "book_id": other_id, "page": 0},
    }[unusable]
    started = _start(client, book_id)
    session_id = started.session_id

    with _pair(client, started, book_id) as pair:
        reader, listener = pair
        _turn(reader, 2)
        _both(pair, _state(book_id, 2, 2))
        reader.send_json(SHELF)
        _both(pair, _state(book_id, 2, 2, shelf=True))

        # Einen Wunsch darf jede Rolle senden, also auch falsch.
        for sender in (reader, listener) if kind == "wish" else (reader,):
            sender.send_json(message)
            assert sender.receive_json() == MALFORMED

        # Niemand hat sonst etwas erhalten, beide bleiben verbunden.
        reader.send_json(WAVE)
        _both(pair, WAVE)
        with _ws(client, session_id) as later:
            assert _join(later, started.listener) == _state(book_id, 2, 3, shelf=True)
        _flushed_kinds(db, clock, session_id, ["session_start", "page_turn", "disconnect"])

    session = _session(db, session_id)
    assert session.book_id == book_id


# --- Akzeptanz: wish -------------------------------------------------------


def test_wish_with_open_shelf_reaches_everyone_and_is_no_event(
    client: TestClient, db: DbSession, clock: Clock
) -> None:
    book_id = _book(client, pages=3)
    other_id = _book(client, OTHER_TITLE)
    started = _start(client, book_id)
    session_id = started.session_id

    with _pair(client, started, book_id) as pair:
        reader, listener = pair
        # Bei geschlossenem Regal gilt kein Wunsch.
        for sender in (listener, reader):
            sender.send_json(_wish(other_id))
            assert sender.receive_json() == MALFORMED

        reader.send_json(SHELF)
        _both(pair, _state(book_id, 0, 2, shelf=True))
        for sender, wished in ((listener, other_id), (reader, book_id), (listener, book_id)):
            sender.send_json(_wish(wished))
            _both(pair, {"type": "wish", "book_id": wished})

        _flushed_kinds(db, clock, session_id, ["session_start"])
        # Ein Wunsch ändert den Zustand nicht.
        with _ws(client, session_id) as later:
            assert _join(later, started.listener) == _state(book_id, 0, 3, shelf=True)
            _both(pair, _state(book_id, 0, 3, shelf=True))
            later.send_json({"type": "bye", "reason": "closed"})
        _both(pair, _state(book_id, 0, 2, shelf=True))

        # Nach dem Öffnen ist das Regal zu, und Wünsche gelten nicht mehr.
        reader.send_json(_open(other_id))
        _both(pair, _state(other_id, 0, 2))
        listener.send_json(_wish(book_id))
        assert listener.receive_json() == MALFORMED

    assert _session(db, session_id).book_id == other_id


# --- Akzeptanz: turn und point bei offenem Regal --------------------------


def test_turn_and_point_are_malformed_while_the_shelf_is_open(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(client, pages=3)
    other_id = _book(client, OTHER_TITLE, pages=5)
    started = _start(client, book_id)

    with _pair(client, started, book_id) as pair:
        reader, listener = pair
        reader.send_json(SHELF)
        _both(pair, _state(book_id, 0, 2, shelf=True))

        _turn(reader, 1)
        assert reader.receive_json() == MALFORMED
        reader.send_json(POINT)
        assert reader.receive_json() == MALFORMED
        # Ein Zuhörer bekommt nach Regel 1 kein malformed; wave geht weiter.
        _turn(listener, 1)
        listener.send_json(POINT)
        for sender in (listener, reader):
            sender.send_json(WAVE)
            _both(pair, WAVE)

        # Nach dem Wechsel gelten die Seiten des neuen Buchs.
        reader.send_json(_open(other_id))
        _both(pair, _state(other_id, 0, 2))
        _turn(reader, 4)
        _both(pair, _state(other_id, 4, 2))
        _turn(reader, 5)
        assert reader.receive_json() == MALFORMED
        reader.send_json(POINT)
        _both(pair, POINT)

        # Und zurück: wieder die des ersten.
        reader.send_json(SHELF)
        _both(pair, _state(other_id, 4, 2, shelf=True))
        reader.send_json(_open(book_id))
        _both(pair, _state(book_id, 0, 2))
        _turn(reader, 3)
        assert reader.receive_json() == MALFORMED
        _turn(reader, 2)
        _both(pair, _state(book_id, 2, 2))


# --- Akzeptanz: Neustart bei offenem Regal --------------------------------


def test_restart_with_open_shelf_joins_the_last_opened_book_with_closed_shelf(
    data_dir: Path,
) -> None:
    with TestClient(app, base_url=BASE_URL) as client:
        book_id = _book(client)
        other_id = _book(client, OTHER_TITLE, pages=3)
        started = _start(client, book_id)
        session_id = started.session_id
        with _ws(client, session_id) as reader:
            _join(reader, started.reader)
            reader.send_json(SHELF)
            assert reader.receive_json() == _state(book_id, 0, 1, shelf=True)
            reader.send_json(_open(other_id))
            assert reader.receive_json() == _state(other_id, 0, 1)
            _turn(reader, 2)
            assert reader.receive_json() == _state(other_id, 2, 1)
            reader.send_json(SHELF)
            assert reader.receive_json() == _state(other_id, 2, 1, shelf=True)
        room = _room(client, session_id)
        assert room is not None and room.shelf

    with TestClient(app, base_url=BASE_URL) as client:
        with _ws(client, session_id) as listener:
            assert _join(listener, started.listener) == _state(other_id, 2, 1)


# --- Akzeptanz: keine Titel, Token oder Buchkennungen im Log --------------


def test_no_log_entry_holds_a_title_a_token_or_a_book_id(
    client: TestClient,
    db: DbSession,
    data_dir: Path,
    caplog: pytest.LogCaptureFixture,
    capfd: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    book_id = _book(client)
    other_id = _book(client, OTHER_TITLE)
    empty_id = _book(client, EMPTY_TITLE, pages=0)
    foreign_id = _foreign_book(db, data_dir)
    started = _start(client, book_id)
    tokens = [started.reader, started.listener]

    for token in tokens:
        assert client.get("/api/shelf", headers=_bearer(token)).status_code == 200
        assert client.get(f"/api/books/{other_id}", headers=_bearer(token)).status_code == 200
        media = client.get(f"/media/books/{other_id}/0_1080.webp", headers=_bearer(token))
        assert media.status_code == 200
        assert client.get(f"/api/books/{foreign_id}", headers=_bearer(token)).status_code == 404

    with _pair(client, started, book_id) as pair:
        reader, listener = pair
        listener.send_json(SHELF)
        listener.send_json(_open(other_id))
        reader.send_json(SHELF)
        _both(pair, _state(book_id, 0, 2, shelf=True))
        listener.send_json(_wish(other_id))
        _both(pair, _wish(other_id))
        for unusable in (foreign_id, empty_id):
            reader.send_json(_wish(unusable))
            assert reader.receive_json() == MALFORMED
            reader.send_json(_open(unusable))
            assert reader.receive_json() == MALFORMED
        reader.send_json(_open(other_id))
        _both(pair, _state(other_id, 0, 2))
        listener.send_json(_open(book_id))
        listener.send_json(WAVE)
        _both(pair, WAVE)

    server_records = [r for r in caplog.records if not r.name.startswith("httpx2")]
    server_log = "\n".join(caplog.handler.format(record) for record in server_records)
    # Die Suche läuft über echte Einträge: Die verworfenen Nachrichten stehen darin.
    assert server_log.count("message_rejected") >= 3
    out, err = capfd.readouterr()
    secrets = [TITLE, OTHER_TITLE, EMPTY_TITLE, FOREIGN_TITLE, *tokens]
    for secret in [*secrets, book_id, other_id, empty_id, foreign_id]:
        assert secret not in server_log
        assert secret not in out
        assert secret not in err
