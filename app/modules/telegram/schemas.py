from datetime import datetime

from pydantic import BaseModel

from app.modules.auth.schemas import GivenPassword


class TelegramStatus(BaseModel):
    available: bool  # whether this server has a bot to link to
    linked: bool
    username: str | None  # the linked Telegram account's @username, if it has one
    linked_at: datetime | None


class TelegramLinkRequest(BaseModel):
    password: GivenPassword


class TelegramLink(BaseModel):
    url: str  # https://t.me/<bot>?start=<one-time token>
    expires_at: datetime
    # Seconds the link works from now: a client counts from when the answer
    # came, as its own clock may disagree with expires_at (#158).
    expires_in: int
