"""Grenzen für Anfragen: Rate Limits je Client-IP und die Obergrenze für den Body.

Beides sind ASGI-Middlewares, die vor dem Routing und damit vor der Anmeldeprüfung greifen.

Die Client-IP ist `scope["client"]`, also `request.client.host`. Hinter dem Proxy setzt
Uvicorn sie schon aus der Angabe des Proxys zur ursprünglichen Adresse (AP-7). Dieses Modul
liest keinen Header dazu selbst; sonst könnte sich jeder Client eine beliebige Adresse geben.
"""

import logging
import re
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from http import HTTPStatus

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger(__name__)

WINDOW_SECONDS = 60

# Obergrenzen für den Body nach docs/SPEC.md
MAX_UPLOAD_BODY_BYTES = 50 * 1024 * 1024
MAX_IMPORT_BODY_BYTES = 2 * 1024 * 1024 * 1024
MAX_BODY_BYTES = 1024 * 1024

UPLOAD_PATH = re.compile(r"/api/books/[^/]+/pages")
IMPORT_PATH = re.compile(r"/api/import")

WEBSOCKET = "WEBSOCKET"


@dataclass(frozen=True)
class Rule:
    name: str
    per_minute: int
    method: str
    path: re.Pattern[str]


# Je Client-IP; jede Anfrage zählt, ob sie gelingt oder nicht. Ein Bildupload ist eine
# Anfrage an den Upload-Endpunkt, sie trägt höchstens drei Bilder (siehe docs/SPEC.md).
RULES = (
    Rule("sessions", 10, "POST", re.compile(r"/api/sessions")),
    Rule("uploads", 60, "POST", UPLOAD_PATH),
    Rule("websockets", 20, WEBSOCKET, re.compile(r"/ws/[^/]+")),
    Rule("logins", 10, "POST", re.compile(r"/api/login")),
)


def _rule_for(scope: Scope) -> Rule | None:
    if scope["type"] == "websocket":
        method = WEBSOCKET
    elif scope["type"] == "http":
        method = scope["method"]
    else:
        return None
    for rule in RULES:
        if rule.method == method and rule.path.fullmatch(scope["path"]):
            return rule
    return None


def _client_ip(scope: Scope) -> str:
    client = scope.get("client")
    return client[0] if client else ""


def _reject(status: HTTPStatus) -> JSONResponse:
    # Connection: close, damit der Server den ungelesenen Rest der Anfrage nicht abnimmt.
    return JSONResponse(
        {"detail": status.phrase}, status_code=status.value, headers={"Connection": "close"}
    )


class RateLimiter:
    """Gleitendes Fenster im Speicher: höchstens `limit` Treffer je Name und Client in 60 s."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._hits: dict[tuple[str, str], deque[float]] = {}
        self._last_purge = clock()

    def allow(self, name: str, client: str, limit: int) -> bool:
        now = self._clock()
        self._purge(now)
        hits = self._hits.setdefault((name, client), deque())
        while hits and now - hits[0] >= WINDOW_SECONDS:
            hits.popleft()
        if len(hits) >= limit:
            return False
        hits.append(now)
        return True

    def _purge(self, now: float) -> None:
        """Wirft Clients ohne Treffer im Fenster weg, damit der Speicher nicht wächst."""
        if now - self._last_purge < WINDOW_SECONDS:
            return
        self._last_purge = now
        for key in [k for k, hits in self._hits.items() if now - hits[-1] >= WINDOW_SECONDS]:
            del self._hits[key]


class RateLimit:
    """Weist Anfragen über der Grenze ab: 429, beim WebSocket der Verbindungsaufbau.

    Der Zähler liegt in `app.state.rate_limiter`, den die Anwendung beim Start anlegt.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        rule = _rule_for(scope)
        if rule is None:
            await self.app(scope, receive, send)
            return
        limiter: RateLimiter = scope["app"].state.rate_limiter
        if limiter.allow(rule.name, _client_ip(scope), rule.per_minute):
            await self.app(scope, receive, send)
            return

        logger.warning(
            "rate_limited limit=%s", rule.name, extra={"event": "rate_limited", "limit": rule.name}
        )
        if scope["type"] == "websocket":
            await _deny_websocket(scope, receive, send)
        else:
            await _reject(HTTPStatus.TOO_MANY_REQUESTS)(scope, receive, send)


async def _deny_websocket(scope: Scope, receive: Receive, send: Send) -> None:
    await receive()  # websocket.connect
    if "websocket.http.response" in scope.get("extensions", {}):
        # Die Antwort auf den Verbindungsaufbau selbst: 429, wie bei jeder anderen Anfrage.
        body = b'{"detail":"Too Many Requests"}'
        headers = [(b"content-type", b"application/json"), (b"content-length", b"%d" % len(body))]
        await send({"type": "websocket.http.response.start", "status": 429, "headers": headers})
        await send({"type": "websocket.http.response.body", "body": body})
    else:
        await send({"type": "websocket.close"})


def _body_limit(scope: Scope) -> tuple[str, int]:
    """Name und Obergrenze für den Body dieser Anfrage."""
    if scope["method"] == "POST":
        if UPLOAD_PATH.fullmatch(scope["path"]):
            return "upload", MAX_UPLOAD_BODY_BYTES
        if IMPORT_PATH.fullmatch(scope["path"]):
            return "import", MAX_IMPORT_BODY_BYTES
    return "body", MAX_BODY_BYTES


class BodyLimit:
    """Bricht eine Anfrage mit 413 ab, sobald ihr Body die Obergrenze überschreitet.

    Gezählt werden die tatsächlich gelesenen Bytes, nicht `Content-Length`. Die Antwort geht
    in dem Moment hinaus, in dem die Grenze fällt; danach sieht die Anwendung nur noch eine
    abgebrochene Verbindung und liest nichts mehr. Der Rest des Bodys wird nicht abgenommen.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        name, limit = _body_limit(scope)
        received = 0
        started = False
        rejected = False

        async def limited_receive() -> Message:
            nonlocal received, started, rejected
            if rejected:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] != "http.request":
                return message
            received += len(message.get("body", b""))
            if received <= limit:
                return message
            rejected = True
            logger.warning(
                "body_too_large limit=%s", name, extra={"event": "body_too_large", "limit": name}
            )
            if not started:
                started = True
                await _reject(HTTPStatus.REQUEST_ENTITY_TOO_LARGE)(scope, receive, send)
            return {"type": "http.disconnect"}

        async def guarded_send(message: Message) -> None:
            nonlocal started
            if rejected:
                return
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except Exception:
            # Die Anwendung stolpert über die abgebrochene Verbindung; geantwortet ist schon.
            if not rejected:
                raise
