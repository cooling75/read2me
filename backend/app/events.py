"""Ereignisprotokoll nach docs/SPEC.md, Abschnitt Datenmodell (event).

Gespeichert werden nur Sitzungskennung, Art und Zeitpunkt: keine Inhalte, keine Namen,
keine IP-Adressen. Die Ereignisse sammeln sich im Speicher und gehen in Stapeln in die
Datenbank, damit der Sync nie auf sie wartet.

Alles hier läuft in der Ereignisschleife der Anwendung.
"""

import asyncio
import logging
from collections.abc import Coroutine
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import Engine
from sqlmodel import Session as DbSession

from app import repository as repo
from app.models import Event, utcnow

logger = logging.getLogger(__name__)

SESSION_START = "session_start"
PAGE_TURN = "page_turn"
SESSION_END = "session_end"
DISCONNECT = "disconnect"
BOOK_CHANGE = "book_change"

# Spätestens nach dieser Frist geht ein gesammeltes Ereignis in die Datenbank ...
FLUSH_INTERVAL_SECONDS = 2
# ... und sofort, sobald so viele beisammen sind.
BATCH_SIZE = 100


class EventLog:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._loop = asyncio.get_running_loop()
        self._buffer: list[Event] = []
        self._timer: asyncio.Task[None] | None = None
        self._batch_queued = False
        self._stopped = False
        # Stapel gehen nacheinander hinaus, damit ihre Reihenfolge in der Tabelle stimmt.
        self._write_lock = asyncio.Lock()
        self._tasks: set[asyncio.Task[None]] = set()

    def record(self, session_id: str, kind: str) -> None:
        """Hält ein Ereignis fest, ohne zu warten. Der Zeitpunkt ist der von jetzt."""
        if self._stopped:
            return
        self._buffer.append(Event(session_id=session_id, kind=kind, at=utcnow()))
        if len(self._buffer) >= BATCH_SIZE and not self._batch_queued:
            self._batch_queued = True
            self._spawn(self._flush_full())
        elif self._timer is None:
            self._timer = self._spawn(self._flush_later())

    async def flush(self) -> None:
        """Schreibt alles Gesammelte als einen Stapel."""
        async with self._write_lock:
            batch, self._buffer = self._buffer, []
            if not batch:
                return
            try:
                await run_in_threadpool(self._write, batch)
            except Exception:
                # Das Protokoll darf den Sync nicht stören; dieser Stapel geht verloren.
                logger.error(
                    "event_write_failed count=%d",
                    len(batch),
                    exc_info=True,
                    extra={"event": "event_write_failed"},
                )

    async def stop(self) -> None:
        """Beim Beenden der Anwendung: den Rest schreiben. Danach nimmt das Protokoll nichts an."""
        self._stopped = True
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        await self.flush()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    def _write(self, batch: list[Event]) -> None:
        with DbSession(self._engine) as db:
            repo.add_events(db, batch)

    async def _flush_full(self) -> None:
        self._batch_queued = False
        await self.flush()

    async def _flush_later(self) -> None:
        await asyncio.sleep(FLUSH_INTERVAL_SECONDS)
        self._timer = None
        await self.flush()

    def _spawn(self, coroutine: Coroutine[Any, Any, None]) -> asyncio.Task[None]:
        # Eine Referenz halten, sonst kann der Garbage Collector die Aufgabe mittendrin entsorgen.
        task = self._loop.create_task(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task
