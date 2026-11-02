"""Strukturierte Logs: eine JSON-Zeile je Ereignis, mit Zeitstempel, Ereignis und Sitzungskennung.

Nie im Log: Token, Dateinamen von Nutzerbildern, Buchtitel, IP-Adressen. Der Formatter gibt
deshalb nur die Felder aus FIELDS aus und nie den Meldungstext. Der kann Argumente aus
fremdem Code enthalten; Uvicorn schreibt zum Beispiel bei jeder WebSocket-Verbindung die
Client-Adresse hinein. Wer etwas protokollieren will, übergibt es über `extra`.
"""

import json
import logging
import sys
import traceback
import uuid
from datetime import UTC, datetime
from typing import Any

from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Die einzigen Felder, die ein Logeintrag über `extra` ausgeben darf.
FIELDS = (
    "session_id",
    "role",
    "method",
    "route",
    "status",
    "limit",
    "version",
    # Der Eintrag `import`: nur Zahlen, nie Titel oder Namen aus dem Archiv.
    "books",
    "pages",
    "removed",
)

KNOWN_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})

logger = logging.getLogger(__name__)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname.lower(),
            "event": getattr(record, "event", record.name),
        }
        for field in FIELDS:
            value = getattr(record, field, None)
            if value is not None:
                entry[field] = value
        error = record.exc_info[1] if record.exc_info else None
        if error is not None:
            # Die Fehlermeldung bleibt draußen: Datenbankfehler zeigen ihre Parameter,
            # darunter Titel. Art und Fundstellen genügen, um den Fehler zu finden.
            entry["exception"] = type(error).__name__
            entry["where"] = [
                f"{frame.filename}:{frame.lineno} {frame.name}"
                for frame in traceback.extract_tb(error.__traceback__)
            ]
        return json.dumps(entry)


class _StderrHandler(logging.Handler):
    """Schreibt nach `sys.stderr`, das erst beim Ausgeben aufgelöst wird (pytest tauscht es)."""

    def emit(self, record: logging.LogRecord) -> None:
        try:
            sys.stderr.write(self.format(record) + "\n")
            sys.stderr.flush()
        except Exception:
            # Verwerfen statt `handleError`: Das gäbe Meldungstext und Argumente aus.
            pass


def configure_logging() -> None:
    """Richtet das Logging beim Start der Anwendung ein; mehrfach aufrufbar."""
    root = logging.getLogger()
    for old in [h for h in root.handlers if isinstance(h, _StderrHandler)]:
        root.removeHandler(old)
    handler = _StderrHandler()
    handler.setFormatter(JsonFormatter())
    root.addHandler(handler)
    logging.getLogger("app").setLevel(logging.INFO)

    # Uvicorn hat eigene Handler und Formate eingerichtet. Alles über unseren Handler
    # leiten und die INFO-Zeilen zu WebSocket-Verbindungen unterdrücken (Client-Adresse).
    # Das Access-Log schreibt Pfade mit Token; es bleibt aus, auch ohne --no-access-log.
    for name in ("uvicorn", "uvicorn.error"):
        uvicorn = logging.getLogger(name)
        uvicorn.handlers.clear()
        uvicorn.propagate = True
    logging.getLogger("uvicorn.error").setLevel(logging.WARNING)
    logging.getLogger("uvicorn.access").disabled = True


def _session_id(scope: Scope) -> str | None:
    """Die Sitzungskennung aus dem Pfad, aber nur als UUID: Der Pfad stammt vom Client."""
    value = scope.get("path_params", {}).get("session_id")
    try:
        return value if str(uuid.UUID(value)) == value else None
    except (ValueError, AttributeError, TypeError):
        return None


class RequestLog:
    """Eine Zeile je HTTP-Anfrage: Methode, Routenmuster, Status, Sitzungskennung.

    Das Routenmuster (`/invite/{token}`), nie der Pfad: Der trägt Token, Query und Dateinamen.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        status = 500

        async def logging_send(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, logging_send)
        finally:
            # Erst nach dem Routing bekannt: scope["route"] und die Pfadparameter.
            method = scope["method"] if scope["method"] in KNOWN_METHODS else "OTHER"
            route = getattr(scope.get("route"), "path", None) or None
            logger.info(
                "request method=%s route=%s status=%s",
                method,
                route,
                status,
                extra={
                    "event": "request",
                    "method": method,
                    "route": route,
                    "status": status,
                    "session_id": _session_id(scope),
                },
            )
