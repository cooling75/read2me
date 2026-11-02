"""FastAPI-Anwendung."""

import logging
import tempfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlmodel import Session as DbSession

from app import invites, repository, rooms, sync
from app.api import books, login, sessions
from app.auth import Db, not_found
from app.config import get_settings
from app.db import make_engine, run_migrations
from app.limits import BodyLimit, RateLimit, RateLimiter
from app.logging import RequestLog, configure_logging

logger = logging.getLogger(__name__)

# Im Docker-Image liegt hier das gebaute Frontend; lokal fehlt das Verzeichnis.
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    configure_logging()
    # Fehlt eine Pflichtvariable, bricht der Start hier ab.
    settings = get_settings()
    # Die einzige Stelle, die die Version nennt: kein Endpunkt, kein anderer Logeintrag.
    logger.info("startup", extra={"event": "startup", "version": settings.version})
    run_migrations(settings.data_dir)
    engine = make_engine(settings.data_dir)
    with DbSession(engine) as db:
        # Der eine owner; jede Anfrage mit gültigem OWNER_TOKEN gehört zu ihm (auth.py).
        app.state.owner_id = repository.get_or_create_owner(db).id
    app.state.engine = engine
    # Je Start ein leerer Zähler; die Rate Limits leben nur im Speicher.
    app.state.rate_limiter = RateLimiter()
    rooms.start(engine)
    yield
    await rooms.stop()
    engine.dispose()


app = FastAPI(title="read2me", lifespan=lifespan)

# Die zuletzt hinzugefügte Middleware läuft zuerst: Das Protokoll sieht jede Antwort, auch die
# abgewiesenen, und die Rate Limits weisen ab, bevor der Body gelesen wird.
app.add_middleware(BodyLimit)
app.add_middleware(RateLimit)
app.add_middleware(RequestLog)

app.include_router(login.router)
app.include_router(books.router)
app.include_router(sessions.router)
app.include_router(sync.router)


@app.get("/health")
def health(request: Request) -> JSONResponse:
    try:
        with request.app.state.engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        # Wirklich schreiben: os.access() kennt weder einen schreibgeschützten Mount noch
        # die Sonderrechte von root.
        with tempfile.TemporaryFile(dir=get_settings().data_dir):
            pass
    except Exception:
        # Ohne Details in der Antwort: keine Pfade, keine Fehlermeldungen.
        logger.error("health_failed", exc_info=True, extra={"event": "health_failed"})
        return JSONResponse({"status": "error"}, status_code=503)
    return JSONResponse({"status": "ok"})


@app.get("/invite/{token}", include_in_schema=False)
def invite_page(token: str, db: Db) -> FileResponse:
    """Die Leseansicht; Sitzung, Buch und Rolle holt sie sich über GET /api/invite."""
    index = STATIC_DIR / "index.html"
    # Erst nach dem Frontend sehen, damit `redeemed_at` nur einen erfolgreichen Aufruf zählt.
    if not index.is_file() or not isinstance(invites.redeem_token(db, token), invites.Access):
        raise not_found()
    return FileResponse(index, media_type="text/html")


# Muss als Letztes stehen: der Mount auf "/" verdeckt alle danach
# registrierten Routen.
if STATIC_DIR.is_dir():
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
