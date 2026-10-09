"""Texterkennung mit Tesseract (docs/SPEC.md, „Texterkennung“).

Tesseract läuft als Programm ohne Shell. Ausgabe, Fehlerausgabe und erkannter Text kommen
nie ins Log.
"""

import io
import re
import subprocess
import threading
from pathlib import Path

from PIL import Image

TIMEOUT_SECONDS = 60
COMMAND = ["tesseract", "stdin", "stdout", "-l", "deu", "--psm", "3"]

# Ein Absatz, der auf eines dieser Zeichen endet, ist abgeschlossen (Regel 4).
SENTENCE_END = (".", "!", "?", "…", ":", "“", "”", '"', "«", "»")

# Höchstens eine Erkennung gleichzeitig je Instanz; weitere Anfragen warten.
_lock = threading.Lock()


def _join(first: str, second: str) -> str:
    """Verbindet zwei Zeilen nach Regel 2."""
    if first.endswith("-"):
        if second[:1].islower():
            return first[:-1] + second
        return first + second
    return f"{first} {second}"


def clean_text(raw: str) -> str:
    """Bereitet die Ausgabe von Tesseract nach den Regeln 1 bis 5 auf."""
    # Regel 1: Zeilen trimmen, leere Zeilen trennen Absätze.
    paragraphs: list[list[str]] = [[]]
    for line in raw.splitlines():
        stripped = line.strip()
        if stripped:
            paragraphs[-1].append(stripped)
        elif paragraphs[-1]:
            paragraphs.append([])

    # Regel 2: Zeilen innerhalb eines Absatzes verbinden.
    joined: list[str] = []
    for lines in paragraphs:
        if not lines:
            continue
        paragraph = lines[0]
        for line in lines[1:]:
            paragraph = _join(paragraph, line)
        joined.append(paragraph)

    # Regel 3: Absätze nur aus Ziffern sind Seitenzahlen.
    joined = [paragraph for paragraph in joined if not re.fullmatch(r"\d+", paragraph)]

    # Regel 4: Absätze verbinden, die mitten im Satz getrennt wurden.
    merged: list[str] = []
    for paragraph in joined:
        if merged and not merged[-1].endswith(SENTENCE_END) and paragraph[:1].islower():
            merged[-1] = _join(merged[-1], paragraph)
        else:
            merged.append(paragraph)

    # Regel 5: genau ein Zeilenumbruch zwischen den Absätzen.
    return "\n".join(merged)


def recognize(image_path: Path) -> str:
    """Liest den Text aus dem Bild und bereitet ihn auf.

    Wirft `FileNotFoundError` (kein Tesseract), `subprocess.TimeoutExpired` oder
    `subprocess.CalledProcessError`.
    """
    with Image.open(image_path) as image:
        png = io.BytesIO()
        image.save(png, format="PNG")
    with _lock:
        result = subprocess.run(
            COMMAND,
            input=png.getvalue(),
            capture_output=True,
            timeout=TIMEOUT_SECONDS,
            check=True,
        )
    return clean_text(result.stdout.decode("utf-8", errors="replace"))
