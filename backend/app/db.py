"""Datenbankverbindung und Migrationen."""

import logging
import re
import sqlite3
from contextlib import closing, suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from alembic.util import CommandError
from sqlalchemy import Engine, event
from sqlmodel import create_engine

from alembic import command

DB_FILENAME = "read2me.db"
ALEMBIC_INI = Path(__file__).resolve().parent.parent / "alembic.ini"
MIGRATIONS = ALEMBIC_INI.parent / "alembic"

# Kopien der Datenbank von vor einer Migration (docs/SPEC.md, „Updates“).
PRE_MIGRATION_DIR = "pre-migration"
PRE_MIGRATION_KEEP = 5
# Nur Dateien mit genau diesem Namen werden je gelöscht, nie andere Dateien im Verzeichnis.
PRE_MIGRATION_NAME = re.compile(r"read2me-.+-(?P<time>\d{8}T\d{6}Z)\.db")

logger = logging.getLogger(__name__)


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


def run_migrations(data_dir: Path, migrations: Path = MIGRATIONS) -> None:
    """Führt alle Migrationen bis zum neuesten Stand aus; sonst ohne Wirkung.

    Steht eine Migration an und hat die Datenbank schon einen Stand, wird sie vorher nach
    `pre-migration/` kopiert. Schlägt die Kopie fehl, wird nicht migriert. `migrations` ist
    nur für Tests; im Betrieb gilt das Verzeichnis neben `alembic.ini`.
    """
    data_dir.mkdir(parents=True, exist_ok=True)
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(migrations))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{db_path(data_dir)}".replace("%", "%%"))
    current = _current_revision(data_dir)
    if current is not None and _is_pending(ScriptDirectory.from_config(config), current):
        _copy_before_migration(data_dir, current)
    command.upgrade(config, "head")


def _current_revision(data_dir: Path) -> str | None:
    """Der Stand der Datenbank; None bei einer neuen Instanz."""
    if not db_path(data_dir).is_file():
        return None
    engine = create_engine(f"sqlite:///{db_path(data_dir)}")
    try:
        with engine.connect() as connection:
            return MigrationContext.configure(connection).get_current_revision()
    finally:
        engine.dispose()


def _is_pending(script: ScriptDirectory, current: str) -> bool:
    """Ob von `current` aus mindestens eine Migration ansteht.

    Ein Stand, den dieses Image nicht kennt, stammt von einem neueren Image. Dann steht nichts
    an, und `command.upgrade` bricht den Start ab. Ohne diese Prüfung entstünde bei jedem
    Neustart eine Kopie, bis die Kopie von vor dem Update aus `pre-migration/` verdrängt ist.
    """
    try:
        script.get_revision(current)
    except CommandError:
        return False
    return current != script.get_current_head()


def _copy_before_migration(data_dir: Path, revision: str) -> None:
    """Kopiert die Datenbank mit der SQLite-Sicherungsfunktion; behält die fünf neuesten Kopien."""
    folder = data_dir / PRE_MIGRATION_DIR
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    target = folder / f"read2me-{revision}-{stamp}.db"
    partial = target.with_name(target.name + ".tmp")
    try:
        folder.mkdir(exist_ok=True)
        # Ein zweiter Start in derselben Sekunde behält die erste Kopie.
        if not target.exists():
            partial.unlink(missing_ok=True)
            source = db_path(data_dir).resolve().as_uri() + "?mode=ro"
            with (
                closing(sqlite3.connect(source, uri=True)) as src,
                closing(sqlite3.connect(partial)) as dst,
            ):
                src.backup(dst)
            # Erst die fertige Kopie bekommt ihren Namen; eine halbe trägt ihn nie.
            partial.replace(target)
        _keep_newest(folder, target)
    except Exception:
        # Aufräumen darf den eigentlichen Fehler nicht verdecken, etwa bei vollem Datenträger.
        with suppress(OSError):
            partial.unlink(missing_ok=True)
        # Ohne Pfad und ohne Meldungstext: Der Formatter gibt nur die Art des Fehlers aus.
        logger.error(
            "pre_migration_backup_failed",
            exc_info=True,
            extra={"event": "pre_migration_backup_failed"},
        )
        raise
    logger.info("pre_migration_backup", extra={"event": "pre_migration_backup"})


def _keep_newest(folder: Path, current: Path) -> None:
    """Löscht ältere Kopien, bis die neue und die vier nächstjüngeren übrig sind."""
    others: list[tuple[str, Path]] = []
    for path in folder.iterdir():
        match = PRE_MIGRATION_NAME.fullmatch(path.name)
        if match and path != current and path.is_file():
            others.append((match["time"], path))
    # Nach der Zeit im Namen, nicht nach dem Namen: Der beginnt mit dem Stand.
    others.sort(reverse=True)
    for _, path in others[PRE_MIGRATION_KEEP - 1 :]:
        path.unlink()
