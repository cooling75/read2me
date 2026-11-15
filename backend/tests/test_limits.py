"""AP-8: Betriebsminimum. Rate Limits, Obergrenze für den Body, Logging, /health."""

import ast
import asyncio
import base64
import io
import ipaddress
import itertools
import json
import logging
import os
import re
import socket
import sys
import threading
import time
import uuid
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from starlette.responses import JSONResponse
from starlette.testclient import WebSocketDenialResponse
from starlette.types import Message, Receive, Scope, Send

from app.config import get_settings
from app.limits import (
    MAX_BODY_BYTES,
    MAX_IMPORT_BODY_BYTES,
    MAX_UPLOAD_BODY_BYTES,
    BodyLimit,
    RateLimiter,
)
from app.logging import JsonFormatter
from app.main import app

TOKEN = "test-owner-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
IP = "203.0.113.7"
TITLE = "Der geheime Buchtitel"
FILENAME = "geheimes-foto-4711.jpg"
PAGE_TEXT = "Und dann kam der geheime Satz."
FOREIGN_TOKEN = "kein-echter-token-aber-geheim"
MiB = 1024 * 1024
# Ohne diesen Content-Type liest FastAPI den Body eines Uploads gar nicht erst.
MULTIPART = {"Content-Type": "multipart/form-data; boundary=x"}
APP_DIR = Path(__file__).resolve().parent.parent / "app"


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
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("OWNER_TOKEN", TOKEN)
    monkeypatch.setenv("BASE_URL", "https://testserver")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    yield tmp_path
    get_settings.cache_clear()


@pytest.fixture
def client(data_dir: Path) -> Iterator[TestClient]:
    # Eine echte Adresse statt "testclient", damit eine geloggte IP auffiele.
    with TestClient(app, base_url="https://testserver", client=(IP, 50000)) as client:
        yield client


def _jpeg() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (600, 400), (200, 40, 40)).save(buffer, format="JPEG")
    return buffer.getvalue()


def _create_book(client: TestClient, title: str = TITLE) -> str:
    response = client.post("/api/books", json={"title": title}, headers=AUTH)
    assert response.status_code == 201
    book_id: str = response.json()["id"]
    return book_id


def _log_entries(err: str) -> list[dict[str, Any]]:
    """Jede Zeile der Logausgabe muss eine JSON-Zeile sein."""
    return [json.loads(line) for line in err.splitlines() if line.strip()]


# --- Akzeptanz: Rate Limits -----------------------------------------------


def test_eleventh_session_creation_in_a_minute_answers_429(client: TestClient) -> None:
    book_id = _create_book(client)

    responses = [
        client.post("/api/sessions", json={"book_id": book_id}, headers=AUTH) for _ in range(11)
    ]

    assert [r.status_code for r in responses] == [201] * 10 + [429]
    assert responses[-1].json() == {"detail": "Too Many Requests"}

    # Eine andere Adresse hat ihr eigenes Kontingent.
    other = TestClient(app, base_url="https://testserver", client=("203.0.113.8", 50000))
    assert other.post("/api/sessions", json={"book_id": book_id}, headers=AUTH).status_code == 201


def test_eleventh_login_attempt_in_a_minute_answers_429(client: TestClient) -> None:
    statuses = [client.post("/api/login", json={"token": "falsch"}).status_code for _ in range(11)]

    assert statuses == [404] * 10 + [429]
    # Auch der richtige Token kommt danach nicht mehr durch.
    response = client.post("/api/login", json={"token": TOKEN})
    assert response.status_code == 429
    assert "set-cookie" not in response.headers


def test_sixty_first_upload_in_a_minute_answers_429(client: TestClient) -> None:
    # Gezählt wird die Anfrage, nicht ihr Erfolg: Diese gehen alle ins Leere.
    url = f"/api/books/{uuid.uuid4()}/pages"
    files = [("files", ("foto.jpg", _jpeg(), "image/jpeg"))]

    statuses = [client.post(url, files=files, headers=AUTH).status_code for _ in range(61)]

    assert statuses == [404] * 60 + [429]


def test_twenty_first_websocket_handshake_in_a_minute_is_denied(client: TestClient) -> None:
    url = f"/ws/{uuid.uuid4()}"
    for _ in range(20):
        with client.websocket_connect(url):
            pass

    with pytest.raises(WebSocketDenialResponse) as denied, client.websocket_connect(url):
        pass

    assert denied.value.status_code == 429


def test_rate_limits_forget_after_a_minute() -> None:
    now = [0.0]
    limiter = RateLimiter(lambda: now[0])

    assert all(limiter.allow("logins", "a", 3) for _ in range(3))
    assert not limiter.allow("logins", "a", 3)
    # Eigenes Kontingent je Name und je Client
    assert limiter.allow("sessions", "a", 3)
    assert limiter.allow("logins", "b", 3)

    now[0] = 59.9
    assert not limiter.allow("logins", "a", 3)
    now[0] = 60.0
    assert limiter.allow("logins", "a", 3)


def test_rate_limiter_drops_idle_clients() -> None:
    now = [0.0]
    limiter = RateLimiter(lambda: now[0])
    for number in range(1000):
        limiter.allow("logins", f"client-{number}", 10)

    now[0] = 61.0
    limiter.allow("logins", "late", 10)

    assert list(limiter._hits) == [("logins", "late")]


# --- Akzeptanz: kein X-Forwarded-For --------------------------------------


def test_forwarded_header_does_not_choose_the_bucket(client: TestClient) -> None:
    statuses = [
        client.post(
            "/api/login", json={"token": "falsch"}, headers={"X-Forwarded-For": f"198.51.100.{i}"}
        ).status_code
        for i in range(11)
    ]

    assert statuses == [404] * 10 + [429]


@pytest.mark.parametrize("name", ["logging.py", "limits.py", "main.py"])
def test_package_never_reads_the_forwarded_header(name: str) -> None:
    tree = ast.parse((APP_DIR / name).read_text())
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str | bytes):
            value = node.value.decode() if isinstance(node.value, bytes) else node.value
            assert "forwarded" not in value.lower(), f"{name} liest den Forwarded-Header"


# --- Akzeptanz: Obergrenze für den Body -----------------------------------


def _endless_upload(mebibytes: int) -> Iterator[bytes]:
    """Der Anfang eines gültigen Multipart-Uploads, dann nur noch Bilddaten ohne Ende."""
    yield (
        b'--x\r\nContent-Disposition: form-data; name="files"; filename="a.jpg"\r\n'
        b"Content-Type: image/jpeg\r\n\r\n"
    )
    for _ in range(mebibytes):
        yield b"x" * MiB


def test_upload_over_50_mib_answers_413(client: TestClient) -> None:
    url = f"/api/books/{uuid.uuid4()}/pages"

    response = client.post(url, content=_endless_upload(51), headers={**MULTIPART, **AUTH})

    assert response.status_code == 413
    assert response.json() == {"detail": "Request Entity Too Large"}


def test_upload_over_50_mib_without_login_answers_404(client: TestClient) -> None:
    # Die Anmeldung kommt vor dem Body (AP-31): Die Grenze greift gar nicht erst.
    url = f"/api/books/{uuid.uuid4()}/pages"

    response = client.post(url, content=_endless_upload(51), headers=MULTIPART)

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


@pytest.mark.parametrize("path", ["/api/books", f"/api/books/{uuid.uuid4()}/pages"])
def test_other_request_over_1_mib_answers_413_without_content_length(
    client: TestClient, path: str
) -> None:
    def chunks() -> Iterator[bytes]:
        for _ in range(3):
            yield b"x" * (512 * 1024)

    # Eine PATCH-Anfrage an den Upload-Pfad ist kein Upload und bekommt 1 MiB.
    method = "PATCH" if path.endswith("/pages") else "POST"
    request = client.build_request(method, path, content=chunks(), headers=AUTH)
    assert "content-length" not in request.headers

    assert client.send(request).status_code == 413


async def _run_body_limit(
    method: str, path: str, chunks: Iterable[bytes]
) -> tuple[list[Message], int]:
    """Treibt BodyLimit direkt an. Liefert die gesendeten Nachrichten und die gelesenen Bytes."""
    pulled = 0
    remaining = iter(chunks)

    async def receive() -> Message:
        nonlocal pulled
        chunk = next(remaining, None)
        if chunk is None:
            return {"type": "http.request", "body": b"", "more_body": False}
        pulled += len(chunk)
        return {"type": "http.request", "body": chunk, "more_body": True}

    async def reads_everything(scope: Scope, receive: Receive, send: Send) -> None:
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                # Wie Starlette: eine abgebrochene Verbindung ist für die Anwendung ein Fehler.
                raise RuntimeError("Client disconnected")
            if not message.get("more_body"):
                break
        await JSONResponse({"ok": True})(scope, receive, send)

    sent: list[Message] = []

    async def send(message: Message) -> None:
        sent.append(message)

    scope = {"type": "http", "method": method, "path": path, "headers": []}
    await BodyLimit(reads_everything)(scope, receive, send)
    return sent, pulled


def test_upload_over_50_mib_is_cut_off_after_the_limit_plus_one_read_buffer() -> None:
    buffer = 64 * 1024
    # 62,5 MiB in Häppchen, lang genug, um den Server bis zum Ende lesen zu sehen.
    chunks = (b"x" * buffer for _ in range(1000))

    sent, pulled = asyncio.run(_run_body_limit("POST", f"/api/books/{uuid.uuid4()}/pages", chunks))

    assert sent[0]["status"] == 413
    assert (b"connection", b"close") in sent[0]["headers"]
    assert MAX_UPLOAD_BODY_BYTES < pulled <= MAX_UPLOAD_BODY_BYTES + buffer
    # Die Antwort der Anwendung, die über die abgebrochene Verbindung stolpert, kommt nicht an.
    assert [m["type"] for m in sent] == ["http.response.start", "http.response.body"]


def test_other_request_over_1_mib_is_cut_off_after_the_limit_plus_one_read_buffer() -> None:
    buffer = 64 * 1024
    chunks = (b"x" * buffer for _ in range(1000))

    sent, pulled = asyncio.run(_run_body_limit("POST", "/api/books", chunks))

    assert sent[0]["status"] == 413
    assert MAX_BODY_BYTES < pulled <= MAX_BODY_BYTES + buffer


@pytest.mark.parametrize(
    ("method", "path", "limit"),
    [
        ("POST", "/api/books", MAX_BODY_BYTES),
        ("POST", f"/api/books/{uuid.uuid4()}/pages", MAX_UPLOAD_BODY_BYTES),
    ],
)
def test_body_exactly_at_the_limit_passes_and_one_more_byte_does_not(
    method: str, path: str, limit: int
) -> None:
    def body(size: int) -> list[bytes]:
        return [b"x" * (size // 2), b"x" * (size - size // 2)]

    sent, _ = asyncio.run(_run_body_limit(method, path, body(limit)))
    assert sent[0]["status"] == 200

    sent, _ = asyncio.run(_run_body_limit(method, path, body(limit + 1)))
    assert sent[0]["status"] == 413


def test_import_body_up_to_2_gib_passes_and_one_more_byte_answers_413() -> None:
    # Immer dasselbe Stück von 1 MiB, damit der Test keine 2 GiB Speicher braucht.
    chunk = b"x" * MiB

    def body(extra: int) -> Iterator[bytes]:
        yield from itertools.repeat(chunk, MAX_IMPORT_BODY_BYTES // MiB)
        yield b"x" * extra

    sent, _ = asyncio.run(_run_body_limit("POST", "/api/import", body(0)))
    assert sent[0]["status"] == 200

    sent, pulled = asyncio.run(_run_body_limit("POST", "/api/import", body(1)))
    assert sent[0]["status"] == 413
    assert (b"connection", b"close") in sent[0]["headers"]
    assert pulled == MAX_IMPORT_BODY_BYTES + 1


def test_import_body_over_1_mib_reaches_the_login_check(client: TestClient) -> None:
    # Ohne die eigene Grenze bekäme das Einspielen nur 1 MiB wie jede andere Anfrage.
    files = {"file": ("sicherung.zip", b"x" * (3 * MiB), "application/zip")}

    assert client.post("/api/import", files=files).status_code == 404
    # Die große Grenze gilt nur für POST.
    sent, _ = asyncio.run(_run_body_limit("PUT", "/api/import", [b"x" * (MAX_BODY_BYTES + 1)]))
    assert sent[0]["status"] == 413


# --- Akzeptanz: /health ---------------------------------------------------


def test_health_is_ok(client: TestClient) -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.skipif(os.geteuid() == 0, reason="root darf auch in schreibgeschützte Verzeichnisse")
def test_health_reports_an_error_when_data_dir_is_not_writable(
    client: TestClient, data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data_dir.chmod(0o500)
    try:
        response = client.get("/health")
    finally:
        data_dir.chmod(0o700)

    assert response.status_code == 503
    assert response.json() == {"status": "error"}
    assert str(data_dir) not in response.text
    assert str(data_dir) not in capsys.readouterr().err


def test_health_reports_an_error_when_data_dir_is_gone(
    client: TestClient,
    data_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Gilt auch für root: Das Verzeichnis ist nicht erreichbar, egal mit welchen Rechten.
    gone = data_dir / "weg"
    monkeypatch.setenv("DATA_DIR", str(gone))
    get_settings.cache_clear()

    response = client.get("/health")

    assert response.status_code == 503
    assert response.json() == {"status": "error"}
    assert str(gone) not in response.text
    err = capsys.readouterr().err
    assert str(gone) not in err
    assert "health_failed" in err


def test_health_reports_an_error_when_the_database_is_unreachable(
    client: TestClient,
    data_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    missing = data_dir / "weg" / "read2me.db"
    monkeypatch.setattr(app.state, "engine", create_engine(f"sqlite:///{missing}"))

    response = client.get("/health")

    assert response.status_code == 503
    assert response.json() == {"status": "error"}
    assert str(missing) not in response.text
    assert str(missing) not in capsys.readouterr().err


# --- Logformat ------------------------------------------------------------


def _record(**extra: object) -> logging.LogRecord:
    record = logging.LogRecord("app.x", logging.WARNING, __file__, 1, "token=%s", ("geheim",), None)
    record.__dict__.update(extra)
    return record


def test_formatter_writes_a_json_line_with_timestamp_event_and_session() -> None:
    session_id = str(uuid.uuid4())

    line = JsonFormatter().format(_record(event="message_rejected", session_id=session_id))

    entry = json.loads(line)
    assert "\n" not in line
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", entry["ts"])
    assert entry["level"] == "warning"
    assert (entry["event"], entry["session_id"]) == ("message_rejected", session_id)


def test_formatter_prints_neither_the_message_nor_unlisted_fields() -> None:
    line = JsonFormatter().format(
        _record(event="demo", token="geheim", filename=FILENAME, title=TITLE, ip=IP)
    )

    assert set(json.loads(line)) == {"ts", "level", "event"}
    for secret in ("geheim", FILENAME, TITLE, IP):
        assert secret not in line


def test_formatter_prints_the_kind_and_place_of_an_error_but_not_its_message() -> None:
    try:
        raise ValueError(f"Buchtitel {TITLE} kaputt")
    except ValueError:
        record = _record(event="demo")
        record.exc_info = sys.exc_info()

    line = JsonFormatter().format(record)

    entry = json.loads(line)
    assert entry["exception"] == "ValueError"
    assert entry["where"][-1].endswith(
        "test_formatter_prints_the_kind_and_place_of_an_error_but_not_its_message"
    )
    assert TITLE not in line


# --- Akzeptanz: kein Token, Buchtitel, Dateiname oder IP im Log ------------


def _assert_no_ip(err: str) -> None:
    assert re.search(r"\b\d{1,3}(\.\d{1,3}){3}\b", err) is None
    for entry in _log_entries(err):
        for value in entry.values():
            if isinstance(value, str):
                with pytest.raises(ValueError):
                    ipaddress.ip_address(value)


def test_log_of_a_complete_flow_holds_no_token_title_filename_or_ip(
    client: TestClient, capsys: pytest.CaptureFixture[str]
) -> None:
    assert client.post("/api/login", json={"token": TOKEN}).status_code == 204
    assert client.post("/api/login", json={"token": FOREIGN_TOKEN}).status_code == 404
    book_id = _create_book(client)
    files = [("files", (FILENAME, _jpeg(), "image/jpeg"))]
    page = client.post(f"/api/books/{book_id}/pages", files=files).json()["pages"][0]
    patched = client.patch(f"/api/pages/{page['id']}", json={"text": PAGE_TEXT, "question": None})
    assert patched.status_code == 200
    started = client.post("/api/sessions", json={"book_id": book_id}).json()
    session_id = started["session_id"]
    reader = started["reader_url"].rsplit("/", 1)[1]
    listener = started["invite_url"].rsplit("/", 1)[1]
    tokens = [TOKEN, reader, listener, FOREIGN_TOKEN]

    client.get(f"/invite/{reader}")
    client.get("/api/invite", headers={"Authorization": f"Bearer {listener}"})
    client.get(f"/api/books/{book_id}", headers={"Authorization": f"Bearer {listener}"})
    client.get(f"/media/books/{book_id}/0_480.webp", headers={"Authorization": f"Bearer {reader}"})
    client.get(f"/invite/{FOREIGN_TOKEN}")
    client.get("/api/invite", headers={"Authorization": f"Bearer {FOREIGN_TOKEN}"})
    client.post(f"/api/sessions/{FOREIGN_TOKEN}/close")
    with (
        client.websocket_connect(f"/ws/{session_id}") as one,
        client.websocket_connect(f"/ws/{session_id}") as two,
    ):
        one.send_json({"type": "join", "token": reader})
        one.receive_json()
        two.send_json({"type": "join", "token": listener})
        two.receive_json()
        one.receive_json()
        two.send_json({"type": "turn", "page": 0})  # verworfen und protokolliert
        one.send_json({"type": "turn", "page": 0})
        one.receive_json()
        two.receive_json()
        client.post(f"/api/sessions/{session_id}/close")
    client.get("/health")
    client.delete(f"/api/books/{book_id}")

    err = capsys.readouterr().err
    entries = _log_entries(err)

    # Die Suche läuft über echte Einträge, nicht über eine leere Ausgabe.
    assert all({"ts", "level", "event"} <= set(entry) for entry in entries)
    requests = [entry for entry in entries if entry["event"] == "request"]
    assert len(requests) >= 15
    assert {"event": "message_rejected", "session_id": session_id, "role": "listener"}.items() <= {
        k: v for e in entries if e["event"] == "message_rejected" for k, v in e.items()
    }.items()
    # Das Routenmuster steht im Log, nie der Pfad mit dem Token.
    assert any(e["route"] == "/invite/{token}" and e["status"] == 404 for e in requests)
    # Die Kennung stammt vom Client: nur eine echte UUID kommt ins Log.
    closes = [e for e in requests if e.get("route") == "/api/sessions/{session_id}/close"]
    assert sorted(e.get("session_id") for e in closes if e["status"] == 204) == [session_id]
    assert all("session_id" not in e for e in closes if e["status"] == 404)

    for secret in (*tokens, TITLE, FILENAME, PAGE_TEXT, IP):
        assert secret not in err
    _assert_no_ip(err)


# --- Uvicorn selbst -------------------------------------------------------


@pytest.fixture
def live_port(data_dir: Path, capsys: pytest.CaptureFixture[str]) -> Iterator[int]:
    """Die Anwendung unter echtem Uvicorn, mit der Standard-Logkonfiguration von Uvicorn.

    Hängt von capsys ab: Uvicorn bindet seine Handler beim Start an das dann aktuelle
    `sys.stderr`; das muss schon das von capsys sein, sonst fehlt dessen Ausgabe im Test.
    """
    config = uvicorn.Config(app, host="127.0.0.1", port=0, access_log=False)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        assert time.monotonic() < deadline, "Uvicorn ist nicht gestartet"
        time.sleep(0.01)
    port: int = server.servers[0].sockets[0].getsockname()[1]
    yield port
    server.should_exit = True
    thread.join(timeout=10)


def _handshake(port: int, session_id: str) -> tuple[socket.socket, bytes]:
    """Ein WebSocket-Verbindungsaufbau von Hand. Liefert die Verbindung und die Statuszeile."""
    key = base64.b64encode(os.urandom(16)).decode()
    request = (
        f"GET /ws/{session_id} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
        f"Upgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
    sock = socket.create_connection(("127.0.0.1", port), timeout=5)
    sock.sendall(request.encode())
    return sock, sock.recv(4096).split(b"\r\n", 1)[0]


def test_uvicorn_never_writes_the_client_address_to_the_log(
    live_port: int, capsys: pytest.CaptureFixture[str]
) -> None:
    base = f"http://127.0.0.1:{live_port}"
    book_id = httpx.post(f"{base}/api/books", json={"title": TITLE}, headers=AUTH).json()["id"]
    started = httpx.post(f"{base}/api/sessions", json={"book_id": book_id}, headers=AUTH).json()
    httpx.get(f"{base}/health")
    httpx.get(f"{base}/invite/{FOREIGN_TOKEN}")
    # Uvicorn schreibt beim Verbindungsaufbau eine INFO-Zeile mit der Client-Adresse.
    sock, status_line = _handshake(live_port, started["session_id"])
    assert status_line.startswith(b"HTTP/1.1 101")
    sock.close()
    time.sleep(0.2)

    err = capsys.readouterr().err
    assert "request" in err
    assert "127.0.0.1" not in err
    assert FOREIGN_TOKEN not in err
    assert TITLE not in err
    assert "::1" not in err


def test_denied_websocket_handshake_answers_429_under_uvicorn(live_port: int) -> None:
    session_id = str(uuid.uuid4())
    for _ in range(20):
        sock, status_line = _handshake(live_port, session_id)
        assert status_line.startswith(b"HTTP/1.1 101")
        sock.close()

    sock, status_line = _handshake(live_port, session_id)
    sock.close()

    assert status_line.startswith(b"HTTP/1.1 429")


def test_oversized_upload_answers_413_under_uvicorn(live_port: int) -> None:
    timeout = httpx.Timeout(20)
    response = httpx.post(
        f"http://127.0.0.1:{live_port}/api/books/{uuid.uuid4()}/pages",
        content=_endless_upload(60),
        headers={**MULTIPART, **AUTH},
        timeout=timeout,
    )

    assert response.status_code == 413


def test_oversized_upload_without_login_answers_404_under_uvicorn(live_port: int) -> None:
    # Vor AP-31 kam hier 400 „Invalid multipart data.“: Der Server hatte den Body schon
    # gelesen und zerlegt, bevor er nach der Anmeldung fragte.
    timeout = httpx.Timeout(20)
    response = httpx.post(
        f"http://127.0.0.1:{live_port}/api/books/{uuid.uuid4()}/pages",
        content=_endless_upload(60),
        headers=MULTIPART,
        timeout=timeout,
    )

    assert response.status_code == 404
