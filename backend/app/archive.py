"""Sicherung der Bücher als ZIP im Format 1 nach docs/SPEC.md: schreiben, lesen und prüfen.

Ein Archiv zum Einspielen ist eine fremde Datei. Gelesen werden nur die Einträge, die das
Format nennt, jeder höchstens bis zu seiner Grenze; kein Eintrag wird unter seinem Namen
ausgepackt. Meldungen nennen die Nummer des Buchs und die Seite, nie einen Titel oder einen
Namen aus dem Archiv.
"""

import copy
import io
import json
import re
import sys
import tempfile
import zipfile
import zlib
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, BinaryIO, TypeGuard

from sqlmodel import Session as DbSession

from app import images
from app import repository as repo
from app.models import Book

FORMAT = 1
MANIFEST = "read2me.json"

MiB = 1024 * 1024
# Grenzen nach docs/SPEC.md, „Sicherung der Bücher“. Seiten, Bild und Buch wie beim Hochladen
# in api/books.py; test_archive.py prüft, dass beide gleich bleiben.
MAX_BOOKS = 500
MAX_TITLE = 200
MAX_PAGES = 60
MAX_JSON_BYTES = 1 * MiB
MAX_IMAGE_BYTES = 15 * MiB
MAX_BOOK_BYTES = 200 * MiB
MAX_TOTAL_BYTES = 4 * 1024 * MiB

BOOK_ENTRY = re.compile(r"books/([1-9][0-9]*)/book\.json")

# Nur diese Verfahren: Bei bzip2 und LZMA packt zipfile ein gelesenes Stück ganz aus, bevor
# eine Grenze greifen kann. Ein Export von read2me nutzt nur diese beiden.
READABLE_METHODS = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
ENCRYPTED = 0x1

# Was zipfile bei einem kaputten oder präparierten Archiv wirft.
UNREADABLE = (zipfile.BadZipFile, zlib.error, EOFError, OSError, ValueError, NotImplementedError)


class ArchiveError(Exception):
    """Ein abgewiesenes Archiv. Die Meldung nennt höchstens die Nummern von Buch und Seite."""


class InvalidArchive(ArchiveError):
    """Keine gültige Sicherung (422)."""


class ArchiveTooLarge(ArchiveError):
    """Eine Grenze ist überschritten (413)."""


@dataclass(frozen=True)
class ImportedPage:
    text: str | None
    question: str | None
    image: images.RenderedPage


@dataclass(frozen=True)
class ImportedBook:
    title: str
    pages: list[ImportedPage]


@dataclass(frozen=True)
class _CheckedBook:
    number: str
    title: str
    texts: list[tuple[str | None, str | None]]


# --- Schreiben -----------------------------------------------------------


def export(
    db: DbSession,
    owner_id: str,
    books: Sequence[Book],
    data_dir: Path,
    version: str,
    exported_at: datetime,
) -> Path:
    """Schreibt die Bücher in eine temporäre Datei und liefert ihren Pfad.

    Den Pfad löscht der Aufrufer nach dem Senden. Schlägt das Schreiben fehl, bleibt keine
    Datei zurück.
    """
    handle, name = tempfile.mkstemp(prefix="read2me-", suffix=".zip")
    path = Path(name)
    try:
        with open(handle, "wb") as target:
            _write(target, db, owner_id, books, data_dir, version, exported_at)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return path


def _write(
    target: BinaryIO,
    db: DbSession,
    owner_id: str,
    books: Sequence[Book],
    data_dir: Path,
    version: str,
    exported_at: datetime,
) -> None:
    manifest = {
        "format": FORMAT,
        "version": version,
        "exported_at": exported_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    # Bilder unkomprimiert, wie sie sind (Voreinstellung des Archivs); JSON komprimiert.
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_STORED) as archive:
        archive.writestr(MANIFEST, _dump(manifest), compress_type=zipfile.ZIP_DEFLATED)
        for number, book in enumerate(books, start=1):
            pages = repo.list_pages(db, owner_id, book.id)
            entry = {
                "title": book.title,
                "pages": [{"text": page.text, "question": page.question} for page in pages],
            }
            archive.writestr(
                f"books/{number}/book.json", _dump(entry), compress_type=zipfile.ZIP_DEFLATED
            )
            directory = images.book_dir(data_dir, book.id)
            for position, page in enumerate(pages):
                source = images.page_path(directory, page.index, 1920)
                archive.write(source, f"books/{number}/{position}.webp")


def _dump(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)


# --- Lesen und prüfen ----------------------------------------------------


def read(source: BinaryIO) -> Iterator[ImportedBook]:
    """Liest ein Archiv im Format 1 und liefert seine Bücher in der Reihenfolge von {n}.

    Vor dem ersten Buch sind alle JSON-Einträge geprüft und alle Bilder als vorhanden
    gefunden. Die Bilder werden danach Buch für Buch umgerechnet, damit nie mehr als ein
    Buch im Speicher liegt. Wirft InvalidArchive oder ArchiveTooLarge, auch mittendrin.
    """
    try:
        archive = zipfile.ZipFile(source)
    except UNREADABLE as exc:
        raise InvalidArchive("Keine lesbare ZIP-Datei") from exc
    with archive:
        entries = _Entries(archive)
        for book in _check(entries):
            yield _render(entries, book)


class _Entries:
    """Liest Einträge des Archivs, jeden mit seiner Grenze und alle zusammen mit 4 GiB.

    Gezählt werden die ausgepackten Bytes, nicht die Größen, die das Archiv angibt.
    """

    def __init__(self, archive: zipfile.ZipFile) -> None:
        self._archive = archive
        self._left = MAX_TOTAL_BYTES

    def names(self) -> list[str]:
        return self._archive.namelist()

    def has(self, name: str) -> bool:
        try:
            self._archive.getinfo(name)
        except KeyError:
            return False
        return True

    def read(self, name: str, limit: int, where: str, what: str) -> bytes:
        """Liest einen Eintrag. `where` und `what` bilden die Meldung, etwa „Buch 2, Seite 1“."""
        try:
            info = self._archive.getinfo(name)
        except KeyError:
            raise InvalidArchive(_say(where, f"{what} fehlt")) from None
        if info.flag_bits & ENCRYPTED or info.compress_type not in READABLE_METHODS:
            raise InvalidArchive(_say(where, f"{what} ist nicht lesbar"))
        # zipfile hört bei der Größe auf, die das Archiv angibt. Eine Zip-Bombe mit kleinerer
        # Angabe fiele dann nur als falsche Prüfsumme auf. Hier zählt allein die eigene Grenze.
        unbounded = copy.copy(info)
        unbounded.file_size = sys.maxsize
        allowed = min(limit, self._left)
        try:
            with self._archive.open(unbounded) as entry:
                data = entry.read(allowed + 1)
        except UNREADABLE as exc:
            raise InvalidArchive(_say(where, f"{what} ist nicht lesbar")) from exc
        if len(data) > allowed:
            if allowed == limit:
                message = f"{what} ist ausgepackt größer als {limit // MiB} MiB"
            else:
                message = "Das Archiv ist ausgepackt größer als 4 GiB"
            raise ArchiveTooLarge(_say(where, message))
        self._left -= len(data)
        return data


def _check(entries: _Entries) -> list[_CheckedBook]:
    """Prüft read2me.json, alle book.json und ob jedes Bild da ist; noch ohne die Bilder."""
    manifest = _load(entries.read(MANIFEST, MAX_JSON_BYTES, "", MANIFEST), MANIFEST)
    if not isinstance(manifest, dict) or not _is_format(manifest.get("format")):
        raise InvalidArchive(f'{MANIFEST} nennt nicht "format": {FORMAT}')

    # Ohne führende Nullen ordnet die Länge vor dem Text wie die Zahl, ohne sie umzuwandeln.
    numbers = sorted(
        {match.group(1) for match in map(BOOK_ENTRY.fullmatch, entries.names()) if match},
        key=lambda number: (len(number), number),
    )
    if not numbers:
        raise InvalidArchive("Das Archiv enthält kein Buch")
    if len(numbers) > MAX_BOOKS:
        raise ArchiveTooLarge(f"Das Archiv enthält mehr als {MAX_BOOKS} Bücher")
    return [_check_book(entries, number) for number in numbers]


def _check_book(entries: _Entries, number: str) -> _CheckedBook:
    where = f"Buch {number}"
    label = f"{where}: book.json"
    raw = entries.read(f"books/{number}/book.json", MAX_JSON_BYTES, where, "book.json")
    data = _load(raw, label)
    if not isinstance(data, dict):
        raise InvalidArchive(f"{label} ist kein Objekt")
    title = data.get("title")
    if not _is_text(title) or not 1 <= len(title) <= MAX_TITLE:
        raise InvalidArchive(f"{where}: Der Titel muss 1 bis {MAX_TITLE} Zeichen haben")
    pages = data.get("pages")
    if not isinstance(pages, list):
        raise InvalidArchive(f"{where}: pages muss eine Liste sein")
    if len(pages) > MAX_PAGES:
        raise InvalidArchive(f"{where}: Das Buch hat mehr als {MAX_PAGES} Seiten")

    texts: list[tuple[str | None, str | None]] = []
    for position, page in enumerate(pages):
        at = f"{where}, Seite {position + 1}"
        if not isinstance(page, dict):
            raise InvalidArchive(f"{at}: Die Seite ist kein Objekt")
        for key in ("text", "question"):
            if key not in page or not (page[key] is None or _is_text(page[key])):
                raise InvalidArchive(f"{at}: {key} muss Text oder null sein")
        if not entries.has(f"books/{number}/{position}.webp"):
            raise InvalidArchive(f"{at}: Bild fehlt")
        texts.append((page["text"], page["question"]))
    return _CheckedBook(number, title, texts)


def _render(entries: _Entries, book: _CheckedBook) -> ImportedBook:
    """Rechnet die Bilder eines Buchs um wie beim Hochladen; danach gilt die Grenze je Buch."""
    budget = MAX_BOOK_BYTES
    pages: list[ImportedPage] = []
    for position, (text, question) in enumerate(book.texts):
        at = f"Buch {book.number}, Seite {position + 1}"
        data = entries.read(f"books/{book.number}/{position}.webp", MAX_IMAGE_BYTES, at, "Bild")
        try:
            image = images.render_page(io.BytesIO(data))
        except images.InvalidImage as exc:
            raise InvalidArchive(f"{at}: Kein lesbares Bild") from exc
        budget -= image.size
        if budget < 0:
            raise ArchiveTooLarge(f"Buch {book.number}: größer als {MAX_BOOK_BYTES // MiB} MiB")
        pages.append(ImportedPage(text, question, image))
    return ImportedBook(book.title, pages)


def _say(where: str, message: str) -> str:
    return f"{where}: {message}" if where else message


def _load(data: bytes, label: str) -> Any:
    try:
        return json.loads(data)
    except (ValueError, RecursionError) as exc:
        raise InvalidArchive(f"{label} ist kein gültiges JSON") from exc


def _is_format(value: object) -> bool:
    # `true` ist in Python auch 1; gemeint ist nur die ganze Zahl.
    return type(value) is int and value == FORMAT


def _is_text(value: object) -> TypeGuard[str]:
    """Eine Zeichenkette, die sich speichern lässt. JSON erlaubt einzelne Surrogate, UTF-8 nicht."""
    if not isinstance(value, str):
        return False
    try:
        value.encode()
    except UnicodeEncodeError:
        return False
    return True
