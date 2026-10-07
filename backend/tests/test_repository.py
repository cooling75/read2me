from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import Engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session as DbSession

from app import repository as repo
from app.db import make_engine, run_migrations
from app.models import Event, Page, utcnow
from app.repository import NewPage


@pytest.fixture
def engine(tmp_path: Path) -> Iterator[Engine]:
    run_migrations(tmp_path)
    engine = make_engine(tmp_path)
    yield engine
    engine.dispose()


@pytest.fixture
def db(engine: Engine) -> Iterator[DbSession]:
    with DbSession(engine) as session:
        yield session


def _owner_b(db: DbSession) -> str:
    from app.models import Owner

    other = Owner(name="fremd")
    db.add(other)
    db.commit()
    return other.id


def test_migrations_create_all_tables_and_are_idempotent(tmp_path: Path) -> None:
    run_migrations(tmp_path)
    run_migrations(tmp_path)

    engine = make_engine(tmp_path)
    tables = set(inspect(engine).get_table_names())
    with engine.connect() as conn:
        versions = conn.execute(text("SELECT version_num FROM alembic_version")).all()
        foreign_keys = conn.execute(text("PRAGMA foreign_keys")).scalar()
    engine.dispose()

    assert {"owner", "book", "page", "session", "invite", "event"} <= tables
    assert versions == [("0001",)]
    assert foreign_keys == 1


def test_get_or_create_owner_is_stable(db: DbSession) -> None:
    first = repo.get_or_create_owner(db)
    second = repo.get_or_create_owner(db)
    assert first.id == second.id
    assert first.name == "owner"


def test_book_and_page_functions_are_isolated_between_owners(db: DbSession) -> None:
    a = repo.get_or_create_owner(db).id
    b = _owner_b(db)
    book = repo.create_book(db, a, "Buch A")
    pages = repo.append_pages(db, a, book.id, [NewPage(10, 10), NewPage(10, 10)])
    assert pages is not None
    page = pages[0]

    assert repo.list_books(db, b) == []
    assert repo.get_book(db, b, book.id) is None
    assert repo.list_pages(db, b, book.id) == []
    assert repo.get_page(db, b, page.id) is None
    assert repo.append_pages(db, b, book.id, [NewPage(1, 1)]) is None
    assert repo.update_page_texts(db, b, page.id, "x", "y") is None
    assert repo.reorder_pages(db, b, book.id, [pages[1].id, pages[0].id]) is None
    assert repo.create_session(db, b, book.id) is None
    assert repo.delete_book(db, b, book.id) is False

    # Nichts davon hat bei owner A etwas verändert.
    assert repo.get_book(db, a, book.id) is not None
    untouched = repo.get_page(db, a, page.id)
    assert untouched is not None
    assert untouched.text is None and untouched.index == 0
    assert [p.index for p in repo.list_pages(db, a, book.id)] == [0, 1]


def test_page_index_is_unique_per_book(db: DbSession) -> None:
    owner = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner, "Buch")
    db.add(Page(book_id=book.id, index=0, width=1, height=1))
    db.commit()
    db.add(Page(book_id=book.id, index=0, width=1, height=1))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_append_pages_continues_indices_and_page_count(db: DbSession) -> None:
    owner = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner, "Buch")
    repo.append_pages(db, owner, book.id, [NewPage(1, 2), NewPage(3, 4)])
    repo.append_pages(db, owner, book.id, [NewPage(5, 6)])

    pages = repo.list_pages(db, owner, book.id)
    assert [p.index for p in pages] == [0, 1, 2]
    assert (pages[2].width, pages[2].height) == (5, 6)
    reloaded = repo.get_book(db, owner, book.id)
    assert reloaded is not None and reloaded.page_count == 3


def test_reorder_swaps_first_two_pages_without_gaps(db: DbSession) -> None:
    owner = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner, "Buch")
    created = repo.append_pages(db, owner, book.id, [NewPage(1, 1)] * 3)
    assert created is not None
    p0, p1, p2 = created

    changes = repo.reorder_pages(db, owner, book.id, [p1.id, p0.id, p2.id])

    assert changes is not None
    assert {(c.page_id, c.old_index, c.new_index) for c in changes} == {
        (p1.id, 1, 0),
        (p0.id, 0, 1),
        (p2.id, 2, 2),
    }
    pages = repo.list_pages(db, owner, book.id)
    assert [p.id for p in pages] == [p1.id, p0.id, p2.id]
    assert [p.index for p in pages] == [0, 1, 2]


def test_reorder_rejects_incomplete_order(db: DbSession) -> None:
    owner = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner, "Buch")
    created = repo.append_pages(db, owner, book.id, [NewPage(1, 1)] * 2)
    assert created is not None
    with pytest.raises(ValueError):
        repo.reorder_pages(db, owner, book.id, [created[0].id])


def test_update_page_texts_and_delete_book_removes_pages(db: DbSession) -> None:
    owner = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner, "Buch")
    created = repo.append_pages(db, owner, book.id, [NewPage(1, 1)])
    assert created is not None
    updated = repo.update_page_texts(db, owner, created[0].id, "Text", "Frage?")
    assert updated is not None and (updated.text, updated.question) == ("Text", "Frage?")

    assert repo.delete_book(db, owner, book.id) is True
    assert repo.get_book(db, owner, book.id) is None
    assert repo.get_page(db, owner, created[0].id) is None


def test_session_lifecycle(db: DbSession) -> None:
    owner = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner, "Buch")
    session = repo.create_session(db, owner, book.id)
    assert session is not None
    assert (session.status, session.current_page, session.closed_at) == ("open", 0, None)

    assert repo.set_current_page(db, session.id, 4) is not None
    fetched = repo.get_session(db, session.id)
    assert fetched is not None and fetched.current_page == 4
    assert [s.id for s in repo.list_open_sessions(db, owner, book.id)] == [session.id]

    closed = repo.close_session(db, session.id)
    assert closed is not None and closed.status == "closed" and closed.closed_at is not None
    assert repo.list_open_sessions(db, owner, book.id) == []


def test_invite_redeemed_at_is_set_only_once(db: DbSession) -> None:
    owner = repo.get_or_create_owner(db).id
    book = repo.create_book(db, owner, "Buch")
    session = repo.create_session(db, owner, book.id)
    assert session is not None
    repo.create_invite(db, "hash", session.id, "reader", utcnow() + timedelta(hours=4))

    stored = repo.get_invite(db, "hash")
    assert stored is not None and stored.redeemed_at is None
    first = repo.mark_invite_redeemed(db, "hash")
    assert first is not None and first.redeemed_at is not None
    stamp = first.redeemed_at
    again = repo.mark_invite_redeemed(db, "hash")
    assert again is not None and again.redeemed_at == stamp
    assert repo.get_invite(db, "unbekannt") is None


def test_events_are_stored_in_batch_and_read_per_session(db: DbSession) -> None:
    repo.add_events(
        db,
        [
            Event(session_id="s1", kind="session_start"),
            Event(session_id="s1", kind="page_turn"),
            Event(session_id="s2", kind="session_start"),
        ],
    )
    assert [e.kind for e in repo.list_events(db, "s1")] == ["session_start", "page_turn"]
    assert len(repo.list_events(db, "s2")) == 1
