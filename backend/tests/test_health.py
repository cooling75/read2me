from collections.abc import Iterator
from pathlib import Path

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
