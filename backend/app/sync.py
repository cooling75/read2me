"""Synchronisation über WS /ws/{session_id}, nach docs/SPEC.md, Abschnitt Sync-Protokoll.

Der Sitzungstoken kommt nur in der `join`-Nachricht und wird nie geloggt.
"""

import asyncio
import logging
from dataclasses import dataclass
from typing import Annotated, Literal

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from sqlalchemy import Engine
from sqlmodel import Session as DbSession

from app import invites, rooms
from app import repository as repo

router = APIRouter()
logger = logging.getLogger(__name__)

JOIN_TIMEOUT_SECONDS = 10

MALFORMED = {"type": "error", "code": "malformed"}


class _Message(BaseModel):
    # Genau die Felder aus der SPEC, ohne Umwandlung: "4" oder 4.0 ist keine Seite.
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Join(_Message):
    type: Literal["join"]
    token: str = Field(repr=False)


class Turn(_Message):
    type: Literal["turn"]
    page: int


class Point(_Message):
    type: Literal["point"]
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class Wave(_Message):
    type: Literal["wave"]


class Shelf(_Message):
    type: Literal["shelf"]


class Open(_Message):
    type: Literal["open"]
    book_id: str


class Wish(_Message):
    type: Literal["wish"]
    book_id: str


class Bye(_Message):
    type: Literal["bye"]
    reason: Literal["closed"]


Incoming = Join | Turn | Point | Wave | Shelf | Open | Wish | Bye
_incoming: TypeAdapter[Incoming] = TypeAdapter(Annotated[Incoming, Field(discriminator="type")])


@dataclass(frozen=True)
class _Admission:
    access: invites.Access
    page_count: int


@router.websocket("/ws/{session_id}")
async def sync(websocket: WebSocket, session_id: str) -> None:
    await websocket.accept()
    registry = rooms.current()
    client: rooms.Client | None = None
    try:
        client = await _join(websocket, session_id, registry)
        if client is not None:
            await _serve(client, registry)
    except WebSocketDisconnect:
        pass
    finally:
        if client is not None:
            await registry.leave(client)


async def _receive(websocket: WebSocket) -> Incoming | None:
    """Die nächste Nachricht; None, wenn sie nicht dem Protokoll entspricht."""
    message = await websocket.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message.get("code", 1000))
    text = message.get("text")
    if text is None:
        return None
    try:
        return _incoming.validate_json(text)
    except ValidationError:
        return None


async def _join(
    websocket: WebSocket, session_id: str, registry: rooms.Rooms
) -> rooms.Client | None:
    """Wartet auf `join` und nimmt den Client auf. None: Die Verbindung ist geschlossen."""
    try:
        async with asyncio.timeout(JOIN_TIMEOUT_SECONDS):
            message = await _receive(websocket)
            while not isinstance(message, Join):
                if isinstance(message, Bye):
                    await rooms.close(websocket)
                    return None
                await rooms.send(websocket, MALFORMED)
                message = await _receive(websocket)
    except TimeoutError:
        await rooms.close(websocket)
        return None

    engine: Engine = websocket.app.state.engine
    admission = await run_in_threadpool(_admit, engine, message.token, session_id)
    client = None
    if isinstance(admission, _Admission):
        access = admission.access
        client = await registry.join(websocket, access.role, access.session, admission.page_count)
    if client is None:
        code = admission if isinstance(admission, str) else "session_closed"
        await rooms.send(websocket, {"type": "error", "code": code})
        await rooms.close(websocket)
    return client


def _admit(engine: Engine, token: str, session_id: str) -> _Admission | invites.TokenError:
    with DbSession(engine) as db:
        access = invites.check_token(db, token, session_id)
        if not isinstance(access, invites.Access):
            return access
        book = repo.get_book(db, access.session.owner_id, access.session.book_id)
        if book is None:
            # Das Buch wird gerade gelöscht; das schließt seine Sitzungen.
            return "session_closed"
        return _Admission(access, book.page_count)


async def _serve(client: rooms.Client, registry: rooms.Rooms) -> None:
    websocket = client.websocket
    while True:
        message = await _receive(websocket)
        if isinstance(message, Turn | Point | Shelf | Open) and client.role != invites.READER:
            # Verworfen, ohne Antwort; die Verbindung bleibt. Kein Inhalt, kein Token, kein Buch.
            session_id = client.room.session_id
            logger.warning(
                "message_rejected session_id=%s role=%s",
                session_id,
                client.role,
                extra={"event": "message_rejected", "session_id": session_id, "role": client.role},
            )
            continue
        match message:
            case Turn(page=page):
                if not await registry.turn(client, page):
                    await rooms.send(websocket, MALFORMED)
            case Point(x=x, y=y):
                if not await registry.relay(client, {"type": "point", "x": x, "y": y}, shelf=False):
                    await rooms.send(websocket, MALFORMED)
            case Wave():
                await registry.relay(client, {"type": "wave"})
            case Shelf():
                await registry.open_shelf(client)
            case Open(book_id=book_id):
                if not await registry.open(client, book_id):
                    await rooms.send(websocket, MALFORMED)
            case Wish(book_id=book_id):
                if not await registry.wish(client, book_id):
                    await rooms.send(websocket, MALFORMED)
            case Bye():
                await registry.leave(client, orderly=True)
                await rooms.close(websocket)
                return
            case _:
                # Ungültig oder ein zweites join.
                await rooms.send(websocket, MALFORMED)
