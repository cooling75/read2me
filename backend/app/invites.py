"""Sitzungstoken: anlegen, prüfen, Sitzungen schließen.

Gespeichert wird nur sha256(token). Den Klartext gibt es einmal in der Antwort
auf POST /api/sessions, danach nirgends mehr; er wird auch nicht geloggt.
"""

import hashlib
import secrets
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Literal

from sqlmodel import Session as DbSession

from app import repository as repo
from app import rooms
from app.config import get_settings
from app.models import Session, utcnow

READER = "reader"
LISTENER = "listener"
TOKEN_BYTES = 32

TokenError = Literal["invalid_token", "expired_token", "session_closed"]


@dataclass(frozen=True)
class Access:
    """Wozu ein gültiger Sitzungstoken berechtigt."""

    session: Session
    role: str


@dataclass(frozen=True)
class NewSession:
    session: Session
    # repr=False, damit die Klartext-Token nie über ein geloggtes Objekt austreten.
    reader_token: str = field(repr=False)
    listener_token: str = field(repr=False)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(db: DbSession, owner_id: str, book_id: str) -> NewSession | None:
    """Legt eine Sitzung mit je einem Token für `reader` und `listener` an.

    None, wenn das Buch dem owner nicht gehört.
    """
    session = repo.create_session(db, owner_id, book_id)
    if session is None:
        return None
    expires_at = utcnow() + timedelta(hours=get_settings().invite_ttl_hours)
    tokens: dict[str, str] = {}
    for role in (READER, LISTENER):
        token = secrets.token_urlsafe(TOKEN_BYTES)
        repo.create_invite(db, hash_token(token), session.id, role, expires_at)
        tokens[role] = token
    return NewSession(session, reader_token=tokens[READER], listener_token=tokens[LISTENER])


def check_token(db: DbSession, token: str, session_id: str | None = None) -> Access | TokenError:
    """Die Prüffunktion für jede Stelle, die einen Sitzungstoken annimmt.

    Ein Token ist nicht einmalig: Er gilt bis `expires_at`, solange die Sitzung offen ist.
    Mit `session_id` ist ein Token einer anderen Sitzung `invalid_token`, auch wenn er
    abgelaufen ist oder seine Sitzung geschlossen.
    """
    invite = repo.get_invite(db, hash_token(token))
    if invite is None or (session_id is not None and invite.session_id != session_id):
        return "invalid_token"
    session = repo.get_session(db, invite.session_id)
    if session is None:
        return "invalid_token"
    if invite.expires_at <= utcnow():
        return "expired_token"
    if session.status != "open":
        return "session_closed"
    return Access(session=session, role=invite.role)


def redeem_token(db: DbSession, token: str) -> Access | TokenError:
    """Wie `check_token`, hält aber den ersten erfolgreichen Aufruf in `redeemed_at` fest.

    Nur für GET /invite/{token}.
    """
    access = check_token(db, token)
    if isinstance(access, Access):
        repo.mark_invite_redeemed(db, hash_token(token))
    return access


def close_session(db: DbSession, owner_id: str, session_id: str) -> bool:
    """Schließt eine Sitzung des owners; danach weist `check_token` jeden ihrer Token ab.

    Verbundene Clients erhalten `bye` mit `session_closed` und werden getrennt.
    Sitzung und Einladungen bleiben als Datensätze stehen. Eine bereits geschlossene
    Sitzung behält ihr `closed_at`. False, wenn die Sitzung dem owner nicht gehört.
    """
    session = repo.get_session(db, session_id)
    if session is None or session.owner_id != owner_id:
        return False
    repo.close_session(db, session.id)
    rooms.close_session(session.id)
    return True
