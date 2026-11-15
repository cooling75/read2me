"""Bücher, Seiten und Bildauslieferung für den Owner, dazu das Regal einer Sitzung.

Buch und Bilder liefern auch an einen Sitzungstoken, für jedes Buch des Owners seiner Sitzung.
Dazu die Sicherung der Bücher als ZIP; Format und Prüfung stehen in `app.archive`.
"""

import logging
import os
import re
import subprocess
import threading
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import BinaryIO
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Engine
from sqlmodel import Session as DbSession
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile as StarletteUploadFile
from starlette.types import Receive, Scope, Send

from app import archive, images, invites, ocr
from app import repository as repo
from app.auth import BookOwnerId, Db, OwnerId, SessionAccess, not_found
from app.config import get_settings
from app.models import Book
from app.repository import NewPage

router = APIRouter()
logger = logging.getLogger(__name__)

# Obergrenzen nach docs/SPEC.md
MAX_IMAGE_BYTES = 15 * 1024 * 1024
MAX_PAGES = 60
MAX_BOOK_BYTES = 200 * 1024 * 1024

# Seiten und Dateien eines Buchs ändern sich nur unter dieser Sperre, damit Indizes
# und Dateinamen auch bei gleichzeitigen Anfragen zueinander passen.
_write_lock = threading.Lock()

# Im Dateinamen eines exportierten Buchs werden diese Zeichen zu `_` (docs/SPEC.md).
_UNSAFE_FILENAME = re.compile(r'[\x00-\x1f\x7f-\x9f/\\:*?"<>|]')


class BookCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class PageOrder(BaseModel):
    order: list[str]


class PageTexts(BaseModel):
    text: str | None
    question: str | None


class BookOut(BaseModel):
    id: str
    title: str
    page_count: int
    created_at: datetime


class PageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    book_id: str
    index: int
    width: int
    height: int
    text: str | None
    question: str | None


class BookWithPagesOut(BookOut):
    pages: list[PageOut]


class OcrOut(BaseModel):
    text: str


class ImportOut(BaseModel):
    books: list[BookOut]
    removed: int


class _TemporaryFileResponse(FileResponse):
    """Liefert eine temporäre Datei aus und löscht sie danach, auch bei abgebrochener Verbindung."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            Path(self.path).unlink(missing_ok=True)


def _book_out(book: Book) -> BookOut:
    # Gespeichert wird UTC ohne Zeitzone; ausgeliefert wird sie ausdrücklich.
    return BookOut(
        id=book.id,
        title=book.title,
        page_count=book.page_count,
        created_at=book.created_at.replace(tzinfo=UTC),
    )


def _book_with_pages(db: DbSession, owner_id: str, book: Book) -> BookWithPagesOut:
    pages = repo.list_pages(db, owner_id, book.id)
    return BookWithPagesOut(
        **_book_out(book).model_dump(),
        pages=[PageOut.model_validate(page) for page in pages],
    )


def _validation_error(loc: tuple[str | int, ...], msg: str) -> RequestValidationError:
    return RequestValidationError([{"type": "value_error", "loc": loc, "msg": msg, "input": None}])


def _too_large() -> HTTPException:
    return HTTPException(status_code=413)


def _file_size(upload: StarletteUploadFile) -> int:
    upload.file.seek(0, os.SEEK_END)
    size = upload.file.tell()
    upload.file.seek(0)
    return size


def _delete_book(db: DbSession, owner_id: str, book_id: str) -> bool:
    """Löscht ein Buch samt Dateien und beendet seine Sitzungen. False, wenn es fehlt.

    Der Aufrufer hält `_write_lock`.
    """
    # Vorher schließen: Danach weist die Prüfung jeden Token dieser Sitzungen ab.
    for session in repo.list_open_sessions(db, owner_id, book_id):
        invites.close_session(db, owner_id, session.id)
    if not repo.delete_book(db, owner_id, book_id):
        return False
    images.delete_book_dir(images.book_dir(get_settings().data_dir, book_id))
    return True


def _export(db: DbSession, owner_id: str, books: Sequence[Book], now: datetime) -> Path:
    settings = get_settings()
    return archive.export(db, owner_id, books, settings.data_dir, settings.version, now)


def _archive_response(path: Path, disposition: str) -> FileResponse:
    return _TemporaryFileResponse(
        path, media_type="application/zip", headers={"Content-Disposition": disposition}
    )


def _create_books(db: DbSession, owner_id: str, source: BinaryIO) -> list[Book]:
    """Legt die Bücher eines Archivs an. Schlägt etwas fehl, entfernt es die schon angelegten."""
    data_dir = get_settings().data_dir
    created: list[Book] = []
    try:
        for imported in archive.read(source):
            book = repo.create_book(db, owner_id, imported.title)
            created.append(book)
            directory = images.book_dir(data_dir, book.id)
            for index, page in enumerate(imported.pages):
                images.write_page(directory, index, page.image)
            sizes = [NewPage(page.image.width, page.image.height) for page in imported.pages]
            stored = repo.append_pages(db, owner_id, book.id, sizes) or []
            for row, page in zip(stored, imported.pages, strict=True):
                if page.text is not None or page.question is not None:
                    repo.update_page_texts(db, owner_id, row.id, page.text, page.question)
    except BaseException:
        # Nach einem Datenbankfehler nimmt die Sitzung erst nach dem Zurückrollen wieder an.
        db.rollback()
        for book in created:
            _delete_book(db, owner_id, book.id)
        raise
    return created


@router.get("/api/books")
def list_books(owner_id: OwnerId, db: Db) -> list[BookOut]:
    return [_book_out(book) for book in repo.list_books(db, owner_id)]


@router.post("/api/books", status_code=201)
def create_book(body: BookCreate, owner_id: OwnerId, db: Db) -> BookOut:
    return _book_out(repo.create_book(db, owner_id, body.title))


@router.get("/api/shelf")
def shelf(access: SessionAccess, db: Db) -> list[BookOut]:
    """Nur mit Sitzungstoken: Ein Owner-Token ist keiner und ergibt 404."""
    return [_book_out(book) for book in repo.list_shelf_books(db, access.session.owner_id)]


@router.get("/api/books/{book_id}")
def get_book(book_id: str, owner_id: BookOwnerId, db: Db) -> BookWithPagesOut:
    book = repo.get_book(db, owner_id, book_id)
    if book is None:
        raise not_found()
    return _book_with_pages(db, owner_id, book)


@router.delete("/api/books/{book_id}", status_code=204)
def delete_book(book_id: str, owner_id: OwnerId, db: Db) -> None:
    with _write_lock:
        if not _delete_book(db, owner_id, book_id):
            raise not_found()


@router.get("/api/export")
def export_books(owner_id: OwnerId, db: Db) -> FileResponse:
    now = datetime.now(UTC)
    # Unter der Sperre, damit Texte und Bilder eines Buchs zueinander passen.
    with _write_lock:
        path = _export(db, owner_id, repo.list_books(db, owner_id), now)
    return _archive_response(path, f'attachment; filename="read2me-buecher-{now:%Y-%m-%d}.zip"')


@router.get("/api/books/{book_id}/export")
def export_book(book_id: str, owner_id: OwnerId, db: Db) -> FileResponse:
    now = datetime.now(UTC)
    with _write_lock:
        book = repo.get_book(db, owner_id, book_id)
        if book is None:
            raise not_found()
        path = _export(db, owner_id, [book], now)
    filename = quote(_UNSAFE_FILENAME.sub("_", book.title) + ".zip", safe="")
    return _archive_response(
        path, f"attachment; filename=\"read2me-buch.zip\"; filename*=UTF-8''{filename}"
    )


@router.post("/api/import", status_code=201)
async def import_books(request: Request, owner_id: OwnerId) -> ImportOut:
    # Keine Parameter aus dem Body: Nur so prüft FastAPI die Anmeldung, bevor es den Body
    # liest. Ohne Anmeldung kommt 404, und vom Upload wird nichts angenommen (docs/SPEC.md).
    async with request.form() as form:
        upload = form.get("file")
        if not isinstance(upload, StarletteUploadFile):
            raise _validation_error(("body", "file"), "Field required")
        # Ein leeres Feld gilt wie bei Form() als nicht gesendet.
        replace = form.get("replace") or "false"
        if replace not in ("true", "false"):
            raise _validation_error(("body", "replace"), "Input should be 'true' or 'false'")
        # Die Arbeit selbst blockiert; sie läuft wie jeder synchrone Endpunkt im Threadpool.
        return await run_in_threadpool(
            _import_books, request.app.state.engine, owner_id, upload.file, replace == "true"
        )


def _import_books(engine: Engine, owner_id: str, source: BinaryIO, replace: bool) -> ImportOut:
    # Starlette hat den Upload in eine temporäre Datei gelegt; sie wird nie ausgepackt.
    with DbSession(engine) as db, _write_lock:
        previous = [book.id for book in repo.list_books(db, owner_id)]
        try:
            created = _create_books(db, owner_id, source)
        except archive.InvalidArchive as exc:
            raise _validation_error(("body", "file"), str(exc)) from exc
        except archive.ArchiveTooLarge as exc:
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        # Erst einspielen, dann löschen: Scheitert das Einspielen, ist nichts gelöscht.
        removed = 0
        if replace:
            removed = sum(_delete_book(db, owner_id, book_id) for book_id in previous)
        books = [_book_out(book) for book in created]
    logger.info(
        "import",
        extra={
            "event": "import",
            "books": len(books),
            "pages": sum(book.page_count for book in books),
            "removed": removed,
        },
    )
    return ImportOut(books=books, removed=removed)


@router.post("/api/books/{book_id}/pages", status_code=201)
async def upload_pages(book_id: str, request: Request, owner_id: OwnerId) -> BookWithPagesOut:
    # Keine Parameter aus dem Body, wie bei `import_books`: Nur so prüft FastAPI die Anmeldung,
    # bevor es den Body liest. Ohne Anmeldung kommt 404, und vom Upload wird nichts angenommen
    # (docs/SPEC.md, AP-31). Danach prüfen wir das Formular, dann erst das Buch.
    async with request.form() as form:
        entries = form.getlist("files")
        if not entries:
            raise _validation_error(("body", "files"), "Field required")
        uploads = [entry for entry in entries if isinstance(entry, StarletteUploadFile)]
        if len(uploads) != len(entries):
            raise RequestValidationError(
                [
                    {
                        "type": "value_error",
                        "loc": ("body", "files", position),
                        "msg": f"Expected UploadFile, received: {type(entry)}",
                        "input": None,
                    }
                    for position, entry in enumerate(entries)
                    if not isinstance(entry, StarletteUploadFile)
                ]
            )
        # Die Arbeit selbst blockiert; sie läuft wie jeder synchrone Endpunkt im Threadpool.
        return await run_in_threadpool(
            _upload_pages, request.app.state.engine, owner_id, book_id, uploads
        )


def _upload_pages(
    engine: Engine, owner_id: str, book_id: str, files: list[StarletteUploadFile]
) -> BookWithPagesOut:
    # Die Sperre kommt erst hier, wenn der Body ganz gelesen ist.
    with DbSession(engine) as db, _write_lock:
        book = repo.get_book(db, owner_id, book_id)
        if book is None:
            raise not_found()
        if any(_file_size(upload) > MAX_IMAGE_BYTES for upload in files):
            raise _too_large()
        if book.page_count + len(files) > MAX_PAGES:
            raise _too_large()

        # Erst alles umrechnen und prüfen, dann schreiben: Ein abgewiesener Upload
        # hinterlässt nichts.
        directory = images.book_dir(get_settings().data_dir, book.id)
        budget = MAX_BOOK_BYTES - images.directory_size(directory)
        rendered: list[images.RenderedPage] = []
        for position, upload in enumerate(files):
            try:
                page = images.render_page(upload.file)
            except images.InvalidImage as exc:
                raise _validation_error(("body", "files", position), str(exc)) from exc
            budget -= page.size
            if budget < 0:
                raise _too_large()
            rendered.append(page)

        first_index = book.page_count
        try:
            for offset, page in enumerate(rendered):
                images.write_page(directory, first_index + offset, page)
            repo.append_pages(
                db, owner_id, book.id, [NewPage(page.width, page.height) for page in rendered]
            )
        except BaseException:
            images.remove_pages(directory, range(first_index, first_index + len(rendered)))
            raise
        return _book_with_pages(db, owner_id, book)


@router.patch("/api/books/{book_id}/pages")
def reorder_pages(book_id: str, body: PageOrder, owner_id: OwnerId, db: Db) -> BookWithPagesOut:
    with _write_lock:
        try:
            changes = repo.reorder_pages(db, owner_id, book_id, body.order)
        except ValueError as exc:
            raise _validation_error(("body", "order"), str(exc)) from exc
        book = repo.get_book(db, owner_id, book_id)
        if changes is None or book is None:
            raise not_found()
        images.rename_pages(
            images.book_dir(get_settings().data_dir, book.id),
            [(change.old_index, change.new_index) for change in changes],
        )
        return _book_with_pages(db, owner_id, book)


@router.patch("/api/pages/{page_id}")
def update_page(page_id: str, body: PageTexts, owner_id: OwnerId, db: Db) -> PageOut:
    page = repo.update_page_texts(db, owner_id, page_id, body.text, body.question)
    if page is None:
        raise not_found()
    return PageOut.model_validate(page)


@router.post("/api/pages/{page_id}/ocr")
def recognize_page(page_id: str, owner_id: OwnerId, db: Db) -> OcrOut:
    # Normale `def`-Funktion: läuft im Threadpool, die Sperre sitzt in `ocr`.
    page = repo.get_page(db, owner_id, page_id)
    if page is None:
        raise not_found()
    book_path = images.book_dir(get_settings().data_dir, page.book_id)
    try:
        text = ocr.recognize(images.page_path(book_path, page.index, 1920))
    except (FileNotFoundError, subprocess.TimeoutExpired, subprocess.CalledProcessError):
        # Nur die Art des Fehlers kommt ins Log (siehe logging.JsonFormatter).
        logger.error("ocr_failed", exc_info=True, extra={"event": "ocr_failed"})
        raise HTTPException(status_code=503) from None
    return OcrOut(text=text)


@router.get("/media/books/{book_id}/{index:int}_{width:int}.webp")
def media(book_id: str, index: int, width: int, owner_id: BookOwnerId, db: Db) -> FileResponse:
    book = repo.get_book(db, owner_id, book_id)
    if book is None or width not in images.WIDTHS:
        raise not_found()
    path = images.page_path(images.book_dir(get_settings().data_dir, book.id), index, width)
    if not path.is_file():
        raise not_found()
    return FileResponse(path, media_type="image/webp")
