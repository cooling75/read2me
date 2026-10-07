"""Konfiguration aus Umgebungsvariablen."""

import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path


class ConfigError(RuntimeError):
    """Eine Pflichtvariable fehlt."""


@dataclass(frozen=True)
class Settings:
    # repr=False, damit der Token nie über ein geloggtes Settings-Objekt austritt.
    owner_token: str = field(repr=False)
    data_dir: Path
    base_url: str


def _required(name: str) -> str:
    value = os.environ.get(name, "")
    if not value.strip():
        raise ConfigError(f"Pflichtvariable {name} ist nicht gesetzt")
    return value


def load_settings() -> Settings:
    return Settings(
        owner_token=_required("OWNER_TOKEN"),
        data_dir=Path(os.environ.get("DATA_DIR") or "./data"),
        base_url=_required("BASE_URL"),
    )


@lru_cache
def get_settings() -> Settings:
    return load_settings()
