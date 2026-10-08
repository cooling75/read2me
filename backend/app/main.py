"""FastAPI-Anwendung."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlmodel import Session as DbSession

from app import invites, repository, rooms, sync
from app.api import books, login, sessions
from app.auth import Db, not_found
from app.config import get_settings
from app.db import make_engine, run_migrations

# Im Docker-Image liegt hier das gebaute Frontend; lokal fehlt das Verzeichnis.
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    # Fehlt eine Pflichtvariable, bricht der Start hier ab.
    settings = get_settings()
    run_migrations(settings.data_dir)
    engine = make_engine(settings.data_dir)
    with DbSession(engine) as db:
        # Der eine owner; jede Anfrage mit gültigem OWNER_TOKEN gehört zu ihm (auth.py).
        app.state.owner_id = repository.get_or_create_owner(db).id
    app.state.engine = engine
    rooms.start(engine)
    yield
    await rooms.stop()
    engine.dispose()


app = FastAPI(title="read2me", lifespan=lifespan)

app.include_router(login.router)
app.include_router(books.router)
app.include_router(sessions.router)
app.include_router(sync.router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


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
