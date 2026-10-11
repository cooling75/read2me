"""Alle Datenbankzugriffe. Kein anderes Modul liest oder schreibt Tabellen.

Jede Funktion für `book` und `page` verlangt `owner_id` und filtert danach.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlmodel import Session as DbSession
from sqlmodel import col, select

from app.models import Book, Event, Invite, Owner, Page, Session, utcnow

OWNER_NAME = "owner"


@dataclass(frozen=True)
class NewPage:
    width: int
    height: int


@dataclass(frozen=True)
class IndexChange:
    page_id: str
    old_index: int
    new_index: int


# --- owner ---------------------------------------------------------------


def get_or_create_owner(db: DbSession) -> Owner:
    owner = db.exec(select(Owner)).first()
    if owner is None:
        owner = Owner(name=OWNER_NAME)
        db.add(owner)
        db.commit()
        db.refresh(owner)
    return owner


# --- book ----------------------------------------------------------------


def create_book(db: DbSession, owner_id: str, title: str) -> Book:
    book = Book(owner_id=owner_id, title=title)
    db.add(book)
    db.commit()
    db.refresh(book)
    return book


def list_books(db: DbSession, owner_id: str) -> list[Book]:
    statement = select(Book).where(Book.owner_id == owner_id).order_by(col(Book.created_at))
    return list(db.exec(statement))


def get_book(db: DbSession, owner_id: str, book_id: str) -> Book | None:
    statement = select(Book).where(Book.id == book_id, Book.owner_id == owner_id)
    return db.exec(statement).first()


def list_shelf_books(db: DbSession, owner_id: str) -> list[Book]:
    """Das Regal: die Bücher des owners mit mindestens einer Seite, sortiert wie `list_books`."""
    statement = (
        select(Book)
        .where(Book.owner_id == owner_id, col(Book.page_count) > 0)
        .order_by(col(Book.created_at))
    )
    return list(db.exec(statement))


def get_shelf_book(db: DbSession, owner_id: str, book_id: str) -> Book | None:
    """Ein Buch aus dem Regal des owners; None, wenn es fehlt oder keine Seite hat."""
    statement = select(Book).where(
        Book.id == book_id, Book.owner_id == owner_id, col(Book.page_count) > 0
    )
    return db.exec(statement).first()


def delete_book(db: DbSession, owner_id: str, book_id: str) -> bool:
    """Löscht das Buch samt Seiten. False, wenn es dem owner nicht gehört."""
    book = get_book(db, owner_id, book_id)
    if book is None:
        return False
    for page in db.exec(select(Page).where(Page.book_id == book.id)):
        db.delete(page)
    db.flush()  # Seiten zuerst, sonst verletzt das Löschen des Buchs den Fremdschlüssel.
    db.delete(book)
    db.commit()
    return True


# --- page ----------------------------------------------------------------


def list_pages(db: DbSession, owner_id: str, book_id: str) -> list[Page]:
    if get_book(db, owner_id, book_id) is None:
        return []
    statement = select(Page).where(Page.book_id == book_id).order_by(col(Page.index))
    return list(db.exec(statement))


def get_page(db: DbSession, owner_id: str, page_id: str) -> Page | None:
    statement = (
        select(Page)
        .join(Book, col(Book.id) == col(Page.book_id))
        .where(Page.id == page_id, Book.owner_id == owner_id)
    )
    return db.exec(statement).first()


def append_pages(
    db: DbSession, owner_id: str, book_id: str, new_pages: Sequence[NewPage]
) -> list[Page] | None:
    """Hängt Seiten an die nächsten freien Indizes an. None, wenn das Buch fehlt."""
    book = get_book(db, owner_id, book_id)
    if book is None:
        return None
    created = [
        Page(book_id=book.id, index=book.page_count + offset, width=p.width, height=p.height)
        for offset, p in enumerate(new_pages)
    ]
    db.add_all(created)
    book.page_count += len(created)
    db.add(book)
    db.commit()
    for page in created:
        db.refresh(page)
    return created


def update_page_texts(
    db: DbSession, owner_id: str, page_id: str, text: str | None, question: str | None
) -> Page | None:
    page = get_page(db, owner_id, page_id)
    if page is None:
        return None
    page.text = text
    page.question = question
    db.add(page)
    db.commit()
    db.refresh(page)
    return page


def reorder_pages(
    db: DbSession, owner_id: str, book_id: str, order: Sequence[str]
) -> list[IndexChange] | None:
    """Ordnet die Seiten neu; `order` muss alle `page_id` des Buchs genau einmal enthalten.

    Liefert die Änderungen alter und neuer Indizes. None, wenn das Buch fehlt.
    Wirft ValueError, wenn `order` nicht genau die Seiten des Buchs nennt.
    """
    pages = list_pages(db, owner_id, book_id)
    if get_book(db, owner_id, book_id) is None:
        return None
    by_id = {page.id: page for page in pages}
    if len(order) != len(by_id) or set(order) != set(by_id):
        raise ValueError("order muss alle Seiten des Buchs genau einmal enthalten")

    changes = [
        IndexChange(page_id, by_id[page_id].index, new_index)
        for new_index, page_id in enumerate(order)
    ]
    # Zwei Schritte über negative Indizes, damit (book_id, index) nie doppelt vorkommt.
    for change in changes:
        by_id[change.page_id].index = -(change.new_index + 1)
    db.flush()
    for change in changes:
        by_id[change.page_id].index = change.new_index
    db.commit()
    return changes


# --- session -------------------------------------------------------------


def create_session(db: DbSession, owner_id: str, book_id: str) -> Session | None:
    """Legt eine Sitzung für ein Buch des owners an. None, wenn das Buch fehlt."""
    book = get_book(db, owner_id, book_id)
    if book is None:
        return None
    session = Session(book_id=book.id, owner_id=owner_id)
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


def get_session(db: DbSession, session_id: str) -> Session | None:
    return db.get(Session, session_id)


def list_open_sessions(db: DbSession, owner_id: str, book_id: str) -> list[Session]:
    statement = (
        select(Session)
        .where(
            Session.book_id == book_id,
            Session.owner_id == owner_id,
            Session.status == "open",
        )
        .order_by(col(Session.created_at))
    )
    return list(db.exec(statement))


def close_session(db: DbSession, session_id: str) -> Session | None:
    session = db.get(Session, session_id)
    if session is None:
        return None
    if session.status != "closed":
        session.status = "closed"
        session.closed_at = utcnow()
        db.add(session)
        db.commit()
        db.refresh(session)
    return session


def set_current_page(db: DbSession, session_id: str, page: int) -> Session | None:
    session = db.get(Session, session_id)
    if session is None:
        return None
    session.current_page = page
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


def change_session_book(
    db: DbSession, owner_id: str, session_id: str, book_id: str
) -> Book | None:
    """Macht ein Buch aus dem Regal zum Buch der offenen Sitzung, auf Seite 0.

    Liefert das Buch. None, wenn es nicht im Regal des owners steht oder die Sitzung
    nicht offen ist oder ihm nicht gehört.
    """
    book = get_shelf_book(db, owner_id, book_id)
    session = db.get(Session, session_id)
    if book is None or session is None or (session.owner_id, session.status) != (owner_id, "open"):
        return None
    session.book_id = book.id
    session.current_page = 0
    db.add(session)
    db.commit()
    db.refresh(book)
    return book


# --- invite --------------------------------------------------------------


def create_invite(
    db: DbSession, token_hash: str, session_id: str, role: str, expires_at: datetime
) -> Invite:
    invite = Invite(token_hash=token_hash, session_id=session_id, role=role, expires_at=expires_at)
    db.add(invite)
    db.commit()
    db.refresh(invite)
    return invite


def get_invite(db: DbSession, token_hash: str) -> Invite | None:
    return db.get(Invite, token_hash)


def mark_invite_redeemed(db: DbSession, token_hash: str) -> Invite | None:
    """Setzt `redeemed_at` beim ersten Aufruf; spätere Aufrufe ändern nichts."""
    invite = db.get(Invite, token_hash)
    if invite is None:
        return None
    if invite.redeemed_at is None:
        invite.redeemed_at = utcnow()
        db.add(invite)
        db.commit()
        db.refresh(invite)
    return invite


# --- event ---------------------------------------------------------------


def add_events(db: DbSession, events: Sequence[Event]) -> None:
    db.add_all(events)
    db.commit()


def list_event_session_ids(db: DbSession) -> list[str]:
    """Die Sitzungen, zu denen es Ereignisse gibt (AP-9, Auswertung)."""
    return list(db.exec(select(col(Event.session_id)).distinct()))


def list_events(db: DbSession, session_id: str) -> list[Event]:
    statement = select(Event).where(Event.session_id == session_id).order_by(col(Event.id))
    return list(db.exec(statement))
