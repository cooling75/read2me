"""Anmeldung des Owners über ein Cookie."""

from fastapi import APIRouter, Response
from pydantic import BaseModel

from app.auth import OWNER_COOKIE, is_owner_token, not_found
from app.config import get_settings

router = APIRouter()

COOKIE_MAX_AGE = 365 * 24 * 60 * 60


class LoginBody(BaseModel):
    token: str


@router.post("/api/login", status_code=204)
def login(body: LoginBody, response: Response) -> None:
    if not is_owner_token(body.token):
        raise not_found()
    response.set_cookie(
        OWNER_COOKIE,
        get_settings().owner_token,
        max_age=COOKIE_MAX_AGE,
        path="/",
        secure=True,
        httponly=True,
        samesite="strict",
    )


@router.post("/api/logout", status_code=204)
def logout(response: Response) -> None:
    response.delete_cookie(OWNER_COOKIE, path="/", secure=True, httponly=True, samesite="strict")
