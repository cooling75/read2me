import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import ConfigError, get_settings
from app.main import app


@pytest.fixture(autouse=True)
def fresh_settings() -> Iterator[None]:
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def test_health_returns_ok(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("OWNER_TOKEN", "test-owner-token")
    monkeypatch.setenv("BASE_URL", "http://testserver")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))

    with TestClient(app) as client:
        response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.parametrize("missing", ["OWNER_TOKEN", "BASE_URL"])
def test_startup_fails_without_required_variable(
    monkeypatch: pytest.MonkeyPatch, missing: str
) -> None:
    monkeypatch.setenv("OWNER_TOKEN", "test-owner-token")
    monkeypatch.setenv("BASE_URL", "http://testserver")
    monkeypatch.delenv(missing)

    with pytest.raises(ConfigError, match=missing), TestClient(app):
        pass


def startup_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("OWNER_TOKEN", "test-owner-token")
    monkeypatch.setenv("BASE_URL", "http://testserver")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))


def test_startup_rejects_example_owner_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    startup_env(monkeypatch, tmp_path)
    example = Path(__file__).resolve().parents[2] / ".env.example"
    placeholder = next(
        line.removeprefix("OWNER_TOKEN=")
        for line in example.read_text(encoding="utf-8").splitlines()
        if line.startswith("OWNER_TOKEN=")
    )
    monkeypatch.setenv("OWNER_TOKEN", placeholder)

    with pytest.raises(ConfigError, match="OWNER_TOKEN.*Platzhalter") as error, TestClient(app):
        pass

    assert placeholder not in str(error.value)
    log = capsys.readouterr().err
    assert "owner_token_placeholder" in log
    assert placeholder not in log
    assert not any(tmp_path.iterdir())


@pytest.mark.parametrize("token", ["x", "ERSETZEN-DURCH-EIGENEN-ZUFALLSWERT-privat"])
def test_startup_accepts_custom_owner_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, token: str
) -> None:
    startup_env(monkeypatch, tmp_path)
    monkeypatch.setenv("OWNER_TOKEN", token)

    with TestClient(app) as client:
        assert client.post("/api/login", json={"token": token}).status_code == 204


def log_entries(capsys: pytest.CaptureFixture[str]) -> list[dict[str, Any]]:
    lines = capsys.readouterr().err.splitlines()
    return [json.loads(line) for line in lines if line.startswith("{")]


def test_startup_logs_dev_without_version(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    startup_env(monkeypatch, tmp_path)
    monkeypatch.delenv("READ2ME_VERSION", raising=False)

    with TestClient(app):
        pass

    [entry] = [e for e in log_entries(capsys) if e["event"] == "startup"]
    assert entry["version"] == "dev"
    assert entry["level"] == "info"


def test_startup_logs_dev_with_empty_version(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    startup_env(monkeypatch, tmp_path)
    monkeypatch.setenv("READ2ME_VERSION", "  ")

    with TestClient(app):
        pass

    [entry] = [e for e in log_entries(capsys) if e["event"] == "startup"]
    assert entry["version"] == "dev"


def test_startup_logs_the_version_once_and_nothing_else_names_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    startup_env(monkeypatch, tmp_path)
    monkeypatch.setenv("READ2ME_VERSION", "1.2.0")
    owner = {"Authorization": "Bearer test-owner-token"}

    with TestClient(app) as client:
        responses = [
            client.get("/health"),
            client.get("/api/books", headers=owner),
            client.get("/api/shelf"),
            client.get("/openapi.json"),
            client.post("/api/login", json={"token": "falsch"}),
        ]

    for response in responses:
        assert "1.2.0" not in response.text
        assert "1.2.0" not in str(response.headers)
    entries = log_entries(capsys)
    assert [e["version"] for e in entries if e["event"] == "startup"] == ["1.2.0"]
    assert [e for e in entries if e["event"] != "startup" and "1.2.0" in json.dumps(e)] == []
    assert len(entries) > 1  # Die Anfragen wurden protokolliert, ohne die Version.
