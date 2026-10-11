"""Kopie der Datenbank vor einer Migration (AP-16).

Bisher gibt es nur die Migration 0001. Die Tests kopieren deshalb das Migrationsverzeichnis in
ein temporäres Verzeichnis und legen dort eine Test-Migration nach dem neuesten Stand an.
"""

import json
import logging
import re
import shutil
import sqlite3
from collections.abc import Iterator
from contextlib import closing
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from alembic.script import ScriptDirectory
from alembic.util import CommandError
from fastapi.testclient import TestClient
from sqlmodel import Session as DbSession

from app import db as db_module
from app import invites
from app import repository as repo
from app.config import get_settings
from app.db import MIGRATIONS, make_engine, run_migrations
from app.logging import JsonFormatter
from app.main import app
from app.models import Event
from app.repository import NewPage

TEST_REVISION = "9999"
TEST_MIGRATION = '''"""Nur für Tests: eine zusätzliche Spalte

Revision ID: 9999
Revises: {down}
"""

import sqlalchemy as sa

from alembic import op

revision = "9999"
down_revision = "{down}"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("book", sa.Column("test_note", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("book", "test_note")
'''

COPY_NAME = re.compile(r"read2me-(?P<revision>.+)-(?P<time>\d{8}T\d{6}Z)\.db")


@pytest.fixture(autouse=True)
def settings(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.setenv("OWNER_TOKEN", "test-owner-token")
    monkeypatch.setenv("BASE_URL", "http://testserver")
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
def head() -> str:
    """Der neueste Stand der echten Migrationen, heute 0001."""
    revision = ScriptDirectory(str(MIGRATIONS)).get_current_head()
    assert revision is not None
    return revision


@pytest.fixture
def pending(tmp_path: Path, head: str) -> Path:
    """Die echten Migrationen und dahinter eine Test-Migration, die noch ansteht."""
    folder = tmp_path / "migrations"
    shutil.copytree(MIGRATIONS, folder, ignore=shutil.ignore_patterns("__pycache__"))
    (folder / "versions" / f"{TEST_REVISION}_test.py").write_text(
        TEST_MIGRATION.format(down=head), encoding="utf-8"
    )
    return folder


@pytest.fixture
def data(tmp_path: Path) -> Path:
    """Eine Instanz auf dem Stand der echten Migrationen, mit Buch, Sitzung und Ereignis."""
    data_dir = tmp_path / "data"
    run_migrations(data_dir)
    engine = make_engine(data_dir)
    with DbSession(engine) as db:
        owner = repo.get_or_create_owner(db).id
        book = repo.create_book(db, owner, "Die kleine Raupe")
        pages = repo.append_pages(db, owner, book.id, [NewPage(800, 600), NewPage(600, 800)])
        assert pages is not None
        repo.update_page_texts(db, owner, pages[0].id, "Am Sonntag …", "Was frisst sie?")
        created = invites.create_session(db, owner, book.id)
        assert created is not None
        repo.add_events(db, [Event(session_id=created.session.id, kind="session_start")])
    engine.dispose()
    return data_dir


def dump(path: Path) -> list[str]:
    with closing(sqlite3.connect(path)) as db:
        return list(db.iterdump())


def revision_of(path: Path) -> str:
    with closing(sqlite3.connect(path)) as db:
        row = db.execute("SELECT version_num FROM alembic_version").fetchone()
    return str(row[0])


def book_columns(path: Path) -> set[str]:
    with closing(sqlite3.connect(path)) as db:
        return {row[1] for row in db.execute("PRAGMA table_info(book)")}


def copies(data_dir: Path) -> list[Path]:
    folder = data_dir / "pre-migration"
    return sorted(folder.iterdir()) if folder.exists() else []


def formatted(caplog: pytest.LogCaptureFixture, event: str) -> list[dict[str, Any]]:
    records = [r for r in caplog.records if getattr(r, "event", None) == event]
    return [json.loads(JsonFormatter().format(r)) for r in records]


def test_older_database_is_copied_with_old_revision_and_all_data(
    data: Path, pending: Path, head: str, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="app.db")
    before = dump(data / "read2me.db")
    start = datetime.now(UTC).replace(microsecond=0)

    run_migrations(data, pending)

    end = datetime.now(UTC)
    [copy] = copies(data)
    match = COPY_NAME.fullmatch(copy.name)
    assert match is not None
    assert match["revision"] == head
    taken = datetime.strptime(match["time"], "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
    assert start <= taken <= end
    # Die Kopie ist der Stand von vor der Migration, die Datenbank ist migriert.
    assert revision_of(copy) == head
    assert dump(copy) == before
    assert revision_of(data / "read2me.db") == TEST_REVISION
    assert "test_note" in book_columns(data / "read2me.db")
    assert "test_note" not in book_columns(copy)

    [entry] = formatted(caplog, "pre_migration_backup")
    assert entry["level"] == "info"
    line = json.dumps(entry)
    assert "pre-migration" not in line and str(data) not in line


def test_new_instance_gets_no_copy(tmp_path: Path, pending: Path) -> None:
    data_dir = tmp_path / "neu"
    run_migrations(data_dir, pending)
    assert revision_of(data_dir / "read2me.db") == TEST_REVISION
    assert copies(data_dir) == []


def test_instance_without_pending_migration_gets_no_copy(data: Path, pending: Path) -> None:
    run_migrations(data)
    assert copies(data) == []

    run_migrations(data, pending)
    assert len(copies(data)) == 1
    run_migrations(data, pending)
    assert len(copies(data)) == 1


def test_database_from_a_newer_image_gets_no_copy(data: Path, pending: Path) -> None:
    """Ein voriges Image auf einer schon migrierten Datenbank: kein Start, aber auch keine Kopie.

    Sonst verdrängten die Neustarts von `restart: unless-stopped` die Kopie von vor dem Update.
    """
    run_migrations(data, pending)
    [before_update] = copies(data)

    for _ in range(6):
        with pytest.raises(CommandError):
            run_migrations(data)

    assert copies(data) == [before_update]
    assert revision_of(data / "read2me.db") == TEST_REVISION


def test_failed_copy_stops_before_migrating(
    data: Path, pending: Path, head: str, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="app.db")
    # Eine Datei, wo das Verzeichnis für die Kopien hingehört.
    (data / "pre-migration").write_bytes(b"")
    before = dump(data / "read2me.db")

    with pytest.raises(FileExistsError):
        run_migrations(data, pending)

    assert revision_of(data / "read2me.db") == head
    assert dump(data / "read2me.db") == before
    [entry] = formatted(caplog, "pre_migration_backup_failed")
    assert entry["level"] == "error"
    assert entry["exception"] == "FileExistsError"
    assert str(data) not in json.dumps(entry)
    assert formatted(caplog, "pre_migration_backup") == []


def test_interrupted_copy_leaves_no_file_and_no_migration(
    data: Path, pending: Path, head: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    class BrokenSource:
        """Schreibt einen Teil der Kopie und bricht dann ab, wie bei vollem Datenträger."""

        def __init__(self, real: sqlite3.Connection) -> None:
            self.real = real

        def backup(self, target: sqlite3.Connection) -> None:
            target.execute("CREATE TABLE halb (x)")
            target.commit()
            raise sqlite3.OperationalError("database or disk is full")

        def close(self) -> None:
            self.real.close()

    def connect(database: str | Path, **kwargs: Any) -> Any:
        real = sqlite3.connect(database, **kwargs)
        return BrokenSource(real) if kwargs.get("uri") else real

    monkeypatch.setattr(db_module, "sqlite3", SimpleNamespace(connect=connect))

    with pytest.raises(sqlite3.OperationalError):
        run_migrations(data, pending)

    assert list((data / "pre-migration").iterdir()) == []
    assert revision_of(data / "read2me.db") == head


def test_failed_copy_aborts_server_start(
    data: Path, pending: Path, head: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.main.run_migrations", partial(run_migrations, migrations=pending))
    (data / "pre-migration").write_bytes(b"")

    with pytest.raises(FileExistsError), TestClient(app):
        pass

    assert revision_of(data / "read2me.db") == head


def test_server_start_copies_and_migrates(
    data: Path, pending: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.main.run_migrations", partial(run_migrations, migrations=pending))

    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "ok"}
        books = client.get("/api/books", headers={"Authorization": "Bearer test-owner-token"})
        assert [b["title"] for b in books.json()] == ["Die kleine Raupe"]

    assert len(copies(data)) == 1
    assert revision_of(data / "read2me.db") == TEST_REVISION


def test_only_the_five_newest_copies_remain(data: Path, pending: Path) -> None:
    folder = data / "pre-migration"
    folder.mkdir()
    old = [f"read2me-0001-2026010{day}T000000Z.db" for day in range(1, 6)]
    # Am ältesten, aber nach dem Namen zuletzt: Es zählt die Zeit, nicht der Name.
    oldest = "read2me-zzzz-20251231T000000Z.db"
    for name in [*old, oldest, "notizen.txt"]:
        (folder / name).write_bytes(b"alt")

    run_migrations(data, pending)

    names = {path.name for path in copies(data)}
    [new] = [name for name in names if name.startswith("read2me-") and name not in old]
    assert revision_of(folder / new) != TEST_REVISION
    # Die neue Kopie und die vier nächstjüngeren; fremde Dateien bleiben unberührt.
    assert names == {new, *old[1:], "notizen.txt"}


def test_new_copy_survives_copies_with_later_times(data: Path, pending: Path) -> None:
    """Eine falsch gehende Uhr darf die gerade gemachte Kopie nicht verdrängen."""
    folder = data / "pre-migration"
    folder.mkdir()
    later = [f"read2me-0001-2099010{day}T000000Z.db" for day in range(1, 6)]
    for name in later:
        (folder / name).write_bytes(b"alt")

    run_migrations(data, pending)

    names = {path.name for path in copies(data)}
    assert len(names) == 5
    assert names - set(later) != set()
    assert later[0] not in names
