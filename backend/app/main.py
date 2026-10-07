"""FastAPI-Anwendung."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.config import get_settings

# Im Docker-Image liegt hier das gebaute Frontend; lokal fehlt das Verzeichnis.
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # Fehlt eine Pflichtvariable, bricht der Start hier ab.
    get_settings()
    yield


app = FastAPI(title="read2me", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


# Muss als Letztes stehen: der Mount auf "/" verdeckt alle danach
# registrierten Routen.
if STATIC_DIR.is_dir():
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
