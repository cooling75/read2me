import io
import json
import logging
import os
import shutil
import subprocess
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFont

from app import ocr
from app.config import get_settings
from app.logging import JsonFormatter
from app.main import app

TOKEN = "test-owner-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
SECRET_TEXT = "Geheimer Vorlesetext"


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
    with TestClient(app, base_url="https://testserver") as client:
        yield client


def _jpeg() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (600, 400), (255, 255, 255)).save(buffer, format="JPEG")
    return buffer.getvalue()


def _page_image(lines: list[str]) -> bytes:
    """Schwarze Schrift auf weißem Grund, groß genug für Tesseract."""
    image = Image.new("RGB", (1600, 160 + 120 * len(lines)), (255, 255, 255))
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=72)
    for position, line in enumerate(lines):
        draw.text((80, 80 + 120 * position), line, fill=(0, 0, 0), font=font)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _book_with_page(client: TestClient, photo: bytes | None = None) -> str:
    book = client.post("/api/books", json={"title": "Der Mond"}, headers=AUTH)
    assert book.status_code == 201
    book_id = book.json()["id"]
    files = [("files", ("foto.jpg", photo or _jpeg(), "image/jpeg"))]
    uploaded = client.post(f"/api/books/{book_id}/pages", files=files, headers=AUTH)
    assert uploaded.status_code == 201
    page_id: str = uploaded.json()["pages"][0]["id"]
    return page_id


def _fake_tesseract(
    monkeypatch: pytest.MonkeyPatch, stdout: bytes = b"", error: BaseException | None = None
) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    def run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        calls.append({"command": command, **kwargs})
        if error is not None:
            raise error
        return subprocess.CompletedProcess(command, 0, stdout, b"")

    monkeypatch.setattr(ocr.subprocess, "run", run)
    return calls


def _log_entries(err: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in err.splitlines() if line.strip()]


# --- Akzeptanz: echtes Tesseract ------------------------------------------


def test_real_tesseract_reads_page_and_joins_hyphenated_word(client: TestClient) -> None:
    if shutil.which("tesseract") is None:
        if os.environ.get("READ2ME_REQUIRE_TESSERACT"):
            pytest.fail("tesseract fehlt, READ2ME_REQUIRE_TESSERACT ist gesetzt")
        pytest.skip("tesseract nicht installiert")
    page_id = _book_with_page(
        client, _page_image(["Im Garten wohnt ein klei-", "ner Zwerg mit roter Muetze."])
    )

    response = client.post(f"/api/pages/{page_id}/ocr", headers=AUTH)

    assert response.status_code == 200
    text: str = response.json()["text"]
    # Die Standardschrift setzt eng; geprüft werden die Wörter, nicht jedes Leerzeichen.
    for word in ("Garten", "wohnt", "kleiner", "Zwerg", "roter"):
        assert word in text
    assert "klei-" not in text
    assert "klei ner" not in text
    assert "\n" not in text


# --- Akzeptanz: Nachbearbeitung, eine Regel je Test -----------------------


def test_clean_rule_1_trims_lines_and_blank_lines_separate_paragraphs() -> None:
    assert (
        ocr.clean_text("  Hallo Welt.  \n\t\n  Zweiter Absatz.\t") == "Hallo Welt.\nZweiter Absatz."
    )
    assert ocr.clean_text("A.\n\n\n\nB.") == "A.\nB."


def test_clean_rule_2_joins_lines_with_a_space() -> None:
    assert ocr.clean_text("Der Mond\nscheint hell.") == "Der Mond scheint hell."


def test_clean_rule_2_drops_hyphen_before_lowercase() -> None:
    assert ocr.clean_text("Der Garten-\nzwerg lacht.") == "Der Gartenzwerg lacht."


def test_clean_rule_2_keeps_hyphen_before_uppercase() -> None:
    assert ocr.clean_text("Er schreibt eine E-\nMail an Oma.") == "Er schreibt eine E-Mail an Oma."


def test_clean_rule_3_drops_paragraphs_of_only_digits() -> None:
    assert ocr.clean_text("Es war einmal.\n\n12\n\nEnde.") == "Es war einmal.\nEnde."
    assert ocr.clean_text("Im Jahr 12 war es.\n\n7 Zwerge") == "Im Jahr 12 war es.\n7 Zwerge"


@pytest.mark.parametrize("end", [".", "!", "?", "…", ":", "“", "”", '"', "«", "»"])
def test_clean_rule_4_keeps_paragraphs_ending_in_sentence_end(end: str) -> None:
    assert ocr.clean_text(f"Der Mond{end}\n\nscheint.") == f"Der Mond{end}\nscheint."


def test_clean_rule_4_joins_paragraph_broken_inside_a_sentence() -> None:
    assert ocr.clean_text("Der Mond\n\nscheint hell.") == "Der Mond scheint hell."
    assert ocr.clean_text("Der Garten-\n\nzwerg lacht.") == "Der Gartenzwerg lacht."


def test_clean_rule_4_keeps_paragraph_before_uppercase() -> None:
    assert ocr.clean_text("Der Mond\n\nScheint hell.") == "Der Mond\nScheint hell."


def test_clean_rule_4_joins_across_a_dropped_page_number() -> None:
    assert ocr.clean_text("Der Mond\n\n12\n\nscheint hell.") == "Der Mond scheint hell."


def test_clean_rule_5_nothing_recognized_is_empty_string() -> None:
    assert ocr.clean_text("") == ""
    assert ocr.clean_text(" \n\n\t\n") == ""
    assert ocr.clean_text("\n\n12\n\n") == ""


# --- Akzeptanz: Zugriff ---------------------------------------------------


def test_unknown_page_answers_404(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _fake_tesseract(monkeypatch)
    response = client.post("/api/pages/gibt-es-nicht/ocr", headers=AUTH)
    assert response.status_code == 404
    assert calls == []


def test_page_of_another_owner_answers_404(
    client: TestClient, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlmodel import Session as DbSession

    from app import repository as repo
    from app.db import make_engine
    from app.models import Owner

    calls = _fake_tesseract(monkeypatch)
    engine = make_engine(data_dir)
    with DbSession(engine) as db:
        other = Owner(name="fremd")
        db.add(other)
        db.commit()
        book = repo.create_book(db, other.id, "Fremdes Buch")
        pages = repo.append_pages(db, other.id, book.id, [repo.NewPage(100, 100)])
        assert pages is not None
        foreign_page_id = pages[0].id
    engine.dispose()

    response = client.post(f"/api/pages/{foreign_page_id}/ocr", headers=AUTH)

    assert response.status_code == 404
    assert calls == []


def test_without_login_answers_404(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    page_id = _book_with_page(client)
    calls = _fake_tesseract(monkeypatch)
    anonymous = TestClient(app, base_url="https://testserver")
    assert anonymous.post(f"/api/pages/{page_id}/ocr").status_code == 404
    assert calls == []


def test_session_token_answers_404(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    page_id = _book_with_page(client)
    book_id = client.get("/api/books", headers=AUTH).json()[0]["id"]
    created = client.post("/api/sessions", json={"book_id": book_id}, headers=AUTH)
    assert created.status_code == 201
    session_token = created.json()["reader_url"].rsplit("/", 1)[1]
    calls = _fake_tesseract(monkeypatch)
    anonymous = TestClient(app, base_url="https://testserver")

    response = anonymous.post(
        f"/api/pages/{page_id}/ocr", headers={"Authorization": f"Bearer {session_token}"}
    )

    assert response.status_code == 404
    assert calls == []


# --- Akzeptanz: Aufruf und Folgen -----------------------------------------


def test_calls_tesseract_without_shell_with_png_on_stdin(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    page_id = _book_with_page(client)
    calls = _fake_tesseract(monkeypatch, stdout=b"Es war einmal.\n")

    response = client.post(f"/api/pages/{page_id}/ocr", headers=AUTH)

    assert response.status_code == 200
    assert response.json() == {"text": "Es war einmal."}
    assert len(calls) == 1
    assert calls[0]["command"] == ["tesseract", "stdin", "stdout", "-l", "deu", "--psm", "3"]
    assert calls[0]["timeout"] == 60
    assert calls[0]["check"] is True
    assert not calls[0].get("shell")
    assert calls[0]["input"].startswith(b"\x89PNG")


def test_nothing_recognized_answers_empty_text(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    page_id = _book_with_page(client)
    _fake_tesseract(monkeypatch, stdout=b"\n \n")
    response = client.post(f"/api/pages/{page_id}/ocr", headers=AUTH)
    assert response.status_code == 200
    assert response.json() == {"text": ""}


def test_text_and_question_stay_unchanged(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    page_id = _book_with_page(client)
    patched = client.patch(
        f"/api/pages/{page_id}",
        json={"text": "Mein Text", "question": "Meine Frage?"},
        headers=AUTH,
    )
    assert patched.status_code == 200
    _fake_tesseract(monkeypatch, stdout=b"Ganz anderer Text.")

    assert client.post(f"/api/pages/{page_id}/ocr", headers=AUTH).status_code == 200

    book_id = client.get("/api/books", headers=AUTH).json()[0]["id"]
    page = client.get(f"/api/books/{book_id}", headers=AUTH).json()["pages"][0]
    assert page["text"] == "Mein Text"
    assert page["question"] == "Meine Frage?"


def test_two_simultaneous_requests_run_one_after_the_other(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    page_id = _book_with_page(client)
    state = {"running": 0, "peak": 0, "total": 0}
    guard = threading.Lock()

    def run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        with guard:
            state["running"] += 1
            state["total"] += 1
            state["peak"] = max(state["peak"], state["running"])
        time.sleep(0.2)
        with guard:
            state["running"] -= 1
        return subprocess.CompletedProcess(command, 0, b"Text.", b"")

    monkeypatch.setattr(ocr.subprocess, "run", run)
    statuses: list[int] = []

    def request() -> None:
        statuses.append(client.post(f"/api/pages/{page_id}/ocr", headers=AUTH).status_code)

    threads = [threading.Thread(target=request) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert statuses == [200, 200]
    assert state["total"] == 2
    assert state["peak"] == 1


# --- Akzeptanz: Fehler und Log --------------------------------------------


@pytest.mark.parametrize(
    "error",
    [
        FileNotFoundError("tesseract"),
        subprocess.TimeoutExpired(["tesseract"], 60),
        subprocess.CalledProcessError(1, ["tesseract"], output=SECRET_TEXT.encode(), stderr=b"x"),
    ],
    ids=["missing", "timeout", "exit-code"],
)
def test_failure_answers_503_without_details_and_logs_ocr_failed(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    capfd: pytest.CaptureFixture[str],
    error: BaseException,
) -> None:
    page_id = _book_with_page(client)
    _fake_tesseract(monkeypatch, error=error)
    capfd.readouterr()

    response = client.post(f"/api/pages/{page_id}/ocr", headers=AUTH)

    assert response.status_code == 503
    assert response.json() == {"detail": "Service Unavailable"}
    entries = _log_entries(capfd.readouterr().err)
    failed = [entry for entry in entries if entry["event"] == "ocr_failed"]
    assert len(failed) == 1
    assert failed[0]["exception"] == type(error).__name__
    assert SECRET_TEXT not in json.dumps(entries)


def test_log_never_contains_recognized_text_or_tesseract_output(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    page_id = _book_with_page(client)
    capfd.readouterr()

    _fake_tesseract(monkeypatch, stdout=SECRET_TEXT.encode())
    assert client.post(f"/api/pages/{page_id}/ocr", headers=AUTH).status_code == 200
    error = subprocess.CalledProcessError(1, ["tesseract"], output=SECRET_TEXT.encode())
    error.stderr = SECRET_TEXT.encode()
    _fake_tesseract(monkeypatch, error=error)
    assert client.post(f"/api/pages/{page_id}/ocr", headers=AUTH).status_code == 503

    logged = capfd.readouterr()
    assert SECRET_TEXT not in logged.err
    assert SECRET_TEXT not in logged.out
    assert any(entry["event"] == "ocr_failed" for entry in _log_entries(logged.err))
