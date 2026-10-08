"""Seitenbilder: Umrechnung in WebP und Ablage unter {DATA_DIR}/books/{book_id}/."""

import io
import shutil
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from PIL import Image, ImageOps

WIDTHS = (480, 1080, 1920)
QUALITY = 82


class InvalidImage(ValueError):
    """Die Datei lässt sich nicht als Bild lesen oder nicht als WebP ablegen."""


@dataclass(frozen=True)
class RenderedPage:
    # Maße nach Anwendung der EXIF-Drehung, so wie die Seite angezeigt wird.
    width: int
    height: int
    # Zielbreite -> WebP-Daten
    files: dict[int, bytes]

    @property
    def size(self) -> int:
        return sum(len(data) for data in self.files.values())


def render_page(source: BinaryIO) -> RenderedPage:
    """Erzeugt die WebP-Dateien einer Seite in allen Zielbreiten, ohne etwas zu speichern."""
    try:
        with Image.open(source) as opened:
            image = ImageOps.exif_transpose(opened)
        has_alpha = image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info
        image = image.convert("RGBA" if has_alpha else "RGB")
        # Nach der Drehung braucht es keine Metadaten mehr.
        image.info.clear()

        files: dict[int, bytes] = {}
        for target in WIDTHS:
            variant = image
            if image.width > target:
                height = max(1, round(image.height * target / image.width))
                variant = image.resize((target, height), Image.Resampling.LANCZOS)
            buffer = io.BytesIO()
            variant.save(buffer, format="WEBP", quality=QUALITY)
            files[target] = buffer.getvalue()
    except (OSError, SyntaxError, ValueError, EOFError, Image.DecompressionBombError) as exc:
        raise InvalidImage("Kein lesbares Bild") from exc
    return RenderedPage(width=image.width, height=image.height, files=files)


def book_dir(data_dir: Path, book_id: str) -> Path:
    return data_dir / "books" / book_id


def page_path(directory: Path, index: int, width: int) -> Path:
    return directory / f"{index}_{width}.webp"


def directory_size(directory: Path) -> int:
    """Summe der Dateigrößen im Verzeichnis eines Buchs; 0, wenn es noch keines gibt."""
    if not directory.is_dir():
        return 0
    return sum(entry.stat().st_size for entry in directory.iterdir() if entry.is_file())


def write_page(directory: Path, index: int, page: RenderedPage) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    for width, data in page.files.items():
        page_path(directory, index, width).write_bytes(data)


def remove_pages(directory: Path, indices: Iterable[int]) -> None:
    for index in indices:
        for width in WIDTHS:
            page_path(directory, index, width).unlink(missing_ok=True)


def rename_pages(directory: Path, moves: Sequence[tuple[int, int]]) -> None:
    """Benennt die Dateien von alten auf neue Indizes um; kein Bild wird neu berechnet.

    `moves` enthält Paare (alter Index, neuer Index).
    """
    # Zwei Schritte über Zwischennamen, damit keine Datei eine andere überschreibt.
    staged: list[tuple[Path, Path]] = []
    for old, new in moves:
        if old == new:
            continue
        for width in WIDTHS:
            source = page_path(directory, old, width)
            temporary = directory / f".reorder-{old}_{width}.webp"
            source.rename(temporary)
            staged.append((temporary, page_path(directory, new, width)))
    for temporary, target in staged:
        temporary.rename(target)


def delete_book_dir(directory: Path) -> None:
    if directory.exists():
        shutil.rmtree(directory)
