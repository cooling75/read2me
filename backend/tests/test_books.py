import asyncio
import io
import os
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session as DbSession
from sqlmodel import select
from starlette.types import Message

from app import images
from app import repository as repo
from app.auth import OWNER_COOKIE
from app.config import get_settings
from app.db import make_engine
from app.main import app
from app.models import Owner
from app.repository import NewPage

TOKEN = "test-owner-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
BOOK_KEYS = {"id", "title", "page_count", "created_at"}
PAGE_KEYS = {"id", "book_id", "index", "width", "height", "text", "question"}
MiB = 1024 * 1024


@pytest.fixture
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("OWNER_TOKEN", TOKEN)
    monkeypatch.setenv("BASE_URL", "https://testserver")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    yield tmp_path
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


def _jpeg(
    width: int = 600, height: int = 400, color: tuple[int, int, int] = (200, 40, 40)
) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, format="JPEG")
    return buffer.getvalue()


def _create_book(client: TestClient, title: str = "Der Grüffelo") -> str:
    response = client.post("/api/books", json={"title": title}, headers=AUTH)
    assert response.status_code == 201
    book_id: str = response.json()["id"]
    return book_id


def _upload(
    client: TestClient, book_id: str, photos: list[bytes], headers: dict[str, str] = AUTH
) -> httpx.Response:
    files = [("files", (f"foto{i}.jpg", data, "image/jpeg")) for i, data in enumerate(photos)]
    return client.post(f"/api/books/{book_id}/pages", files=files, headers=headers)


def _book(client: TestClient, book_id: str) -> dict[str, Any]:
    response = client.get(f"/api/books/{book_id}", headers=AUTH)
    assert response.status_code == 200
    body: dict[str, Any] = response.json()
    return body


def _stored(data_dir: Path, book_id: str) -> list[str]:
    directory = images.book_dir(data_dir, book_id)
    return sorted(os.listdir(directory)) if directory.exists() else []


def _page_files(pages: int) -> list[str]:
    return sorted(f"{index}_{width}.webp" for index in range(pages) for width in images.WIDTHS)


def _foreign_book(db: DbSession, data_dir: Path) -> tuple[str, str]:
    """Buch und Seite eines anderen owners, mit Dateien auf der Platte."""
    other = Owner(name="fremd")
    db.add(other)
    db.commit()
    book = repo.create_book(db, other.id, "Fremdes Buch")
    pages = repo.append_pages(db, other.id, book.id, [NewPage(600, 400)])
    assert pages is not None
    page = images.render_page(io.BytesIO(_jpeg()))
    images.write_page(images.book_dir(data_dir, book.id), 0, page)
    return book.id, pages[0].id


# --- Bücher --------------------------------------------------------------


def test_create_list_and_get_book(client: TestClient) -> None:
    created = client.post("/api/books", json={"title": "Der Grüffelo"}, headers=AUTH)

    assert created.status_code == 201
    book = created.json()
    assert set(book) == BOOK_KEYS
    assert (book["title"], book["page_count"]) == ("Der Grüffelo", 0)
    assert book["created_at"].endswith("Z")

    listed = client.get("/api/books", headers=AUTH)
    assert listed.status_code == 200
    assert listed.json() == [book]

    assert _book(client, book["id"]) == {**book, "pages": []}


@pytest.mark.parametrize(("title", "status"), [("", 422), ("x" * 201, 422), ("x" * 200, 201)])
def test_title_has_1_to_200_characters(client: TestClient, title: str, status: int) -> None:
    assert client.post("/api/books", json={"title": title}, headers=AUTH).status_code == status


def test_delete_removes_book_and_its_directory(client: TestClient, data_dir: Path) -> None:
    book_id = _create_book(client)
    assert _upload(client, book_id, [_jpeg(), _jpeg()]).status_code == 201
    directory = images.book_dir(data_dir, book_id)
    assert _stored(data_dir, book_id) == _page_files(2)

    response = client.delete(f"/api/books/{book_id}", headers=AUTH)

    assert response.status_code == 204
    assert response.content == b""
    assert not directory.exists()
    assert client.get(f"/api/books/{book_id}", headers=AUTH).status_code == 404
    assert client.get("/api/books", headers=AUTH).json() == []
    assert client.delete(f"/api/books/{book_id}", headers=AUTH).status_code == 404


def test_delete_book_without_pages(client: TestClient) -> None:
    book_id = _create_book(client)
    assert client.delete(f"/api/books/{book_id}", headers=AUTH).status_code == 204


# --- Upload --------------------------------------------------------------


def test_upload_of_three_photos_creates_nine_webp_files(client: TestClient, data_dir: Path) -> None:
    book_id = _create_book(client)

    response = _upload(client, book_id, [_jpeg(2400, 1600) for _ in range(3)])

    assert response.status_code == 201
    body = response.json()
    assert set(body) == BOOK_KEYS | {"pages"}
    assert body["page_count"] == 3
    assert all(set(page) == PAGE_KEYS for page in body["pages"])
    assert [page["index"] for page in body["pages"]] == [0, 1, 2]
    assert all((page["width"], page["height"]) == (2400, 1600) for page in body["pages"])

    assert _stored(data_dir, book_id) == _page_files(3)
    directory = images.book_dir(data_dir, book_id)
    for index in range(3):
        for width in images.WIDTHS:
            with Image.open(images.page_path(directory, index, width)) as stored:
                assert stored.format == "WEBP"
                assert stored.size == (width, width * 2 // 3)


def test_upload_appends_after_existing_pages(client: TestClient, data_dir: Path) -> None:
    book_id = _create_book(client)
    _upload(client, book_id, [_jpeg()])

    body = _upload(client, book_id, [_jpeg(), _jpeg()]).json()

    assert body["page_count"] == 3
    assert [page["index"] for page in body["pages"]] == [0, 1, 2]
    assert _stored(data_dir, book_id) == _page_files(3)


def test_portrait_photo_with_exif_rotation_is_stored_upright(
    client: TestClient, data_dir: Path
) -> None:
    # Pixel quer, Orientierung 6: so legt eine Telefonkamera ein Hochkantfoto ab.
    raw = Image.new("RGB", (300, 200), (255, 255, 255))
    raw.paste((220, 20, 20), (0, 0, 60, 60))
    exif = Image.Exif()
    exif[0x0112] = 6
    buffer = io.BytesIO()
    raw.save(buffer, format="JPEG", exif=exif.tobytes(), quality=95)
    book_id = _create_book(client)

    body = _upload(client, book_id, [buffer.getvalue()]).json()

    assert (body["pages"][0]["width"], body["pages"][0]["height"]) == (200, 300)
    path = images.page_path(images.book_dir(data_dir, book_id), 0, 1920)
    with Image.open(path) as stored:
        upright = stored.convert("RGB")
    assert upright.size == (200, 300)
    # Die Markierung aus der linken oberen Rohpixelecke liegt nach der Drehung oben rechts.
    pixel = upright.getpixel((170, 30))
    assert isinstance(pixel, tuple)
    assert pixel[0] > 180 and pixel[1] < 80 and pixel[2] < 80


def test_unreadable_image_is_rejected_with_422_and_creates_nothing(
    client: TestClient, data_dir: Path
) -> None:
    book_id = _create_book(client)

    response = _upload(client, book_id, [_jpeg(), b"kein Bild"])

    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "files", 1]
    assert _stored(data_dir, book_id) == []
    assert _book(client, book_id)["page_count"] == 0


def test_upload_without_files_is_rejected_with_422(client: TestClient) -> None:
    book_id = _create_book(client)
    response = client.post(f"/api/books/{book_id}/pages", headers=AUTH)
    assert response.status_code == 422


def _receive_count(path: str, app_headers: list[tuple[bytes, bytes]]) -> tuple[int, int]:
    """Schickt einen großen Upload direkt über ASGI und zählt, wie oft die Anwendung liest.

    Der TestClient liest den ganzen Body, bevor die Anwendung ihn sieht. Ob sie ihn ohne
    Anmeldung liest, zeigt nur der direkte Aufruf. Nach dem Muster in `test_archive.py`.
    """
    chunk = b"x" * MiB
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
        "path": path,
        "raw_path": path.encode(),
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


def _session_token(client: TestClient, book_id: str) -> str:
    """Startet eine Sitzung und liefert den Token des Vorlesers."""
    response = client.post("/api/sessions", json={"book_id": book_id}, headers=AUTH)
    assert response.status_code == 201
    token: str = response.json()["reader_url"].rsplit("/", 1)[1]
    return token


def test_upload_without_login_or_with_a_session_token_answers_404_before_reading_the_body(
    client: TestClient, data_dir: Path
) -> None:
    # Sonst legt jeder ohne Anmeldung bis zu 50 MiB auf die Platte, bevor 404 kommt (AP-31).
    book_id = _create_book(client)
    assert _upload(client, book_id, [_jpeg()]).status_code == 201
    path = f"/api/books/{book_id}/pages"
    token = _session_token(client, book_id).encode()

    for app_headers in ([], [(b"authorization", b"Bearer " + token)]):
        status, calls = _receive_count(path, app_headers)
        assert (status, calls) == (404, 0)

    assert _stored(data_dir, book_id) == _page_files(1)
    assert _book(client, book_id)["page_count"] == 1

    # Gegenprobe: Mit Anmeldung liest die Anwendung den Body.
    status, calls = _receive_count(path, [(b"authorization", AUTH["Authorization"].encode())])
    assert calls > 0
    assert status != 404


def test_upload_with_unreadable_multipart_answers_400_with_login_and_404_without(
    client: TestClient,
) -> None:
    book_id = _create_book(client)
    url = f"/api/books/{book_id}/pages"
    multipart = {"Content-Type": "multipart/form-data; boundary=x"}

    with_login = client.post(url, content=b"kaputt", headers={**AUTH, **multipart})
    without_login = client.post(url, content=b"kaputt", headers=multipart)

    assert with_login.status_code == 400
    assert without_login.status_code == 404


def test_upload_without_files_answers_422_even_for_an_unknown_book(client: TestClient) -> None:
    book_id = _create_book(client)

    for url in (f"/api/books/{book_id}/pages", f"/api/books/{uuid.uuid4()}/pages"):
        for data in (None, {"anderes": "1"}):
            response = client.post(url, data=data, headers=AUTH)

            assert response.status_code == 422, url
            [error] = response.json()["detail"]
            assert (error["loc"], error["msg"]) == (["body", "files"], "Field required"), url


@pytest.mark.parametrize("position", [0, 1])
def test_upload_with_text_instead_of_a_file_answers_422_and_creates_nothing(
    client: TestClient, data_dir: Path, position: int
) -> None:
    book_id = _create_book(client)
    entries: list[Any] = [("files", ("foto.jpg", _jpeg(), "image/jpeg"))]
    entries.insert(position, ("files", (None, "kein Bild")))

    for url in (f"/api/books/{book_id}/pages", f"/api/books/{uuid.uuid4()}/pages"):
        response = client.post(url, files=entries, headers=AUTH)

        assert response.status_code == 422, url
        [error] = response.json()["detail"]
        assert error["loc"] == ["body", "files", position], url

    assert _stored(data_dir, book_id) == []
    assert _book(client, book_id)["page_count"] == 0


def test_upload_to_unknown_book_answers_404(client: TestClient) -> None:
    response = _upload(client, str(uuid.uuid4()), [_jpeg()])

    assert response.status_code == 404
    assert response.json() == client.get("/api/gibt-es-nicht").json()


def test_image_over_15_mb_is_rejected_with_413(client: TestClient, data_dir: Path) -> None:
    book_id = _create_book(client)
    photo = _jpeg()
    # JPEG-Leser hören am Bildende auf; der Rest macht die Datei nur größer.
    too_big = photo + b"\0" * (15 * MiB + 1 - len(photo))
    at_limit = photo + b"\0" * (15 * MiB - len(photo))

    rejected = _upload(client, book_id, [_jpeg(), too_big])

    assert rejected.status_code == 413
    assert _stored(data_dir, book_id) == []
    assert _book(client, book_id)["page_count"] == 0

    assert _upload(client, book_id, [at_limit]).status_code == 201


def test_upload_over_60_pages_is_rejected_and_creates_nothing(
    client: TestClient, data_dir: Path
) -> None:
    tiny = _jpeg(8, 8)
    book_id = _create_book(client)

    assert _upload(client, book_id, [tiny] * 61).status_code == 413
    assert _stored(data_dir, book_id) == []
    assert _book(client, book_id)["page_count"] == 0

    assert _upload(client, book_id, [tiny] * 59).status_code == 201
    assert _upload(client, book_id, [tiny] * 2).status_code == 413
    assert _stored(data_dir, book_id) == _page_files(59)
    assert _book(client, book_id)["page_count"] == 59

    assert _upload(client, book_id, [tiny]).status_code == 201
    assert _book(client, book_id)["page_count"] == 60


def test_upload_over_200_mb_stored_is_rejected_and_creates_nothing(
    client: TestClient, data_dir: Path
) -> None:
    photo = _jpeg(1200, 800)
    rendered = images.render_page(io.BytesIO(photo)).size
    book_id = _create_book(client)
    directory = images.book_dir(data_dir, book_id)
    directory.mkdir(parents=True)
    # Eine dünn besetzte Datei belegt bis auf `rendered` Bytes die 200 MB, ohne Platz zu kosten.
    filler = directory / "filler"
    with filler.open("wb") as handle:
        handle.truncate(200 * MiB - rendered + 1)

    rejected = _upload(client, book_id, [photo])

    assert rejected.status_code == 413
    assert _stored(data_dir, book_id) == ["filler"]
    assert _book(client, book_id)["page_count"] == 0

    os.truncate(filler, 200 * MiB - rendered)
    assert _upload(client, book_id, [photo]).status_code == 201
    assert images.directory_size(directory) == 200 * MiB


# --- Umsortieren ---------------------------------------------------------


def test_reorder_changes_indices_without_recomputing_files(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    book_id = _create_book(client)
    colors = [(200, 0, 0), (0, 200, 0), (0, 0, 200)]
    pages = _upload(client, book_id, [_jpeg(color=color) for color in colors]).json()["pages"]
    ids = [page["id"] for page in pages]
    directory = images.book_dir(data_dir, book_id)

    def snapshot(index: int, width: int) -> tuple[bytes, int]:
        path = images.page_path(directory, index, width)
        return path.read_bytes(), path.stat().st_mtime_ns

    before = {
        (index, width): snapshot(index, width) for index in range(3) for width in images.WIDTHS
    }

    def forbidden(*_: object, **__: object) -> None:
        raise AssertionError("Beim Umsortieren wurde ein Bild neu berechnet")

    monkeypatch.setattr(images, "render_page", forbidden)
    monkeypatch.setattr(Image, "open", forbidden)
    monkeypatch.setattr(Image.Image, "save", forbidden)

    response = client.patch(
        f"/api/books/{book_id}/pages", json={"order": [ids[2], ids[0], ids[1]]}, headers=AUTH
    )

    assert response.status_code == 200
    reordered = [(page["id"], page["index"]) for page in response.json()["pages"]]
    assert reordered == [(ids[2], 0), (ids[0], 1), (ids[1], 2)]
    for new_index, old_index in [(0, 2), (1, 0), (2, 1)]:
        for width in images.WIDTHS:
            assert snapshot(new_index, width) == before[(old_index, width)]
    assert _stored(data_dir, book_id) == _page_files(3)


@pytest.mark.parametrize("case", ["leer", "unvollständig", "doppelt", "unbekannt", "zu-viele"])
def test_reorder_needs_every_page_exactly_once(
    client: TestClient, data_dir: Path, case: str
) -> None:
    book_id = _create_book(client)
    ids = [p["id"] for p in _upload(client, book_id, [_jpeg(), _jpeg()]).json()["pages"]]
    order = {
        "leer": [],
        "unvollständig": [ids[0]],
        "doppelt": [ids[0], ids[0]],
        "unbekannt": [ids[0], "unbekannt"],
        "zu-viele": [ids[1], ids[0], ids[0]],
    }[case]
    directory = images.book_dir(data_dir, book_id)

    def contents() -> dict[str, bytes]:
        return {name: (directory / name).read_bytes() for name in _stored(data_dir, book_id)}

    before = contents()

    response = client.patch(f"/api/books/{book_id}/pages", json={"order": order}, headers=AUTH)

    assert response.status_code == 422
    assert [p["id"] for p in _book(client, book_id)["pages"]] == ids
    assert contents() == before


# --- Texte und Fragen ----------------------------------------------------


def test_update_page_texts(client: TestClient) -> None:
    book_id = _create_book(client)
    page_id = _upload(client, book_id, [_jpeg()]).json()["pages"][0]["id"]

    response = client.patch(
        f"/api/pages/{page_id}",
        json={"text": "Es war einmal", "question": "Was siehst du?"},
        headers=AUTH,
    )

    assert response.status_code == 200
    page = response.json()
    assert set(page) == PAGE_KEYS
    assert (page["text"], page["question"]) == ("Es war einmal", "Was siehst du?")
    assert _book(client, book_id)["pages"][0] == page

    cleared = client.patch(
        f"/api/pages/{page_id}", json={"text": None, "question": None}, headers=AUTH
    )
    assert (cleared.json()["text"], cleared.json()["question"]) == (None, None)

    missing = client.patch(f"/api/pages/{page_id}", json={"text": "nur Text"}, headers=AUTH)
    assert missing.status_code == 422


# --- Bildauslieferung ----------------------------------------------------


def test_media_serves_image_only_with_owner_token(client: TestClient, data_dir: Path) -> None:
    book_id = _create_book(client)
    _upload(client, book_id, [_jpeg()])
    url = f"/media/books/{book_id}/0_480.webp"
    stored = images.page_path(images.book_dir(data_dir, book_id), 0, 480).read_bytes()

    with_header = client.get(url, headers=AUTH)
    assert with_header.status_code == 200
    assert with_header.headers["content-type"] == "image/webp"
    assert with_header.content == stored

    client.cookies.set(OWNER_COOKIE, TOKEN)
    assert client.get(url).status_code == 200
    client.cookies.clear()

    assert client.get(url).status_code == 404
    assert client.get(url, headers={"Authorization": "Bearer falsch"}).status_code == 404
    for other in (
        f"/media/books/{book_id}/0_800.webp",
        f"/media/books/{book_id}/1_480.webp",
        f"/media/books/{book_id}/x_480.webp",
        "/media/books/unbekannt/0_480.webp",
    ):
        assert client.get(other, headers=AUTH).status_code == 404, other


# --- Zugriffsschutz ------------------------------------------------------


def _all_requests(book_id: str, page_id: str) -> list[tuple[str, str, dict[str, Any]]]:
    return [
        ("GET", "/api/books", {}),
        ("POST", "/api/books", {"json": {"title": "Neu"}}),
        ("GET", f"/api/books/{book_id}", {}),
        ("DELETE", f"/api/books/{book_id}", {}),
        ("POST", f"/api/books/{book_id}/pages", {"files": [("files", ("f.jpg", _jpeg()))]}),
        ("PATCH", f"/api/books/{book_id}/pages", {"json": {"order": [page_id]}}),
        ("PATCH", f"/api/pages/{page_id}", {"json": {"text": "x", "question": None}}),
        ("GET", f"/media/books/{book_id}/0_480.webp", {}),
    ]


@pytest.mark.parametrize(
    ("headers", "cookie"),
    [
        ({}, None),
        ({"Authorization": "Bearer falsch"}, None),
        ({"Authorization": TOKEN}, None),
        ({"Authorization": f"Basic {TOKEN}"}, None),
        ({}, "falsch"),
    ],
    ids=["ohne", "falscher-token", "ohne-schema", "anderes-schema", "falsches-cookie"],
)
def test_without_valid_owner_token_every_endpoint_answers_404(
    client: TestClient, data_dir: Path, headers: dict[str, str], cookie: str | None
) -> None:
    book_id = _create_book(client)
    page_id = _upload(client, book_id, [_jpeg()]).json()["pages"][0]["id"]
    unknown_route = client.get("/api/gibt-es-nicht").json()
    if cookie is not None:
        client.cookies.set(OWNER_COOKIE, cookie)

    for method, url, kwargs in _all_requests(book_id, page_id):
        response = client.request(method, url, headers=headers, **kwargs)
        assert response.status_code == 404, (method, url)
        assert response.json() == unknown_route, (method, url)

    client.cookies.clear()
    book = _book(client, book_id)
    assert (book["page_count"], book["pages"][0]["text"]) == (1, None)
    assert len(client.get("/api/books", headers=AUTH).json()) == 1
    assert _stored(data_dir, book_id) == _page_files(1)


def test_upload_to_foreign_book_answers_404(
    client: TestClient, db: DbSession, data_dir: Path
) -> None:
    book_id, _ = _foreign_book(db, data_dir)
    files_before = _stored(data_dir, book_id)

    response = _upload(client, book_id, [_jpeg()])

    assert response.status_code == 404
    assert _stored(data_dir, book_id) == files_before
    db.expire_all()
    pages = repo.list_pages(db, repo.get_or_create_owner(db).id, book_id)
    assert pages == []


def test_foreign_book_is_invisible_on_every_endpoint(
    client: TestClient, db: DbSession, data_dir: Path
) -> None:
    book_id, page_id = _foreign_book(db, data_dir)
    unknown_route = client.get("/api/gibt-es-nicht").json()

    assert client.get("/api/books", headers=AUTH).json() == []
    for method, url, kwargs in _all_requests(book_id, page_id)[2:]:
        response = client.request(method, url, headers=AUTH, **kwargs)
        assert response.status_code == 404, (method, url)
        assert response.json() == unknown_route, (method, url)

    assert _stored(data_dir, book_id) == _page_files(1)


# --- Start ---------------------------------------------------------------


def test_first_start_creates_one_owner_and_restart_adds_none(data_dir: Path) -> None:
    def owners() -> list[Owner]:
        engine = make_engine(data_dir)
        with DbSession(engine) as session:
            found = list(session.exec(select(Owner)))
        engine.dispose()
        return found

    with TestClient(app):
        pass
    first = owners()
    with TestClient(app):
        pass
    second = owners()

    assert len(first) == 1
    assert first[0].name == "owner"
    assert [owner.id for owner in second] == [first[0].id]
    assert app.state.owner_id == first[0].id
