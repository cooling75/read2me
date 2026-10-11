"""Anmeldung des Owners, Sitzungstoken und Datenbanksitzung je Anfrage."""

import secrets
from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from sqlmodel import Session as DbSession

from app import invites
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


def _is_owner(request: Request) -> bool:
    candidates = (bearer_token(request), request.cookies.get(OWNER_COOKIE))
    return any(c is not None and is_owner_token(c) for c in candidates)


def require_owner(request: Request) -> str:
    """Liefert die `owner_id`, wenn Header oder Cookie den OWNER_TOKEN tragen; sonst 404."""
    if not _is_owner(request):
        raise not_found()
    owner_id: str = request.app.state.owner_id
    return owner_id


Db = Annotated[DbSession, Depends(get_db)]
OwnerId = Annotated[str, Depends(require_owner)]


def require_session(request: Request, db: Db) -> invites.Access:
    """Sitzung und Rolle zum Sitzungstoken im Header `Authorization: Bearer …`; sonst 404.

    Ungültig, abgelaufen und geschlossen sehen von außen gleich aus.
    """
    token = bearer_token(request)
    access = invites.check_token(db, token) if token is not None else None
    if not isinstance(access, invites.Access):
        raise not_found()
    return access


def require_book_access(request: Request, db: Db) -> str:
    """`owner_id` für den Owner oder für einen gültigen Sitzungstoken; sonst 404.

    Mit Sitzungstoken ist es die `owner_id` der Sitzung, nach der die Abfrage filtert. Er
    darf damit jedes Buch dieses Owners lesen, damit das Regal funktioniert; ein Buch eines
    anderen Owners findet die Abfrage nicht.
    """
    if _is_owner(request):
        owner_id: str = request.app.state.owner_id
        return owner_id
    return require_session(request, db).session.owner_id


SessionAccess = Annotated[invites.Access, Depends(require_session)]
BookOwnerId = Annotated[str, Depends(require_book_access)]
