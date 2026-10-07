"""Tabellen nach docs/SPEC.md, Abschnitt Datenmodell."""

import uuid
from datetime import UTC, datetime

from pydantic import NaiveDatetime
from sqlalchemy import UniqueConstraint
from sqlmodel import Field, SQLModel


def new_id() -> str:
    return str(uuid.uuid4())


def utcnow() -> datetime:
    # SQLite kennt keine Zeitzonen; gespeichert wird UTC ohne tzinfo.
    return datetime.now(UTC).replace(tzinfo=None)


class Owner(SQLModel, table=True):
    __tablename__ = "owner"

    id: str = Field(default_factory=new_id, primary_key=True)
    name: str
    created_at: NaiveDatetime = Field(default_factory=utcnow)


class Book(SQLModel, table=True):
    __tablename__ = "book"

    id: str = Field(default_factory=new_id, primary_key=True)
    owner_id: str = Field(foreign_key="owner.id")
    title: str
    page_count: int = 0
    created_at: NaiveDatetime = Field(default_factory=utcnow)


class Page(SQLModel, table=True):
    __tablename__ = "page"
    __table_args__ = (UniqueConstraint("book_id", "index"),)

    id: str = Field(default_factory=new_id, primary_key=True)
    book_id: str = Field(foreign_key="book.id")
    index: int
    width: int
    height: int
    text: str | None = None
    question: str | None = None


class Session(SQLModel, table=True):
    __tablename__ = "session"

    id: str = Field(default_factory=new_id, primary_key=True)
    book_id: str
    owner_id: str
    current_page: int = 0
    status: str = "open"
    created_at: NaiveDatetime = Field(default_factory=utcnow)
    closed_at: NaiveDatetime | None = None


class Invite(SQLModel, table=True):
    __tablename__ = "invite"

    token_hash: str = Field(primary_key=True)
    session_id: str
    role: str
    expires_at: NaiveDatetime
    redeemed_at: NaiveDatetime | None = None


class Event(SQLModel, table=True):
    __tablename__ = "event"

    id: int | None = Field(default=None, primary_key=True)
    session_id: str
    kind: str
    at: NaiveDatetime = Field(default_factory=utcnow)
