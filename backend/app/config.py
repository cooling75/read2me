"""Konfiguration aus Umgebungsvariablen."""

import logging
import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

DEFAULT_INVITE_TTL_HOURS = 4
DEFAULT_VERSION = "dev"


class ConfigError(RuntimeError):
    """Eine Pflichtvariable fehlt oder eine Variable hat einen ungültigen Wert."""


@dataclass(frozen=True)
class Settings:
    # repr=False, damit der Token nie über ein geloggtes Settings-Objekt austritt.
    owner_token: str = field(repr=False)
    data_dir: Path
    base_url: str
    invite_ttl_hours: int
    # Steckt im Image (Build-Argument READ2ME_VERSION), nicht in .env.
    version: str = DEFAULT_VERSION


def _required(name: str) -> str:
    value = os.environ.get(name, "")
    if not value.strip():
        raise ConfigError(f"Pflichtvariable {name} ist nicht gesetzt")
    return value


def _positive_int(name: str, default: int) -> int:
    value = os.environ.get(name, "").strip()
    if not value:
        return default
    try:
        number = int(value)
    except ValueError:
        number = 0
    if number < 1:
        raise ConfigError(f"{name} muss eine ganze Zahl größer 0 sein")
    return number


def load_settings() -> Settings:
    owner_token = _required("OWNER_TOKEN")
    if owner_token == "ERSETZEN-DURCH-EIGENEN-ZUFALLSWERT":
        message = (
            "OWNER_TOKEN enthält noch den Platzhalter aus .env.example. "
            "Bitte einen eigenen Zufallswert erzeugen."
        )
        # Unser JSON-Formatter lässt den Text der Ausnahme weg.
        logging.getLogger(__name__).error(message, extra={"event": "owner_token_placeholder"})
        raise ConfigError(message)

    return Settings(
        owner_token=owner_token,
        data_dir=Path(os.environ.get("DATA_DIR") or "./data"),
        base_url=_required("BASE_URL"),
        invite_ttl_hours=_positive_int("INVITE_TTL_HOURS", DEFAULT_INVITE_TTL_HOURS),
        version=os.environ.get("READ2ME_VERSION", "").strip() or DEFAULT_VERSION,
    )


@lru_cache
def get_settings() -> Settings:
    return load_settings()
