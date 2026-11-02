"""AP-27: Sicherung der Bücher. Export als ZIP im Format 1, Einspielen mit Prüfung."""

import asyncio
import io
import json
import logging
import os
import random
import re
import tempfile
import zipfile
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session as DbSession
from starlette.types import Message

from app import archive, images
from app import repository as repo
from app.api import books as books_api
from app.config import get_settings
from app.db import make_engine
from app.logging import JsonFormatter
from app.main import app
from app.models import Owner, Page, Session
from app.repository import NewPage

TOKEN = "test-owner-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
VERSION = "1.3.0"
BOOK_KEYS = {"id", "title", "page_count", "created_at"}
SECRET_TITLE = "Der geheime Buchtitel"
SECRET_NAME = "geheimer-eintrag-4711.txt"
UPLOAD_NAME = "sicherung-von-oma.zip"
MiB = 1024 * 1024

Entries = dict[str, bytes]
Pages = list[tuple[str | None, str | None]]


@pytest.fixture(autouse=True)
def restore_logging() -> Iterator[None]:
    """Die Anwendung richtet beim Start das globale Logging ein; nach dem Test zurücksetzen."""
    names = ("app", "uvicorn", "uvicorn.error", "uvicorn.access")
    saved = {
        name: (lg.handlers[:], lg.level, lg.propagate, lg.disabled)
        for name, lg in ((name, logging.getLogger(name)) for name in names)
    }
    yield
    root = logging.getLogger()
    for handler in [h for h in root.handlers if isinstance(h.formatter, JsonFormatter)]:
        root.removeHandler(handler)
    for name, (handlers, level, propagate, disabled) in saved.items():
        lg = logging.getLogger(name)
        lg.handlers[:] = handlers
        lg.setLevel(level)
        lg.propagate = propagate
        lg.disabled = disabled


@pytest.fixture
def temp_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Alle temporären Dateien des Tests, auch die des Uploads, landen hier."""
    directory = tmp_path / "tmp"
    directory.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(directory))
    return directory


@pytest.fixture
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, temp_dir: Path) -> Iterator[Path]:
    directory = tmp_path / "data"
    directory.mkdir()
    monkeypatch.setenv("OWNER_TOKEN", TOKEN)
    monkeypatch.setenv("BASE_URL", "https://testserver")
    monkeypatch.setenv("DATA_DIR", str(directory))
    monkeypatch.setenv("READ2ME_VERSION", VERSION)
    get_settings.cache_clear()
    yield directory
    get_settings.cache_clear()


@pytest.fixture
def client(data_dir: Path) -> Iterator[TestClient]:
    with TestClient(app, base_url="https://testserver") as client:
        yield client


@pytest.fixture
def db(client: TestClient, data_dir: Path) -> Iterator[DbSession]:
    engine = make_engine(data_dir)
    with DbSession(engine) as session:
        yield session
    engine.dispose()


# --- Hilfen --------------------------------------------------------------


def _image(
    width: int = 600,
    height: int = 400,
    color: tuple[int, int, int] = (200, 40, 40),
    format: str = "JPEG",
) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, format=format)
    return buffer.getvalue()


def _create_book(
    client: TestClient, title: str, photos: list[bytes] | None = None, texts: Pages | None = None
) -> str:
    response = client.post("/api/books", json={"title": title}, headers=AUTH)
    assert response.status_code == 201
    book_id: str = response.json()["id"]
    if photos:
        files = [("files", (f"foto{i}.jpg", data, "image/jpeg")) for i, data in enumerate(photos)]
        uploaded = client.post(f"/api/books/{book_id}/pages", files=files, headers=AUTH)
        assert uploaded.status_code == 201
        for page, (text, question) in zip(uploaded.json()["pages"], texts or [], strict=False):
            body = {"text": text, "question": question}
            assert client.patch(f"/api/pages/{page['id']}", json=body, headers=AUTH).is_success
    return book_id


def _book(client: TestClient, book_id: str) -> dict[str, Any]:
    response = client.get(f"/api/books/{book_id}", headers=AUTH)
    assert response.status_code == 200
    body: dict[str, Any] = response.json()
    return body


def _books(client: TestClient) -> list[dict[str, Any]]:
    listed: list[dict[str, Any]] = client.get("/api/books", headers=AUTH).json()
    return [_book(client, book["id"]) for book in listed]


def _state(client: TestClient, data_dir: Path) -> tuple[list[dict[str, Any]], list[str]]:
    """Bücher mit Seiten und alles unter {DATA_DIR}/books, auch leere Verzeichnisse."""
    paths = (data_dir / "books").rglob("*")
    return _books(client), sorted(str(path.relative_to(data_dir)) for path in paths)


def _session(client: TestClient, book_id: str) -> tuple[str, str]:
    """Startet eine Sitzung; liefert ihre Kennung und den Token des Vorlesers."""
    response = client.post("/api/sessions", json={"book_id": book_id}, headers=AUTH)
    assert response.status_code == 201
    body = response.json()
    return body["session_id"], body["reader_url"].rsplit("/", 1)[1]


def _foreign_book(db: DbSession, data_dir: Path) -> str:
    """Ein Buch eines anderen owners mit einer Seite auf der Platte."""
    other = Owner(name="fremd")
    db.add(other)
    db.commit()
    book = repo.create_book(db, other.id, "Fremdes Buch")
    repo.append_pages(db, other.id, book.id, [NewPage(600, 400)])
    page = images.render_page(io.BytesIO(_image()))
    images.write_page(images.book_dir(data_dir, book.id), 0, page)
    return book.id


def _json(value: object) -> bytes:
    return json.dumps(value).encode()


def _backup(*books: tuple[str, Pages], image: bytes | None = None) -> Entries:
    """Die Einträge eines gültigen Archivs; jede Seite trägt dasselbe Bild."""
    picture = image if image is not None else _image(format="WEBP")
    manifest = {"format": 1, "version": VERSION, "exported_at": "2026-11-02T20:00:00Z"}
    entries: Entries = {"read2me.json": _json(manifest)}
    for number, (title, pages) in enumerate(books, start=1):
        content = {"title": title, "pages": [{"text": t, "question": q} for t, q in pages]}
        entries[f"books/{number}/book.json"] = _json(content)
        for index in range(len(pages)):
            entries[f"books/{number}/{index}.webp"] = picture
    return entries


def _zip(entries: Entries, declared: dict[str, int] | None = None) -> bytes:
    """Packt die Einträge; `declared` setzt die Größe, die das Archiv für einen Eintrag angibt."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as packed:
        for name, data in entries.items():
            method = zipfile.ZIP_DEFLATED if name.endswith(".json") else zipfile.ZIP_STORED
            packed.writestr(zipfile.ZipInfo(name), data, compress_type=method)
        for name, size in (declared or {}).items():
            # Gilt im Inhaltsverzeichnis am Ende, nach dem zipfile liest.
            packed.getinfo(name).file_size = size
    return buffer.getvalue()


def _import(
    client: TestClient,
    data: bytes,
    replace: str | None = None,
    headers: dict[str, str] = AUTH,
) -> httpx.Response:
    form = {} if replace is None else {"replace": replace}
    files = {"file": (UPLOAD_NAME, data, "application/zip")}
    return client.post("/api/import", files=files, data=form, headers=headers)


def _message(response: httpx.Response) -> str:
    detail = response.json()["detail"]
    if response.status_code == 422:
        assert len(detail) == 1
        assert detail[0]["loc"] == ["body", "file"]
        message: str = detail[0]["msg"]
        return message
    assert isinstance(detail, str)
    return detail


def _open_in(directory: Path) -> list[str]:
    """Dateien in `directory`, die dieser Prozess offen hält, auch schon gelöschte."""
    targets = []
    for fd in Path("/proc/self/fd").iterdir():
        try:
            target = os.readlink(fd)
        except OSError:
            continue
        if target.startswith(str(directory)):
            targets.append(target)
    return targets


def _leftovers(directory: Path) -> list[str]:
    return [entry.name for entry in directory.iterdir()] + _open_in(directory)


# --- Akzeptanz: Herunterladen -----------------------------------------------


def test_export_holds_every_book_in_format_1(
    client: TestClient, data_dir: Path, db: DbSession
) -> None:
    first = _create_book(
        client,
        "Der Grüffelo",
        [_image(600, 400), _image(1920, 1080, (20, 120, 200))],
        [("Es war einmal", "Wo ist die Maus?"), (None, None)],
    )
    _create_book(client, "Noch ohne Seiten")
    third = _create_book(client, "Hochkant", [_image(400, 600)], [(None, "Was siehst du?")])
    _foreign_book(db, data_dir)
    day_before = datetime.now(UTC).strftime("%Y-%m-%d")

    response = client.get("/api/export", headers=AUTH)

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    days = {day_before, datetime.now(UTC).strftime("%Y-%m-%d")}
    assert response.headers["content-disposition"] in {
        f'attachment; filename="read2me-buecher-{day}.zip"' for day in days
    }
    with zipfile.ZipFile(io.BytesIO(response.content)) as packed:
        assert packed.namelist() == [
            "read2me.json",
            "books/1/book.json",
            "books/1/0.webp",
            "books/1/1.webp",
            "books/2/book.json",
            "books/3/book.json",
            "books/3/0.webp",
        ]
        manifest = json.loads(packed.read("read2me.json"))
        assert set(manifest) == {"format", "version", "exported_at"}
        assert (manifest["format"], manifest["version"]) == (1, VERSION)
        assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", manifest["exported_at"])
        assert manifest["exported_at"][:10] in days

        assert json.loads(packed.read("books/1/book.json")) == {
            "title": "Der Grüffelo",
            "pages": [
                {"text": "Es war einmal", "question": "Wo ist die Maus?"},
                {"text": None, "question": None},
            ],
        }
        assert json.loads(packed.read("books/2/book.json")) == {
            "title": "Noch ohne Seiten",
            "pages": [],
        }
        assert json.loads(packed.read("books/3/book.json")) == {
            "title": "Hochkant",
            "pages": [{"text": None, "question": "Was siehst du?"}],
        }
        for number, book_id, index in ((1, first, 0), (1, first, 1), (3, third, 0)):
            name = f"books/{number}/{index}.webp"
            stored = images.page_path(images.book_dir(data_dir, book_id), index, 1920)
            assert packed.read(name) == stored.read_bytes()
            assert packed.getinfo(name).compress_type == zipfile.ZIP_STORED
        for name in ("read2me.json", "books/1/book.json", "books/2/book.json"):
            assert packed.getinfo(name).compress_type == zipfile.ZIP_DEFLATED


def test_export_of_one_book_is_named_after_its_title(client: TestClient, data_dir: Path) -> None:
    _create_book(client, "Ein anderes Buch", [_image()])
    title = 'Grüffelo/Teil "2"\nNeu: a*b?<c>|d\\e'
    book_id = _create_book(client, title, [_image()], [("Text", None)])

    response = client.get(f"/api/books/{book_id}/export", headers=AUTH)

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    encoded = "Gr%C3%BCffelo_Teil%20_2__Neu_%20a_b__c__d_e.zip"
    assert encoded == quote("Grüffelo_Teil _2__Neu_ a_b__c__d_e.zip", safe="")
    assert response.headers["content-disposition"] == (
        f"attachment; filename=\"read2me-buch.zip\"; filename*=UTF-8''{encoded}"
    )
    with zipfile.ZipFile(io.BytesIO(response.content)) as packed:
        assert packed.namelist() == ["read2me.json", "books/1/book.json", "books/1/0.webp"]
        assert json.loads(packed.read("books/1/book.json"))["title"] == title


def test_exports_answer_404_without_login_with_a_session_token_and_for_a_foreign_book(
    client: TestClient, data_dir: Path, db: DbSession
) -> None:
    book_id = _create_book(client, "Eigenes Buch", [_image()])
    _, session_token = _session(client, book_id)
    foreign = _foreign_book(db, data_dir)
    session_auth = {"Authorization": f"Bearer {session_token}"}

    for path in ("/api/export", f"/api/books/{book_id}/export"):
        for headers in ({}, session_auth):
            response = client.get(path, headers=headers)
            assert response.status_code == 404
            assert response.json() == {"detail": "Not Found"}
    for unknown in (foreign, "gibt-es-nicht"):
        response = client.get(f"/api/books/{unknown}/export", headers=AUTH)
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}


# --- Akzeptanz: Einspielen ------------------------------------------------


def test_imported_export_recreates_the_books_with_new_ids(client: TestClient) -> None:
    _create_book(
        client,
        "Der Grüffelo",
        [_image(600, 400), _image(1920, 1080, (20, 120, 200)), _image(300, 500)],
        [("Es war einmal", "Wo ist die Maus?"), (None, None), ("Ende", None)],
    )
    _create_book(client, "Noch ohne Seiten")
    _create_book(client, "Hochkant", [_image(400, 600)], [(None, "Was siehst du?")])
    originals = _books(client)
    exported = client.get("/api/export", headers=AUTH).content

    response = _import(client, exported)

    assert response.status_code == 201
    body = response.json()
    assert set(body) == {"books", "removed"}
    assert body["removed"] == 0
    assert all(set(book) == BOOK_KEYS for book in body["books"])
    after = _books(client)
    assert after[:3] == originals
    imported = after[3:]
    assert [{key: book[key] for key in BOOK_KEYS} for book in imported] == body["books"]

    def comparable(book: dict[str, Any]) -> tuple[Any, ...]:
        keys = ("index", "width", "height", "text", "question")
        return book["title"], book["page_count"], [[p[k] for k in keys] for p in book["pages"]]

    assert [comparable(book) for book in imported] == [comparable(book) for book in originals]
    old_ids = {book["id"] for book in originals} | {p["id"] for b in originals for p in b["pages"]}
    new_ids = {book["id"] for book in imported} | {p["id"] for b in imported for p in b["pages"]}
    assert not old_ids & new_ids
    # Die Leseansicht bekommt alle drei Breiten wie nach einem Upload.
    for width in images.WIDTHS:
        media = client.get(f"/media/books/{imported[0]['id']}/2_{width}.webp", headers=AUTH)
        assert media.status_code == 200


def test_import_without_replace_keeps_the_existing_books(client: TestClient) -> None:
    _create_book(client, "Schon da", [_image()])
    before = _books(client)

    response = _import(client, _zip(_backup(("Neu", [("Text", None)]))), replace="false")

    assert response.status_code == 201
    assert response.json()["removed"] == 0
    after = _books(client)
    assert after[:1] == before
    assert [book["title"] for book in after] == ["Schon da", "Neu"]


def test_import_with_replace_leaves_only_the_imported_books_and_ends_their_sessions(
    client: TestClient, data_dir: Path, db: DbSession
) -> None:
    old = _create_book(client, "Alt", [_image()])
    other = _create_book(client, "Auch alt")
    session_id, token = _session(client, old)
    archive_data = _zip(_backup(("Neu eins", [(None, None)]), ("Neu zwei", [])))

    with client.websocket_connect(f"/ws/{session_id}") as socket:
        socket.send_json({"type": "join", "token": token})
        assert socket.receive_json()["type"] == "state"

        response = _import(client, archive_data, replace="true")

        assert socket.receive_json() == {"type": "bye", "reason": "session_closed"}

    assert response.status_code == 201
    body = response.json()
    assert body["removed"] == 2
    assert [book["title"] for book in body["books"]] == ["Neu eins", "Neu zwei"]
    assert [book["id"] for book in _books(client)] == [book["id"] for book in body["books"]]
    for book_id in (old, other):
        assert not images.book_dir(data_dir, book_id).exists()
    closed = db.get(Session, session_id)
    assert closed is not None
    db.refresh(closed)
    assert closed.status == "closed"
    reader_auth = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/invite", headers=reader_auth).status_code == 404


def _receive_count(app_headers: list[tuple[bytes, bytes]]) -> tuple[int, int]:
    """Schickt einen großen Upload direkt über ASGI und zählt, wie oft die Anwendung liest.

    Der TestClient liest den ganzen Body, bevor die Anwendung ihn sieht. Ob sie ihn ohne
    Anmeldung liest, zeigt nur der direkte Aufruf.
    """
    chunk = b"x" * (1024 * 1024)
    calls = 0

    async def receive() -> Message:
        nonlocal calls
        calls += 1
        return {"type": "http.request", "body": chunk, "more_body": calls < 64}

    status = 0

    async def send(message: Message) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/import",
        "raw_path": b"/api/import",
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"host", b"testserver"),
            (b"content-type", b"multipart/form-data; boundary=grenze"),
            *app_headers,
        ],
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }
    asyncio.run(app(scope, receive, send))
    return status, calls


def test_import_without_login_answers_404_before_reading_the_body(client: TestClient) -> None:
    # Sonst legt jeder ohne Anmeldung bis zu 2 GiB auf die Platte, bevor 404 kommt.
    status, calls = _receive_count([])
    assert (status, calls) == (404, 0)

    # Gegenprobe: Mit Anmeldung liest die Anwendung den Body.
    status, calls = _receive_count([(b"authorization", AUTH["Authorization"].encode())])
    assert calls > 0
    assert status != 404


@pytest.mark.parametrize("value", ["yes", "True", "1", "on"])
def test_replace_accepts_only_true_or_false(client: TestClient, data_dir: Path, value: str) -> None:
    _create_book(client, "Schon da", [_image()])
    before = _state(client, data_dir)

    response = _import(client, _zip(_backup(("Neu", []))), replace=value)

    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "replace"]
    assert _state(client, data_dir) == before


def test_import_answers_404_without_login_or_with_a_session_token(
    client: TestClient, data_dir: Path
) -> None:
    book_id = _create_book(client, "Schon da", [_image()])
    _, token = _session(client, book_id)
    before = _state(client, data_dir)
    data = _zip(_backup(("Neu", [])))

    for headers in ({}, {"Authorization": f"Bearer {token}"}):
        response = _import(client, data, replace="true", headers=headers)
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}
    assert _state(client, data_dir) == before


def test_books_are_created_in_the_numeric_order_of_n(client: TestClient) -> None:
    huge = "1" + "0" * 5000  # mehr Ziffern, als Python ohne Weiteres in eine Zahl wandelt
    entries = _backup(("Eins", []))
    for number in ("10", "2", huge):
        entries[f"books/{number}/book.json"] = _json({"title": f"Buch {number[:4]}", "pages": []})

    response = _import(client, _zip(entries))

    assert response.status_code == 201
    titles = [book["title"] for book in response.json()["books"]]
    assert titles == ["Eins", "Buch 2", "Buch 10", "Buch 1000"]


def test_archive_of_another_owner_belongs_to_the_logged_in_owner(
    data_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with TestClient(app, base_url="https://testserver") as first:
        _create_book(first, "Von nebenan", [_image()], [("Text", "Frage")])
        exported = first.get("/api/export", headers=AUTH).content
        first_owner = app.state.owner_id

    other_dir = tmp_path / "andere-instanz"
    other_dir.mkdir()
    monkeypatch.setenv("DATA_DIR", str(other_dir))
    monkeypatch.setenv("OWNER_TOKEN", "anderer-owner-token")
    get_settings.cache_clear()
    other_auth = {"Authorization": "Bearer anderer-owner-token"}
    with TestClient(app, base_url="https://testserver") as second:
        response = _import(second, exported, headers=other_auth)
        listed = second.get("/api/books", headers=other_auth).json()
        second_owner = app.state.owner_id

    assert response.status_code == 201
    assert second_owner != first_owner
    assert [book["title"] for book in listed] == ["Von nebenan"]
    engine = make_engine(other_dir)
    with DbSession(engine) as other_db:
        owned = repo.list_books(other_db, second_owner)
        assert [book.id for book in owned] == [listed[0]["id"]]
        assert repo.list_books(other_db, first_owner) == []
    engine.dispose()


# --- Akzeptanz: abgewiesene Archive ---------------------------------------


Change = Callable[[Entries], Entries | bytes]


def _set(name: str, value: bytes) -> Change:
    return lambda entries: {**entries, name: value}


def _without(name: str) -> Change:
    return lambda entries: {key: data for key, data in entries.items() if key != name}


def _book_json(**content: object) -> Change:
    return _set("books/2/book.json", _json(content))


def _page(**page: object) -> Change:
    return _book_json(title=SECRET_TITLE, pages=[page])


def _pages(count: int) -> Change:
    def change(entries: Entries) -> Entries:
        content = {"title": SECRET_TITLE, "pages": [{"text": None, "question": None}] * count}
        pictures = {f"books/2/{i}.webp": entries["books/2/0.webp"] for i in range(count)}
        return {**entries, "books/2/book.json": _json(content), **pictures}

    return change


def _encrypted(entries: Entries) -> bytes:
    """Das Bild von Buch 2 als verschlüsselt markiert."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as packed:
        for name, data in entries.items():
            packed.writestr(name, data)
        packed.getinfo("books/2/0.webp").flag_bits |= 0x1
    return buffer.getvalue()


def _compressed(method: int) -> Change:
    """Das Bild von Buch 2 mit einem anderen Verfahren gepackt."""

    def change(entries: Entries) -> bytes:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as packed:
            for name, data in entries.items():
                chosen = method if name == "books/2/0.webp" else zipfile.ZIP_DEFLATED
                packed.writestr(name, data, compress_type=chosen)
        return buffer.getvalue()

    return change


REJECTED_422: dict[str, tuple[Change, str]] = {
    "kein ZIP": (lambda entries: b"PK\x03\x04 kein Archiv", "Keine lesbare ZIP-Datei"),
    "leere Datei": (lambda entries: b"", "Keine lesbare ZIP-Datei"),
    "read2me.json fehlt": (_without("read2me.json"), "read2me.json fehlt"),
    "read2me.json kein JSON": (_set("read2me.json", b"{format: 1"), "read2me.json ist kein"),
    "read2me.json UTF-16 kaputt": (_set("read2me.json", b"\xff\xfe\x00"), "read2me.json ist kein"),
    "read2me.json tief": (_set("read2me.json", b"[" * 200_000), "read2me.json ist kein"),
    "read2me.json Liste": (_set("read2me.json", b"[1]"), '"format": 1'),
    "format 2": (_set("read2me.json", _json({"format": 2})), '"format": 1'),
    "format als Text": (_set("read2me.json", _json({"format": "1"})), '"format": 1'),
    "format true": (_set("read2me.json", _json({"format": True})), '"format": 1'),
    "format 1.0": (_set("read2me.json", b'{"format": 1.0}'), '"format": 1'),
    "format fehlt": (_set("read2me.json", _json({"version": "1.3.0"})), '"format": 1'),
    "kein Buch": (
        lambda entries: {"read2me.json": entries["read2me.json"], "books/01/book.json": b"{}"},
        "kein Buch",
    ),
    "book.json kein JSON": (_set("books/2/book.json", b'{"title": '), "Buch 2: book.json ist"),
    "book.json Liste": (_set("books/2/book.json", b"[]"), "Buch 2: book.json ist kein Objekt"),
    "Titel leer": (_book_json(title="", pages=[]), "Buch 2: Der Titel"),
    "Titel zu lang": (_book_json(title="x" * 201, pages=[]), "Buch 2: Der Titel"),
    "Titel fehlt": (_book_json(pages=[]), "Buch 2: Der Titel"),
    "Titel als Zahl": (_book_json(title=7, pages=[]), "Buch 2: Der Titel"),
    "Titel mit Surrogat": (
        _set("books/2/book.json", b'{"title": "a\\ud800b", "pages": []}'),
        "Buch 2: Der Titel",
    ),
    "pages fehlt": (_book_json(title=SECRET_TITLE), "Buch 2: pages"),
    "pages kein Liste": (_book_json(title=SECRET_TITLE, pages={"0": None}), "Buch 2: pages"),
    "61 Seiten": (_pages(61), "Buch 2: Das Buch hat mehr als 60 Seiten"),
    "Seite kein Objekt": (
        _book_json(title=SECRET_TITLE, pages=["Text"]),
        "Buch 2, Seite 1: Die Seite ist kein Objekt",
    ),
    "text als Zahl": (_page(text=5, question=None), "Buch 2, Seite 1: text"),
    "text fehlt": (_page(question=None), "Buch 2, Seite 1: text"),
    "question als Liste": (_page(text=None, question=["Frage"]), "Buch 2, Seite 1: question"),
    "question true": (_page(text="Text", question=True), "Buch 2, Seite 1: question"),
    "question fehlt": (_page(text="Text"), "Buch 2, Seite 1: question"),
    "Bild fehlt": (_without("books/2/0.webp"), "Buch 2, Seite 1: Bild fehlt"),
    "Bild unlesbar": (_set("books/2/0.webp", b"kein Bild"), "Buch 2, Seite 1: Kein lesbares Bild"),
    "Bild verschlüsselt": (_encrypted, "Buch 2, Seite 1: Bild ist nicht lesbar"),
    "Bild mit bzip2": (_compressed(zipfile.ZIP_BZIP2), "Buch 2, Seite 1: Bild ist nicht lesbar"),
    "Bild mit LZMA": (_compressed(zipfile.ZIP_LZMA), "Buch 2, Seite 1: Bild ist nicht lesbar"),
}


@pytest.mark.parametrize("replace", ["false", "true"])
@pytest.mark.parametrize("case", list(REJECTED_422))
def test_invalid_archive_answers_422_and_changes_nothing(
    client: TestClient, data_dir: Path, temp_dir: Path, case: str, replace: str
) -> None:
    existing = _create_book(client, "Schon da", [_image()], [("Text", None)])
    _, token = _session(client, existing)
    before = _state(client, data_dir)
    change, expected = REJECTED_422[case]
    entries = _backup(("Eins", [("Text", None)]), (SECRET_TITLE, [(None, "Frage")]))
    changed = change(entries)

    response = _import(client, changed if isinstance(changed, bytes) else _zip(changed), replace)

    assert response.status_code == 422
    message = _message(response)
    assert expected in message
    # Nummern, nie Titel oder Namen aus dem Archiv
    assert SECRET_TITLE not in response.text
    assert UPLOAD_NAME not in response.text
    assert "webp" not in message
    assert _state(client, data_dir) == before
    assert client.get("/api/invite", headers={"Authorization": f"Bearer {token}"}).is_success
    assert _leftovers(temp_dir) == []


def _bomb(name: str, size: int) -> Change:
    """Ein Eintrag, der ausgepackt `size` Bytes hat; das Archiv gibt 100 an."""

    def change(entries: Entries) -> bytes:
        if name.endswith(".json"):
            # Gültiges JSON, aufgefüllt mit Leerzeichen
            content = entries[name]
            data = content + b" " * (size - len(content))
        else:
            data = b"\0" * size
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as packed:
            for key, value in {**entries, name: data}.items():
                packed.writestr(key, value, compress_type=zipfile.ZIP_DEFLATED)
            packed.getinfo(name).file_size = 100
        return buffer.getvalue()

    return change


def _many_books(total: int) -> Change:
    """Ergänzt Bücher ohne Seiten, bis das Archiv `total` Bücher hat."""

    def change(entries: Entries) -> Entries:
        present = sum(1 for name in entries if archive.BOOK_ENTRY.fullmatch(name))
        empty = _json({"title": "Leer", "pages": []})
        added = {f"books/{n}/book.json": empty for n in range(present + 1, total + 1)}
        return {**entries, **added}

    return change


REJECTED_413: dict[str, tuple[Change, str]] = {
    "Bild über 15 MiB": (
        _bomb("books/2/0.webp", 15 * MiB + 1),
        "Buch 2, Seite 1: Bild ist ausgepackt größer als 15 MiB",
    ),
    "book.json über 1 MiB": (
        _bomb("books/2/book.json", MiB + 1),
        "Buch 2: book.json ist ausgepackt größer als 1 MiB",
    ),
    "read2me.json über 1 MiB": (
        _bomb("read2me.json", MiB + 1),
        "read2me.json ist ausgepackt größer als 1 MiB",
    ),
    "501 Bücher": (_many_books(501), "mehr als 500 Bücher"),
}


@pytest.mark.parametrize("replace", ["false", "true"])
@pytest.mark.parametrize("case", list(REJECTED_413))
def test_archive_over_a_limit_answers_413_and_changes_nothing(
    client: TestClient, data_dir: Path, temp_dir: Path, case: str, replace: str
) -> None:
    _create_book(client, "Schon da", [_image()], [("Text", None)])
    before = _state(client, data_dir)
    change, expected = REJECTED_413[case]
    changed = change(_backup(("Eins", [("Text", None)]), (SECRET_TITLE, [(None, "Frage")])))

    response = _import(client, changed if isinstance(changed, bytes) else _zip(changed), replace)

    assert response.status_code == 413
    assert expected in _message(response)
    assert SECRET_TITLE not in response.text
    assert _state(client, data_dir) == before
    assert _leftovers(temp_dir) == []


def test_exactly_500_books_and_entries_at_their_limit_pass(client: TestClient) -> None:
    entries = _many_books(500)(_backup(("Eins", [(None, None)])))
    assert isinstance(entries, dict)
    image = _image(format="PNG")
    entries["books/1/0.webp"] = image + b"\0" * (15 * MiB - len(image))

    response = _import(client, _zip(entries))

    assert response.status_code == 201
    assert len(response.json()["books"]) == 500


def test_sizes_declared_in_the_archive_do_not_count(client: TestClient) -> None:
    entries = _backup(("Eins", [("Text", None)]))
    # Viel größer angegeben, als die Einträge sind: gelesen wird, was wirklich da ist.
    declared = {"books/1/0.webp": 100 * MiB, "books/1/book.json": 10 * MiB}

    response = _import(client, _zip(entries, declared))

    assert response.status_code == 201
    assert response.json()["books"][0]["page_count"] == 1


def test_book_over_200_mib_after_conversion_answers_413(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    image = _image(format="WEBP")
    page_size = images.render_page(io.BytesIO(image)).size
    # Drei Seiten passen, die vierte nicht; 200 MiB umgerechnet kosten im Test zu viel Zeit.
    monkeypatch.setattr(archive, "MAX_BOOK_BYTES", 3 * page_size)
    fits = _backup(("Passt", [(None, None)] * 3), image=image)
    assert _import(client, _zip(fits)).status_code == 201
    before = _state(client, data_dir)

    response = _import(client, _zip(_backup(("Eins", []), ("Zu groß", [(None, None)] * 4))))

    assert response.status_code == 413
    assert _message(response).startswith("Buch 2: größer als")
    assert _state(client, data_dir) == before


def test_archive_over_4_gib_unpacked_answers_413(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entries = _backup(("Eins", [(None, None)] * 3), ("Zwei", [(None, None)] * 3))
    used = sum(len(data) for data in entries.values())
    # 4 GiB ausgepackt kosten im Test zu viel Zeit; die Grenze rückt auf ein Byte zu wenig.
    monkeypatch.setattr(archive, "MAX_TOTAL_BYTES", used - 1)
    before = _state(client, data_dir)

    response = _import(client, _zip(entries))

    assert response.status_code == 413
    assert _message(response) == "Buch 2, Seite 3: Das Archiv ist ausgepackt größer als 4 GiB"
    assert _state(client, data_dir) == before

    monkeypatch.setattr(archive, "MAX_TOTAL_BYTES", used)
    assert _import(client, _zip(entries)).status_code == 201


def test_rejection_in_the_last_book_removes_the_books_already_written(
    client: TestClient, data_dir: Path, temp_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _create_book(client, "Schon da", [_image()], [("Text", "Frage")])
    before = _state(client, data_dir)
    written: list[int] = []
    write_page = images.write_page

    def spy(directory: Path, index: int, page: images.RenderedPage) -> None:
        written.append(index)
        write_page(directory, index, page)

    monkeypatch.setattr(images, "write_page", spy)
    entries = _backup(
        ("Eins", [(None, None)] * 2), ("Zwei", [("Text", None)]), ("Drei", [(None, None)])
    )
    entries["books/3/0.webp"] = b"kein Bild"

    for replace in ("false", "true"):
        response = _import(client, _zip(entries), replace)

        assert response.status_code == 422
        assert _message(response) == "Buch 3, Seite 1: Kein lesbares Bild"
        assert _state(client, data_dir) == before
        assert _leftovers(temp_dir) == []
    # Die ersten beiden Bücher lagen schon auf der Platte, bevor Buch 3 auffiel.
    assert written == [0, 1, 0] * 2


def _disk_full(db: DbSession) -> None:
    raise OSError("Platte voll")


def _database_error(db: DbSession) -> None:
    # Danach nimmt die Sitzung nichts mehr an, bis sie zurückgerollt ist.
    db.add_all([Page(book_id="x", index=0, width=1, height=1) for _ in range(2)])
    db.flush()


@pytest.mark.parametrize("failure", [_disk_full, _database_error])
def test_unexpected_error_while_writing_removes_the_books_already_written(
    client: TestClient,
    data_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    failure: Callable[[DbSession], None],
) -> None:
    _create_book(client, "Schon da", [_image()], [("Text", "Frage")])
    before = _state(client, data_dir)
    update = repo.update_page_texts
    calls = 0

    def failing(db: DbSession, *args: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls == 2:
            failure(db)
        return update(db, *args)

    monkeypatch.setattr(repo, "update_page_texts", failing)
    entries = _backup(("Eins", [("Text", None)]), ("Zwei", [("Text", None)]))
    unchecked = TestClient(app, base_url="https://testserver", raise_server_exceptions=False)

    response = _import(unchecked, _zip(entries), replace="true")

    assert response.status_code == 500
    assert calls == 2
    assert _state(client, data_dir) == before


def test_foreign_entry_names_are_ignored_and_create_no_files(
    client: TestClient, data_dir: Path, tmp_path: Path, temp_dir: Path
) -> None:
    entries = _backup(("Eins", [("Text", None)]))
    ignored = [
        "../x",
        "../../x",
        "/etc/x",
        "/tmp/x",
        "__MACOSX/books/1/book.json",
        "__MACOSX/._read2me.json",
        "books/1/._0.webp",
        "books/01/book.json",
        "books/0/book.json",
        "books/-1/book.json",
        "books/1/../2/book.json",
        "./books/2/book.json",
        "Books/3/book.json",
        "books/4/book.json/",
        "books/1/1.webp",
        ".DS_Store",
        SECRET_NAME,
    ]
    for name in ignored:
        entries[name] = _json({"title": "Falsch", "pages": []})
    data = _zip(entries)
    with zipfile.ZipFile(io.BytesIO(data)) as packed:
        assert set(ignored) <= set(packed.namelist())

    response = _import(client, data)

    assert response.status_code == 201
    assert [book["title"] for book in _books(client)] == ["Eins"]
    book_id = response.json()["books"][0]["id"]
    expected = {"books", f"books/{book_id}"} | {
        f"books/{book_id}/0_{width}.webp" for width in images.WIDTHS
    }
    found = {
        str(path.relative_to(data_dir))
        for path in data_dir.rglob("*")
        if not path.name.startswith("read2me.db")
    }
    assert found == expected
    assert sorted(entry.name for entry in tmp_path.iterdir()) == ["data", "tmp"]
    assert _leftovers(temp_dir) == []
    assert not Path("/tmp/x").exists()
    assert not (Path.cwd().parent / "x").exists()


# --- Akzeptanz: Log, Sperre und temporäre Dateien ---------------------------


def test_import_log_names_only_the_three_numbers(
    client: TestClient, capsys: pytest.CaptureFixture[str]
) -> None:
    old = _create_book(client, SECRET_TITLE, [_image()], [("geheimer Vorlesetext", None)])
    _, token = _session(client, old)
    entries = _backup(
        ("Neuer geheimer Titel", [("noch ein geheimer Text", "geheime Frage"), (None, None)]),
        ("Zweiter geheimer Titel", []),
    )
    entries[SECRET_NAME] = b"x"
    entries[f"__MACOSX/{SECRET_NAME}"] = b"x"
    broken = {**entries, "books/2/book.json": _json({"title": "Kaputt geheim", "pages": 1})}
    capsys.readouterr()

    assert client.get("/api/export", headers=AUTH).status_code == 200
    assert client.get(f"/api/books/{old}/export", headers=AUTH).status_code == 200
    assert _import(client, _zip(broken)).status_code == 422
    assert _import(client, _bomb("books/1/0.webp", 15 * MiB + 1)(entries)).status_code == 413
    response = _import(client, _zip(entries), replace="true")
    assert response.status_code == 201

    err = capsys.readouterr().err
    logged = [json.loads(line) for line in err.splitlines() if line.strip()]
    assert all({"ts", "level", "event"} <= set(entry) for entry in logged)
    imports = [entry for entry in logged if entry["event"] == "import"]
    assert len(imports) == 1
    assert set(imports[0]) == {"ts", "level", "event", "books", "pages", "removed"}
    assert (imports[0]["books"], imports[0]["pages"], imports[0]["removed"]) == (2, 2, 1)
    assert any(e.get("route") == "/api/import" and e["status"] == 422 for e in logged)
    for secret in (
        SECRET_TITLE,
        "Neuer geheimer Titel",
        "Zweiter geheimer Titel",
        "Kaputt geheim",
        "geheim",
        SECRET_NAME,
        UPLOAD_NAME,
        TOKEN,
        token,
        "book.json",
        "webp",
    ):
        assert secret not in err


def test_import_holds_the_write_lock_from_reading_to_deleting(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _create_book(client, "Alt", [_image()])
    seen: list[tuple[str, bool]] = []
    read, render, delete = archive.read, images.render_page, images.delete_book_dir

    def spy_read(source: Any) -> Iterator[archive.ImportedBook]:
        seen.append(("lesen", books_api._write_lock.locked()))
        yield from read(source)

    def spy_render(source: Any) -> images.RenderedPage:
        seen.append(("umrechnen", books_api._write_lock.locked()))
        return render(source)

    def spy_delete(directory: Path) -> None:
        seen.append(("löschen", books_api._write_lock.locked()))
        delete(directory)

    monkeypatch.setattr(archive, "read", spy_read)
    monkeypatch.setattr(images, "render_page", spy_render)
    monkeypatch.setattr(images, "delete_book_dir", spy_delete)

    response = _import(client, _zip(_backup(("Neu", [(None, None)]))), replace="true")

    assert response.status_code == 201
    assert seen == [("lesen", True), ("umrechnen", True), ("löschen", True)]


@pytest.mark.skipif(not Path("/proc/self/fd").is_dir(), reason="braucht /proc")
def test_temporary_files_are_gone_after_export_and_import_also_after_errors(
    client: TestClient, data_dir: Path, temp_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    book_id = _create_book(client, "Temporär", [_image()], [("Text", None)])
    entries = _backup(("Eins", [(None, None)]))
    # Über 1 MiB: Starlette legt den Upload dann in eine Datei statt in den Speicher.
    entries["beiwerk.bin"] = random.Random(27).randbytes(2 * MiB)
    during: list[list[str]] = []
    read = archive.read

    def spy(source: Any) -> Iterator[archive.ImportedBook]:
        during.append(_open_in(temp_dir))
        yield from read(source)

    monkeypatch.setattr(archive, "read", spy)

    assert client.get("/api/export", headers=AUTH).status_code == 200
    assert _leftovers(temp_dir) == []
    assert client.get(f"/api/books/{book_id}/export", headers=AUTH).status_code == 200
    assert _leftovers(temp_dir) == []
    assert _import(client, _zip(entries)).status_code == 201
    assert _leftovers(temp_dir) == []
    assert _import(client, _zip({**entries, "books/1/0.webp": b"kaputt"})).status_code == 422
    assert _leftovers(temp_dir) == []
    assert _import(client, _bomb("books/1/0.webp", 15 * MiB + 1)(entries)).status_code == 413
    assert _leftovers(temp_dir) == []
    # Der Upload lag tatsächlich als Datei hier; die Prüfung oben findet also etwas.
    assert all(len(files) == 1 for files in during)

    images.page_path(images.book_dir(data_dir, book_id), 0, 1920).unlink()
    unchecked = TestClient(app, base_url="https://testserver", raise_server_exceptions=False)
    assert unchecked.get("/api/export", headers=AUTH).status_code == 500
    assert unchecked.get(f"/api/books/{book_id}/export", headers=AUTH).status_code == 500
    assert _leftovers(temp_dir) == []


@pytest.mark.parametrize("failure", [OSError, asyncio.CancelledError])
def test_export_file_is_removed_when_the_connection_breaks(
    client: TestClient, data_dir: Path, temp_dir: Path, failure: type[BaseException]
) -> None:
    _create_book(client, "Abbruch", [_image()])
    engine = make_engine(data_dir)
    with DbSession(engine) as session:
        response = books_api.export_books(app.state.owner_id, session)
    engine.dispose()
    assert [entry.name for entry in temp_dir.iterdir()] == [Path(response.path).name]
    sent: list[str] = []

    async def receive() -> Message:
        return {"type": "http.disconnect"}

    async def send(message: Message) -> None:
        sent.append(message["type"])
        if message["type"] == "http.response.body":
            raise failure()

    scope = {"type": "http", "method": "GET", "path": "/api/export", "headers": []}
    with pytest.raises(failure):
        asyncio.run(response(scope, receive, send))

    assert sent == ["http.response.start", "http.response.body"]
    assert list(temp_dir.iterdir()) == []


# --- Robustheit -------------------------------------------------------------


def test_damaged_archives_answer_201_413_or_422_but_never_crash(
    client: TestClient, data_dir: Path, temp_dir: Path
) -> None:
    rng = random.Random(27)
    picture = _image(64, 48, format="WEBP")
    entries = _backup(("Eins", [("Text", None), (None, "Frage")]), ("Zwei", []), image=picture)
    intact = _zip(entries)
    statuses: set[int] = set()

    def snapshot() -> tuple[Any, list[Path]]:
        # Liste statt jedes Buchs einzeln: Mit jedem gelungenen Versuch wächst sie.
        return client.get("/api/books", headers=AUTH).json(), sorted(data_dir.rglob("*"))

    for _ in range(300):
        data = bytearray(intact)
        if rng.random() < 0.2:
            data = data[: rng.randrange(len(data))]
        else:
            for _ in range(rng.randint(1, 6)):
                data[rng.randrange(len(data))] = rng.randrange(256)
        before = snapshot()

        response = _import(client, bytes(data))

        statuses.add(response.status_code)
        assert response.status_code in (201, 413, 422)
        if response.status_code != 201:
            assert snapshot() == before
    assert {201, 422} <= statuses
    assert _leftovers(temp_dir) == []


def test_archive_limits_match_the_upload_limits() -> None:
    assert archive.MAX_PAGES == books_api.MAX_PAGES
    assert archive.MAX_IMAGE_BYTES == books_api.MAX_IMAGE_BYTES
    assert archive.MAX_BOOK_BYTES == books_api.MAX_BOOK_BYTES
