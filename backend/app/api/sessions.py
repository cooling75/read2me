"""Sitzungen und Einladungslinks."""

from fastapi import APIRouter
from pydantic import BaseModel

from app import invites
from app.auth import Db, OwnerId, SessionAccess, not_found
from app.config import get_settings

router = APIRouter()


class SessionCreate(BaseModel):
    book_id: str


class SessionCreated(BaseModel):
    session_id: str
    reader_url: str
    invite_url: str


class InviteOut(BaseModel):
    session_id: str
    book_id: str
    role: str


def _invite_url(token: str) -> str:
    return f"{get_settings().base_url.rstrip('/')}/invite/{token}"


@router.post("/api/sessions", status_code=201)
def create_session(body: SessionCreate, owner_id: OwnerId, db: Db) -> SessionCreated:
    created = invites.create_session(db, owner_id, body.book_id)
    if created is None:
        raise not_found()
    # Die einzige Stelle, an der die Klartext-Token das System verlassen.
    return SessionCreated(
        session_id=created.session.id,
        reader_url=_invite_url(created.reader_token),
        invite_url=_invite_url(created.listener_token),
    )


@router.post("/api/sessions/{session_id}/close", status_code=204)
def close_session(session_id: str, owner_id: OwnerId, db: Db) -> None:
    if not invites.close_session(db, owner_id, session_id):
        raise not_found()


@router.get("/api/invite")
def get_invite(access: SessionAccess) -> InviteOut:
    return InviteOut(session_id=access.session.id, book_id=access.session.book_id, role=access.role)
