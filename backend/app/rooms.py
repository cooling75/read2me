"""Räume der Sitzungen im Speicher: Buch, aktuelle Seite, Regal und verbundene Clients.

Ein Raum entsteht beim ersten `join` und verfällt 60 Sekunden nach dem letzten
Verlassen. Die aktuelle Seite geht höchstens alle 5 Sekunden in die Datenbank und
einmal beim Schließen des Raums. Ein Buchwechsel über das Regal geht sofort hinein,
samt Seite 0. Ob das Regal offen ist, steht nur hier; nach einem Neustart ist es zu.

Hier entstehen auch die Ereignisse für `events.py`: `session_start` mit dem Raum,
`session_end`, wenn er verfällt oder die Sitzung geschlossen wird, außerdem `page_turn`,
`book_change` und `disconnect`. Beim Herunterfahren entsteht kein `session_end`: Die
Sitzung läuft weiter, die Clients verbinden sich neu.

Alles hier läuft in der Ereignisschleife der Anwendung. Nur `close_session` darf aus
einem anderen Thread kommen, etwa aus einem HTTP-Endpunkt.
"""

import asyncio
import math
from collections.abc import Coroutine
from dataclasses import dataclass, field
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import Engine
from sqlmodel import Session as DbSession
from starlette.websockets import WebSocket, WebSocketDisconnect, WebSocketState

from app import events
from app import repository as repo
from app.models import Session

ROOM_TTL_SECONDS = 60
SAVE_INTERVAL_SECONDS = 5

BYE_SESSION_CLOSED = {"type": "bye", "reason": "session_closed"}


@dataclass(eq=False)
class Client:
    websocket: WebSocket
    role: str
    room: "Room"


@dataclass(eq=False)
class Room:
    session_id: str
    owner_id: str
    book_id: str
    page_count: int
    page: int
    saved_page: int
    clients: list[Client] = field(default_factory=list)
    shelf: bool = False
    closed: bool = False
    last_save: float = -math.inf
    save_task: asyncio.Task[None] | None = None
    expiry_task: asyncio.Task[None] | None = None
    # Nachrichten an den Raum gehen nacheinander hinaus, damit kein Client einen
    # älteren Zustand nach einem neueren erhält.
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    write_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def state(self) -> dict[str, Any]:
        return {
            "type": "state",
            "book_id": self.book_id,
            "page": self.page,
            "peers": len(self.clients),
            "shelf": self.shelf,
        }


async def send(websocket: WebSocket, message: dict[str, Any]) -> None:
    """Sendet, solange die Verbindung offen ist; eine abgebrochene räumt ihr Handler auf."""
    if websocket.application_state is not WebSocketState.CONNECTED:
        return
    try:
        await websocket.send_json(message)
    except WebSocketDisconnect:
        pass


async def close(websocket: WebSocket) -> None:
    if websocket.application_state is not WebSocketState.CONNECTED:
        return
    try:
        await websocket.close()
    except WebSocketDisconnect:
        pass


class Rooms:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._loop = asyncio.get_running_loop()
        self._events = events.EventLog(engine)
        self._rooms: dict[str, Room] = {}
        # Sitzungen, die seit dem Start geschlossen wurden. Ein join, dessen Prüfung die
        # Sitzung noch offen sah, darf danach keinen neuen Raum mehr anlegen.
        self._closed: set[str] = set()
        self._tasks: set[asyncio.Task[None]] = set()

    def room(self, session_id: str) -> Room | None:
        return self._rooms.get(session_id)

    async def join(
        self, websocket: WebSocket, role: str, session: Session, page_count: int
    ) -> Client | None:
        """Nimmt einen geprüften Client auf; alle im Raum erhalten den neuen Zustand.

        None, wenn die Sitzung inzwischen geschlossen ist.
        """
        if session.id in self._closed:
            return None
        room = self._rooms.get(session.id)
        if room is None:
            room = Room(
                session_id=session.id,
                owner_id=session.owner_id,
                book_id=session.book_id,
                page_count=page_count,
                page=session.current_page,
                saved_page=session.current_page,
            )
            self._rooms[session.id] = room
            self._events.record(session.id, events.SESSION_START)
        # Seiten können hinzukommen, solange die Sitzung läuft. `page_count` gehört zum Buch,
        # das die Prüfung in der Datenbank sah; nach einem Buchwechsel kann das ein anderes sein.
        if session.book_id == room.book_id:
            room.page_count = page_count
        if room.expiry_task is not None:
            room.expiry_task.cancel()
            room.expiry_task = None
        client = Client(websocket, role, room)
        room.clients.append(client)
        await self._send_state(room)
        return client

    async def leave(self, client: Client, *, orderly: bool = False) -> None:
        """Ein Client verlässt den Raum. Mehrfach ohne Wirkung.

        `orderly` heißt: Er hat `bye` geschickt. Sonst ist es ein Abbruch (`disconnect`).
        """
        room = client.room
        if client not in room.clients:
            return
        room.clients.remove(client)
        if room.closed:
            return
        if not orderly:
            self._events.record(room.session_id, events.DISCONNECT)
        if not room.clients:
            room.expiry_task = self._spawn(self._expire(room))
            return
        await self._send_state(room)

    async def turn(self, client: Client, page: int) -> bool:
        """Blättert auf `page`. False bei offenem Regal oder einer Seite außerhalb des Buchs."""
        room = client.room
        if room.closed:
            return True
        if room.shelf or not 0 <= page < room.page_count:
            return False
        room.page = page
        self._events.record(room.session_id, events.PAGE_TURN)
        self._schedule_save(room)
        await self._send_state(room)
        return True

    async def relay(
        self, client: Client, message: dict[str, Any], *, shelf: bool | None = None
    ) -> bool:
        """Gibt `point`, `wave` oder `wish` an alle im Raum weiter, den Absender eingeschlossen.

        Mit `shelf` nur, wenn das Regal offen (True) oder zu (False) ist; sonst False.
        """
        room = client.room
        async with room.send_lock:
            if room.closed:
                return True
            # Unter der Sperre geprüft: Nach dem `state`, der das Regal schließt, geht kein
            # Wunsch mehr hinaus.
            if shelf is not None and room.shelf is not shelf:
                return False
            for other in list(room.clients):
                await send(other.websocket, message)
        return True

    async def open_shelf(self, client: Client) -> None:
        """Öffnet das Regal für alle; Buch und Seite bleiben. Ist es offen, ändert sich nichts."""
        room = client.room
        if room.closed or room.shelf:
            return
        room.shelf = True
        await self._send_state(room)

    async def open(self, client: Client, book_id: str) -> bool:
        """Öffnet ein Buch aus dem Regal und schließt das Regal.

        Ein anderes Buch wird das Buch der Sitzung, auf Seite 0. Beim aktuellen Buch bleibt
        die Seite. False, wenn das Buch nicht im Regal steht.
        """
        room = client.room
        if room.closed:
            return True
        changed = book_id != room.book_id
        if changed:
            accepted = await self._change_book(room, book_id)
        else:
            accepted = await run_in_threadpool(self._in_shelf, room.owner_id, book_id)
        if not accepted:
            return False
        if room.closed or not (changed or room.shelf):
            return True
        room.shelf = False
        await self._send_state(room)
        return True

    async def wish(self, client: Client, book_id: str) -> bool:
        """Gibt einen Wunsch an alle weiter. False bei geschlossenem Regal oder fremdem Buch."""
        room = client.room
        if room.closed:
            return True
        if not room.shelf or not await run_in_threadpool(self._in_shelf, room.owner_id, book_id):
            return False
        return await self.relay(client, {"type": "wish", "book_id": book_id}, shelf=True)

    async def close(self, session_id: str) -> None:
        """Die Sitzung ist geschlossen: `bye` an alle, Verbindungen und Raum schließen."""
        self._closed.add(session_id)
        room = self._rooms.pop(session_id, None)
        if room is None:
            return
        self._events.record(room.session_id, events.SESSION_END)
        self._discard(room)
        async with room.send_lock:
            clients, room.clients = room.clients, []
            for client in clients:
                await send(client.websocket, BYE_SESSION_CLOSED)
                await close(client.websocket)
        await self._save(room)

    def close_soon(self, session_id: str) -> None:
        """Wie `close`, aber aus jedem Thread aufrufbar; wartet nicht auf das Ergebnis."""
        self._loop.call_soon_threadsafe(lambda: self._spawn(self.close(session_id)))

    async def shutdown(self) -> None:
        """Beim Beenden der Anwendung: Räume ohne `bye` schließen und ihre Seite sichern.

        Ohne `bye`, damit sich die Clients nach dem Neustart wieder verbinden.
        """
        for room in list(self._rooms.values()):
            del self._rooms[room.session_id]
            self._discard(room)
            await self._save(room)
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self._events.stop()

    async def _send_state(self, room: Room) -> None:
        async with room.send_lock:
            # Erst hier zusammenstellen, damit immer der neueste Zustand hinausgeht.
            message = room.state()
            for client in list(room.clients):
                await send(client.websocket, message)

    async def _expire(self, room: Room) -> None:
        await asyncio.sleep(ROOM_TTL_SECONDS)
        room.expiry_task = None
        if self._rooms.get(room.session_id) is room:
            del self._rooms[room.session_id]
            self._events.record(room.session_id, events.SESSION_END)
        self._discard(room)
        await self._save(room)

    def _schedule_save(self, room: Room) -> None:
        if room.save_task is not None:
            return
        delay = max(0.0, room.last_save + SAVE_INTERVAL_SECONDS - self._loop.time())
        room.save_task = self._spawn(self._save_later(room, delay))

    async def _save_later(self, room: Room, delay: float) -> None:
        await asyncio.sleep(delay)
        # Ab hier bricht `_discard` nicht mehr ab; ein laufender Schreibvorgang endet.
        room.save_task = None
        await self._save(room)

    async def _save(self, room: Room) -> None:
        """Schreibt die aktuelle Seite, falls sie sich seit dem letzten Schreiben geändert hat."""
        async with room.write_lock:
            page = room.page
            if page == room.saved_page:
                return
            room.last_save = self._loop.time()
            await run_in_threadpool(self._write_page, room.session_id, page)
            room.saved_page = page

    def _write_page(self, session_id: str, page: int) -> None:
        with DbSession(self._engine) as db:
            repo.set_current_page(db, session_id, page)

    async def _change_book(self, room: Room, book_id: str) -> bool:
        """Macht `book_id` zum Buch des Raums, auf Seite 0, und speichert beides sofort.

        Die Datenbank zuerst: Wer den neuen Zustand erhält, findet das Buch auch über
        GET /api/invite. False, wenn das Buch nicht im Regal steht.
        """
        async with room.write_lock:
            if room.book_id == book_id:
                # Ein anderes `open` desselben Buchs war schneller.
                return True
            # Unter der Sperre ist ein laufendes Speichern der alten Seite schon fertig; ein
            # ausstehendes entfällt, damit es die neue Seite nicht überschreibt.
            if room.save_task is not None:
                room.save_task.cancel()
                room.save_task = None
            page_count = await run_in_threadpool(
                self._write_book, room.session_id, room.owner_id, book_id
            )
            if page_count is None:
                return False
            room.book_id, room.page, room.page_count = book_id, 0, page_count
            room.saved_page = 0
            room.last_save = self._loop.time()
        if not room.closed:
            self._events.record(room.session_id, events.BOOK_CHANGE)
        return True

    def _write_book(self, session_id: str, owner_id: str, book_id: str) -> int | None:
        with DbSession(self._engine) as db:
            book = repo.change_session_book(db, owner_id, session_id, book_id)
            return None if book is None else book.page_count

    def _in_shelf(self, owner_id: str, book_id: str) -> bool:
        with DbSession(self._engine) as db:
            return repo.get_shelf_book(db, owner_id, book_id) is not None

    def _discard(self, room: Room) -> None:
        """Der Raum ist aus `_rooms` entfernt: ausstehende Zeitgeber abbrechen."""
        room.closed = True
        for task in (room.save_task, room.expiry_task):
            if task is not None:
                task.cancel()
        room.save_task = room.expiry_task = None

    def _spawn(self, coroutine: Coroutine[Any, Any, None]) -> asyncio.Task[None]:
        # Eine Referenz halten, sonst kann der Garbage Collector die Aufgabe mittendrin entsorgen.
        task = self._loop.create_task(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task


_current: Rooms | None = None


def start(engine: Engine) -> None:
    """Beim Start der Anwendung, in ihrer Ereignisschleife."""
    global _current
    _current = Rooms(engine)


async def stop() -> None:
    global _current
    rooms, _current = _current, None
    if rooms is not None:
        await rooms.shutdown()


def current() -> Rooms:
    if _current is None:
        raise RuntimeError("Die Räume sind nicht gestartet")
    return _current


def close_session(session_id: str) -> None:
    """Trennt die Clients einer geschlossenen Sitzung. Aus jedem Thread aufrufbar.

    Ohne laufende Anwendung gibt es keine Räume und damit nichts zu tun.
    """
    rooms = _current
    if rooms is not None:
        rooms.close_soon(session_id)
