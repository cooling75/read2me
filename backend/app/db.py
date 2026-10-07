"""Datenbankverbindung und Migrationen."""

from pathlib import Path
from typing import Any

from alembic.config import Config
from sqlalchemy import Engine, event
from sqlmodel import create_engine

from alembic import command

DB_FILENAME = "read2me.db"
ALEMBIC_INI = Path(__file__).resolve().parent.parent / "alembic.ini"


def db_path(data_dir: Path) -> Path:
    return data_dir / DB_FILENAME


def make_engine(data_dir: Path) -> Engine:
    data_dir.mkdir(parents=True, exist_ok=True)
    engine = create_engine(f"sqlite:///{db_path(data_dir)}")

    @event.listens_for(engine, "connect")
    def _enable_foreign_keys(dbapi_connection: Any, _: Any) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    return engine


def run_migrations(data_dir: Path) -> None:
    """Führt alle Migrationen bis zum neuesten Stand aus; sonst ohne Wirkung."""
    data_dir.mkdir(parents=True, exist_ok=True)
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{db_path(data_dir)}".replace("%", "%%"))
    command.upgrade(config, "head")
