from collections.abc import Iterator
from pathlib import Path

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.main import app

TOKEN = "test-owner-token"
ONE_YEAR = 365 * 24 * 60 * 60


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TestClient]:
    monkeypatch.setenv("OWNER_TOKEN", TOKEN)
    monkeypatch.setenv("BASE_URL", "https://testserver")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    # Das Cookie ist Secure und wird nur über https zurückgeschickt.
    with TestClient(app, base_url="https://testserver") as client:
        yield client
    get_settings.cache_clear()


def _cookie(response: httpx.Response) -> tuple[str, set[str]]:
    """Name=Wert und die Eigenschaften (klein geschrieben) des einen gesetzten Cookies."""
    headers = response.headers.get_list("set-cookie")
    assert len(headers) == 1
    name_value, *attributes = (part.strip() for part in headers[0].split(";"))
    return name_value, {attribute.lower() for attribute in attributes}


def test_login_with_correct_token_sets_cookie(client: TestClient) -> None:
    response = client.post("/api/login", json={"token": TOKEN})

    assert response.status_code == 204
    assert response.content == b""
    name_value, attributes = _cookie(response)
    assert name_value == f"read2me_owner={TOKEN}"
    assert {"httponly", "secure", "samesite=strict", "path=/", f"max-age={ONE_YEAR}"} <= attributes

    # Ohne Header, nur mit dem Cookie aus der Anmeldung
    assert client.get("/api/books").status_code == 200


@pytest.mark.parametrize("token", ["falsch", "", f"{TOKEN}x", TOKEN[:-1], "tëst-owner-token"])
def test_login_with_wrong_token_answers_404_without_cookie(client: TestClient, token: str) -> None:
    response = client.post("/api/login", json={"token": token})

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    assert "set-cookie" not in response.headers
    assert client.get("/api/books").status_code == 404


def test_login_without_token_field_answers_422(client: TestClient) -> None:
    response = client.post("/api/login", json={})
    assert response.status_code == 422
    assert "set-cookie" not in response.headers


def test_logout_removes_cookie(client: TestClient) -> None:
    client.post("/api/login", json={"token": TOKEN})
    assert client.get("/api/books").status_code == 200

    response = client.post("/api/logout")

    assert response.status_code == 204
    name_value, attributes = _cookie(response)
    assert name_value.startswith("read2me_owner=")
    assert {"httponly", "secure", "samesite=strict", "path=/", "max-age=0"} <= attributes
    assert client.get("/api/books").status_code == 404
