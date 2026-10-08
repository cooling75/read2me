"""Anmeldung des Owners und Datenbanksitzung je Anfrage."""

import secrets
from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from sqlmodel import Session as DbSession

from app.config import get_settings

OWNER_COOKIE = "read2me_owner"


def not_found() -> HTTPException:
    # Derselbe Körper wie bei einer unbekannten Adresse: verrät nicht, ob es etwas gibt.
    return HTTPException(status_code=404, detail="Not Found")


def get_db(request: Request) -> Iterator[DbSession]:
    with DbSession(request.app.state.engine) as db:
        yield db


def is_owner_token(candidate: str) -> bool:
    # Als Bytes vergleichen: compare_digest lehnt Zeichenketten mit Nicht-ASCII ab.
    expected = get_settings().owner_token.encode()
    return secrets.compare_digest(candidate.encode(), expected)


def bearer_token(request: Request) -> str | None:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    return token.strip()


def require_owner(request: Request) -> str:
    """Liefert die `owner_id`, wenn Header oder Cookie den OWNER_TOKEN tragen; sonst 404."""
    candidates = (bearer_token(request), request.cookies.get(OWNER_COOKIE))
    if not any(c is not None and is_owner_token(c) for c in candidates):
        raise not_found()
    owner_id: str = request.app.state.owner_id
    return owner_id


Db = Annotated[DbSession, Depends(get_db)]
OwnerId = Annotated[str, Depends(require_owner)]
