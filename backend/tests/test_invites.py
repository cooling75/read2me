import hashlib
import io
import logging
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session as DbSession
from sqlmodel import select

from app import images, invites
from app import main as main_module
from app import repository as repo
from app.auth import OWNER_COOKIE
from app.config import ConfigError, get_settings
from app.db import make_engine
from app.main import app
from app.models import Invite, Owner, Session, utcnow
from app.repository import NewPage

TOKEN = "test-owner-token"
OWNER = {"Authorization": f"Bearer {TOKEN}"}
BASE_URL = "https://testserver"
INVITE_PREFIX = f"{BASE_URL}/invite/"
INDEX_HTML = "<!doctype html><title>read2me</title>"


class Started(NamedTuple):
    session_id: str
    reader: str
    listener: str


@pytest.fixture
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("OWNER_TOKEN", TOKEN)
    monkeypatch.setenv("BASE_URL", BASE_URL)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("INVITE_TTL_HOURS", raising=False)
    get_settings.cache_clear()
    yield tmp_path / "data"
    get_settings.cache_clear()


@pytest.fixture
def frontend(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Ein gebautes Frontend; lokal fehlt es sonst."""
    static = tmp_path / "static"
    static.mkdir()
    (static / "index.html").write_text(INDEX_HTML)
    monkeypatch.setattr(main_module, "STATIC_DIR", static)
    return static


@pytest.fixture
def client(data_dir: Path, frontend: Path) -> Iterator[TestClient]:
    with TestClient(app, base_url=BASE_URL) as client:
        yield client


@pytest.fixture
def db(client: TestClient, data_dir: Path) -> Iterator[DbSession]:
    engine = make_engine(data_dir)
    with DbSession(engine) as session:
        yield session
    engine.dispose()


@pytest.fixture
def set_clock(monkeypatch: pytest.MonkeyPatch) -> Callable[[datetime], None]:
    """Stellt die Uhr, nach der Token angelegt und geprüft werden."""

    def set_to(moment: datetime) -> None:
        monkeypatch.setattr(invites, "utcnow", lambda: moment)

    return set_to


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _jpeg() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), (200, 40, 40)).save(buffer, format="JPEG")
    return buffer.getvalue()


def _book(client: TestClient, title: str = "Der Grüffelo", pages: int = 1) -> str:
    response = client.post("/api/books", json={"title": title}, headers=OWNER)
    assert response.status_code == 201
    book_id: str = response.json()["id"]
    files = [("files", (f"foto{i}.jpg", _jpeg(), "image/jpeg")) for i in range(pages)]
    upload = client.post(f"/api/books/{book_id}/pages", files=files, headers=OWNER)
    assert upload.status_code == 201
    return book_id


def _start(client: TestClient, book_id: str) -> Started:
    response = client.post("/api/sessions", json={"book_id": book_id}, headers=OWNER)
    assert response.status_code == 201
    return _started(response.json())


def _started(body: dict[str, str]) -> Started:
    assert body["reader_url"].startswith(INVITE_PREFIX)
    assert body["invite_url"].startswith(INVITE_PREFIX)
    return Started(
        body["session_id"],
        reader=body["reader_url"].removeprefix(INVITE_PREFIX),
        listener=body["invite_url"].removeprefix(INVITE_PREFIX),
    )


def _close(client: TestClient, session_id: str) -> httpx.Response:
    return client.post(f"/api/sessions/{session_id}/close", headers=OWNER)


def _foreign_book(db: DbSession, data_dir: Path) -> tuple[str, str]:
    """owner_id und Buch eines anderen owners, mit einer Seite auf der Platte."""
    other = Owner(name="fremd")
    db.add(other)
    db.commit()
    book = repo.create_book(db, other.id, "Fremdes Buch")
    repo.append_pages(db, other.id, book.id, [NewPage(64, 48)])
    page = images.render_page(io.BytesIO(_jpeg()))
    images.write_page(images.book_dir(data_dir, book.id), 0, page)
    return other.id, book.id


def _token_responses(client: TestClient, token: str, book_id: str) -> dict[str, httpx.Response]:
    """Alle HTTP-Stellen, die einen Sitzungstoken annehmen."""
    headers = _bearer(token)
    return {
        "/invite/{token}": client.get(f"/invite/{token}"),
        "/api/invite": client.get("/api/invite", headers=headers),
        "/api/books/{book_id}": client.get(f"/api/books/{book_id}", headers=headers),
        "/media": client.get(f"/media/books/{book_id}/0_480.webp", headers=headers),
    }


def _assert_accepted(client: TestClient, token: str, book_id: str) -> None:
    for where, response in _token_responses(client, token, book_id).items():
        assert response.status_code == 200, where


def _assert_rejected(client: TestClient, token: str, book_id: str) -> None:
    unknown_route = client.get("/api/gibt-es-nicht").json()
    for where, response in _token_responses(client, token, book_id).items():
        assert response.status_code == 404, where
        assert response.json() == unknown_route, where


def _session(db: DbSession, session_id: str) -> Session:
    db.expire_all()
    session = repo.get_session(db, session_id)
    assert session is not None
    return session


# --- Sitzung anlegen -----------------------------------------------------


def test_create_session_returns_links_for_reader_and_listener(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(client)

    response = client.post("/api/sessions", json={"book_id": book_id}, headers=OWNER)

    assert response.status_code == 201
    assert set(response.json()) == {"session_id", "reader_url", "invite_url"}
    started = _started(response.json())
    assert started.reader != started.listener
    # 32 Byte aus secrets.token_urlsafe ergeben 43 Zeichen.
    assert len(started.reader) == len(started.listener) == 43
    session = _session(db, started.session_id)
    assert (session.book_id, session.status, session.closed_at) == (book_id, "open", None)


def test_only_the_hash_of_each_token_is_stored(
    client: TestClient, db: DbSession, data_dir: Path
) -> None:
    started = _start(client, _book(client))

    stored = {invite.token_hash: invite.role for invite in db.exec(select(Invite))}

    assert stored == {_hash(started.reader): "reader", _hash(started.listener): "listener"}
    database = (data_dir / "read2me.db").read_bytes()
    assert started.reader.encode() not in database
    assert started.listener.encode() not in database


def test_links_start_with_base_url_even_with_trailing_slash(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    book_id = _book(client)
    monkeypatch.setenv("BASE_URL", "https://vorlesen.example/")
    get_settings.cache_clear()

    body = client.post("/api/sessions", json={"book_id": book_id}, headers=OWNER).json()

    for url in (body["reader_url"], body["invite_url"]):
        assert url.startswith("https://vorlesen.example/invite/")
        assert "//invite" not in url


def test_create_session_needs_owner_and_own_book(
    client: TestClient, db: DbSession, data_dir: Path
) -> None:
    _, foreign_id = _foreign_book(db, data_dir)
    own_id = _book(client)

    for book_id, headers in [("unbekannt", OWNER), (foreign_id, OWNER), (own_id, {})]:
        response = client.post("/api/sessions", json={"book_id": book_id}, headers=headers)
        assert response.status_code == 404, book_id

    assert list(db.exec(select(Session))) == []
    assert list(db.exec(select(Invite))) == []


# --- Prüffunktion --------------------------------------------------------


def test_check_token_returns_session_and_role_or_error_code(
    client: TestClient, db: DbSession, set_clock: Callable[[datetime], None]
) -> None:
    book_id = _book(client)
    start = utcnow()
    first, second = _start(client, book_id), _start(client, book_id)

    for token, role in [(first.reader, "reader"), (first.listener, "listener")]:
        access = invites.check_token(db, token)
        assert isinstance(access, invites.Access)
        assert (access.session.id, access.session.book_id, access.role) == (
            first.session_id,
            book_id,
            role,
        )
    assert invites.check_token(db, "unbekannt") == "invalid_token"
    assert invites.check_token(db, TOKEN) == "invalid_token"

    assert _close(client, second.session_id).status_code == 204
    db.expire_all()
    assert invites.check_token(db, second.reader) == "session_closed"

    set_clock(start + timedelta(hours=4, minutes=1))
    assert invites.check_token(db, first.reader) == "expired_token"


# --- Akzeptanz: abgelaufener Token ---------------------------------------


@pytest.mark.parametrize(("setting", "hours"), [(None, 4), ("1", 1), ("24", 24)])
def test_expired_token_is_rejected_with_404(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    set_clock: Callable[[datetime], None],
    setting: str | None,
    hours: int,
) -> None:
    if setting is not None:
        monkeypatch.setenv("INVITE_TTL_HOURS", setting)
        get_settings.cache_clear()
    book_id = _book(client)
    start = utcnow()
    started = _start(client, book_id)

    # Kurz vor Ablauf gilt der Token noch, auch nach der Einlösung über /invite/{token}.
    set_clock(start + timedelta(hours=hours) - timedelta(minutes=1))
    for token in (started.reader, started.listener):
        _assert_accepted(client, token, book_id)
        _assert_accepted(client, token, book_id)

    set_clock(start + timedelta(hours=hours, minutes=1))
    for token in (started.reader, started.listener):
        _assert_rejected(client, token, book_id)


@pytest.mark.parametrize("value", ["0", "-1", "vier", "1.5"])
def test_invalid_invite_ttl_stops_the_start(
    data_dir: Path, monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("INVITE_TTL_HOURS", value)
    get_settings.cache_clear()

    with pytest.raises(ConfigError, match="INVITE_TTL_HOURS"), TestClient(app):
        pass


# --- Akzeptanz: kein Klartext-Token in den Logs --------------------------


def test_plaintext_token_never_appears_in_logs(
    client: TestClient,
    caplog: pytest.LogCaptureFixture,
    capfd: pytest.CaptureFixture[str],
    set_clock: Callable[[datetime], None],
) -> None:
    caplog.set_level(logging.DEBUG)
    book_id, other_id = _book(client), _book(client, "Anderes Buch")
    closed, expired = _start(client, book_id), _start(client, book_id)
    tokens = [*closed[1:], *expired[1:]]

    # Ein ganzer Ablauf: gültig, an falscher Stelle, geschlossen, abgelaufen.
    for token in tokens:
        _assert_accepted(client, token, book_id)
        client.get(f"/api/books/{other_id}", headers=_bearer(token))
        client.delete(f"/api/books/{book_id}", headers=_bearer(token))
        client.post("/api/sessions", json={"book_id": book_id}, headers=_bearer(token))
        client.post(f"/api/sessions/{closed.session_id}/close", headers=_bearer(token))
        client.cookies.set(OWNER_COOKIE, token)
        client.get("/api/books")
        client.cookies.clear()
    _close(client, closed.session_id)
    set_clock(utcnow() + timedelta(hours=5))
    for token in tokens:
        _assert_rejected(client, token, book_id)

    # Der Testclient protokolliert selbst jede URL, also auch /invite/{token}. Das ist
    # nicht der Server, zeigt aber, dass die Suche einen geloggten Token fände.
    client_records = [r for r in caplog.records if r.name.startswith("httpx2")]
    assert any(tokens[0] in record.getMessage() for record in client_records)

    server_records = [r for r in caplog.records if not r.name.startswith("httpx2")]
    server_log = "\n".join(caplog.handler.format(record) for record in server_records)
    out, err = capfd.readouterr()
    for token in tokens:
        assert token not in server_log
        assert token not in out
        assert token not in err


# --- Akzeptanz: Sitzung A gegen Sitzung B --------------------------------


def test_token_for_session_a_does_not_work_for_session_b(client: TestClient) -> None:
    book_a, book_b = _book(client, "Buch A"), _book(client, "Buch B")
    a, b = _start(client, book_a), _start(client, book_b)

    for token in (a.reader, a.listener):
        invite = client.get("/api/invite", headers=_bearer(token)).json()
        assert (invite["session_id"], invite["book_id"]) == (a.session_id, book_a)
        # Das Buch von B liest A seit AP-17 trotzdem: Es gehört demselben Owner (Regal).
        for url in (f"/api/books/{book_b}", f"/media/books/{book_b}/0_480.webp"):
            assert client.get(url, headers=_bearer(token)).status_code == 200, url

    # Schließen von B betrifft nur die Token von B.
    assert _close(client, b.session_id).status_code == 204
    for token in (a.reader, a.listener):
        _assert_accepted(client, token, book_a)
    for token in (b.reader, b.listener):
        _assert_rejected(client, token, book_b)


def test_token_stays_bound_to_its_session_on_the_same_book(client: TestClient) -> None:
    book_id = _book(client)
    a, b = _start(client, book_id), _start(client, book_id)

    for started in (a, b):
        invite = client.get("/api/invite", headers=_bearer(started.reader)).json()
        assert invite["session_id"] == started.session_id

    assert _close(client, a.session_id).status_code == 204
    for token in (a.reader, a.listener):
        _assert_rejected(client, token, book_id)
    for token in (b.reader, b.listener):
        _assert_accepted(client, token, book_id)


# --- Akzeptanz: Buch und Bilder nur für Bücher des Owners der Sitzung -----


@pytest.mark.parametrize("role", ["reader", "listener"])
def test_session_token_opens_book_and_media_only_for_books_of_its_owner(
    client: TestClient, db: DbSession, data_dir: Path, role: str
) -> None:
    book_id = _book(client, pages=2)
    other_id = _book(client, "Anderes Buch")
    _, foreign_id = _foreign_book(db, data_dir)
    started = _start(client, book_id)
    headers = _bearer(started.reader if role == "reader" else started.listener)

    book = client.get(f"/api/books/{book_id}", headers=headers)
    assert book.status_code == 200
    assert book.json() == client.get(f"/api/books/{book_id}", headers=OWNER).json()
    directory = images.book_dir(data_dir, book_id)
    for index in range(2):
        for width in images.WIDTHS:
            media = client.get(f"/media/books/{book_id}/{index}_{width}.webp", headers=headers)
            assert media.status_code == 200
            assert media.content == images.page_path(directory, index, width).read_bytes()
    # Seit AP-17 auch jedes andere Buch des Owners, für das Regal.
    for url in (f"/api/books/{other_id}", f"/media/books/{other_id}/0_480.webp"):
        assert client.get(url, headers=headers).status_code == 200, url

    unknown_route = client.get("/api/gibt-es-nicht").json()
    for url in (
        f"/api/books/{foreign_id}",
        f"/media/books/{foreign_id}/0_480.webp",
        f"/media/books/{book_id}/2_480.webp",
    ):
        response = client.get(url, headers=headers)
        assert response.status_code == 404, url
        assert response.json() == unknown_route, url


def test_session_token_counts_only_in_the_authorization_header(client: TestClient) -> None:
    book_id = _book(client)
    started = _start(client, book_id)

    client.cookies.set(OWNER_COOKIE, started.reader)
    assert client.get(f"/api/books/{book_id}").status_code == 404
    assert client.get(f"/media/books/{book_id}/0_480.webp").status_code == 404
    assert client.get("/api/invite").status_code == 404
    client.cookies.clear()

    no_scheme = {"Authorization": started.reader}
    assert client.get(f"/api/books/{book_id}", headers=no_scheme).status_code == 404
    assert client.get("/api/invite", headers=no_scheme).status_code == 404


# --- Akzeptanz: Sitzungstoken öffnet keinen anderen /api-Endpunkt --------


def _owner_requests(
    book_id: str, page_id: str, session_id: str
) -> list[tuple[str, str, dict[str, Any]]]:
    return [
        ("GET", "/api/books", {}),
        ("POST", "/api/books", {"json": {"title": "Neu"}}),
        ("DELETE", f"/api/books/{book_id}", {}),
        ("POST", f"/api/books/{book_id}/pages", {"files": [("files", ("f.jpg", _jpeg()))]}),
        ("PATCH", f"/api/books/{book_id}/pages", {"json": {"order": [page_id]}}),
        ("PATCH", f"/api/pages/{page_id}", {"json": {"text": "x", "question": None}}),
        ("POST", "/api/sessions", {"json": {"book_id": book_id}}),
        ("POST", f"/api/sessions/{session_id}/close", {}),
    ]


@pytest.mark.parametrize("role", ["reader", "listener"])
def test_session_token_opens_no_other_api_endpoint(
    client: TestClient, db: DbSession, data_dir: Path, role: str
) -> None:
    book_id = _book(client)
    book_before = client.get(f"/api/books/{book_id}", headers=OWNER).json()
    page_id = book_before["pages"][0]["id"]
    started = _start(client, book_id)
    token = started.reader if role == "reader" else started.listener
    unknown_route = client.get("/api/gibt-es-nicht").json()

    for method, url, kwargs in _owner_requests(book_id, page_id, started.session_id):
        response = client.request(method, url, headers=_bearer(token), **kwargs)
        assert response.status_code == 404, (method, url)
        assert response.json() == unknown_route, (method, url)

    # Nichts davon hat etwas verändert.
    assert client.get("/api/books", headers=OWNER).json() == [
        {key: value for key, value in book_before.items() if key != "pages"}
    ]
    assert client.get(f"/api/books/{book_id}", headers=OWNER).json() == book_before
    assert len(list(images.book_dir(data_dir, book_id).iterdir())) == len(images.WIDTHS)
    assert [session.id for session in db.exec(select(Session))] == [started.session_id]
    _assert_accepted(client, token, book_id)


# --- Akzeptanz: Rolle über GET /api/invite -------------------------------


def test_api_invite_returns_reader_and_listener_role(client: TestClient) -> None:
    book_id = _book(client)
    started = _start(client, book_id)

    for token, role in [(started.reader, "reader"), (started.listener, "listener")]:
        response = client.get("/api/invite", headers=_bearer(token))
        assert response.status_code == 200
        assert response.json() == {
            "session_id": started.session_id,
            "book_id": book_id,
            "role": role,
        }


@pytest.mark.parametrize(
    "headers",
    [{}, {"Authorization": "Bearer unbekannt"}, OWNER],
    ids=["ohne", "unbekannt", "owner-token"],
)
def test_api_invite_without_session_token_answers_404(
    client: TestClient, headers: dict[str, str]
) -> None:
    _start(client, _book(client))
    assert client.get("/api/invite", headers=headers).status_code == 404


# --- Leseansicht ---------------------------------------------------------


def test_invite_page_delivers_frontend_and_records_only_the_first_call(
    client: TestClient, db: DbSession
) -> None:
    started = _start(client, _book(client))

    def redeemed_at(token: str) -> datetime | None:
        db.expire_all()
        invite = repo.get_invite(db, _hash(token))
        assert invite is not None
        return invite.redeemed_at

    # Nur GET /invite/{token} zählt als Einlösung.
    assert client.get("/api/invite", headers=_bearer(started.listener)).status_code == 200
    assert redeemed_at(started.listener) is None

    first = client.get(f"/invite/{started.listener}")

    assert first.status_code == 200
    assert first.text == INDEX_HTML
    assert first.headers["content-type"].startswith("text/html")
    stamp = redeemed_at(started.listener)
    assert stamp is not None

    # Kein Einmal-Token: Er gilt weiter, und redeemed_at bleibt beim ersten Aufruf.
    assert client.get(f"/invite/{started.listener}").status_code == 200
    assert redeemed_at(started.listener) == stamp
    assert redeemed_at(started.reader) is None


def test_invite_page_with_unknown_token_answers_404(client: TestClient) -> None:
    _start(client, _book(client))
    unknown_route = client.get("/api/gibt-es-nicht").json()

    for token in ("unbekannt", TOKEN):
        response = client.get(f"/invite/{token}")
        assert response.status_code == 404
        assert response.json() == unknown_route


def test_invite_page_without_built_frontend_answers_404(
    client: TestClient, db: DbSession, frontend: Path
) -> None:
    started = _start(client, _book(client))
    (frontend / "index.html").unlink()

    assert client.get(f"/invite/{started.reader}").status_code == 404
    invite = repo.get_invite(db, _hash(started.reader))
    assert invite is not None and invite.redeemed_at is None


# --- Akzeptanz: Schließen ------------------------------------------------


def test_after_close_every_token_of_the_session_is_rejected(
    client: TestClient, db: DbSession
) -> None:
    book_id = _book(client)
    started = _start(client, book_id)
    for token in (started.reader, started.listener):
        _assert_accepted(client, token, book_id)

    response = _close(client, started.session_id)

    assert response.status_code == 204
    assert response.content == b""
    for token in (started.reader, started.listener):
        _assert_rejected(client, token, book_id)
    session = _session(db, started.session_id)
    assert session.status == "closed"
    assert session.closed_at is not None
    # Sitzung und Einladungen bleiben als Datensätze stehen.
    assert {invite.session_id for invite in db.exec(select(Invite))} == {started.session_id}
    assert len(list(db.exec(select(Invite)))) == 2

    # Ein zweites Schließen ändert nichts mehr.
    closed_at = session.closed_at
    assert _close(client, started.session_id).status_code == 204
    assert _session(db, started.session_id).closed_at == closed_at


def test_only_the_owner_closes_and_only_own_sessions(
    client: TestClient, db: DbSession, data_dir: Path
) -> None:
    book_id = _book(client)
    started = _start(client, book_id)
    foreign_owner, foreign_book = _foreign_book(db, data_dir)
    foreign = invites.create_session(db, foreign_owner, foreign_book)
    assert foreign is not None
    foreign_id = foreign.session.id

    for session_id, headers in [
        (started.session_id, {}),
        (started.session_id, _bearer(started.reader)),
        ("unbekannt", OWNER),
        (foreign_id, OWNER),
    ]:
        response = client.post(f"/api/sessions/{session_id}/close", headers=headers)
        assert response.status_code == 404, session_id

    assert _session(db, started.session_id).status == "open"
    assert _session(db, foreign_id).status == "open"
    _assert_accepted(client, started.reader, book_id)


# --- Akzeptanz: Löschen eines Buchs schließt seine Sitzungen -------------


def test_delete_book_closes_all_its_sessions(client: TestClient, db: DbSession) -> None:
    book_id, other_id = _book(client), _book(client, "Anderes Buch")
    first, second, earlier = (_start(client, book_id) for _ in range(3))
    assert _close(client, earlier.session_id).status_code == 204
    earlier_closed_at = _session(db, earlier.session_id).closed_at
    kept = _start(client, other_id)

    assert client.delete(f"/api/books/{book_id}", headers=OWNER).status_code == 204

    owner_id = repo.get_or_create_owner(db).id
    db.expire_all()
    assert repo.list_open_sessions(db, owner_id, book_id) == []
    for started in (first, second):
        session = _session(db, started.session_id)
        assert (session.status, session.book_id) == ("closed", book_id)
        assert session.closed_at is not None
        for token in (started.reader, started.listener):
            assert invites.check_token(db, token) == "session_closed"
            assert client.get(f"/invite/{token}").status_code == 404
            assert client.get("/api/invite", headers=_bearer(token)).status_code == 404
    assert _session(db, earlier.session_id).closed_at == earlier_closed_at

    # Sitzungen anderer Bücher bleiben offen; alle Datensätze bleiben stehen.
    _assert_accepted(client, kept.reader, other_id)
    assert len(list(db.exec(select(Session)))) == 4
    assert len(list(db.exec(select(Invite)))) == 8


def test_delete_of_foreign_book_closes_none_of_its_sessions(
    client: TestClient, db: DbSession, data_dir: Path
) -> None:
    foreign_owner, foreign_book = _foreign_book(db, data_dir)
    foreign = invites.create_session(db, foreign_owner, foreign_book)
    assert foreign is not None

    assert client.delete(f"/api/books/{foreign_book}", headers=OWNER).status_code == 404

    assert _session(db, foreign.session.id).status == "open"
