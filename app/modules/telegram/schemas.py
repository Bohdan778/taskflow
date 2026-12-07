from datetime import datetime

from pydantic import BaseModel


class TelegramStatus(BaseModel):
    available: bool  # whether this server has a bot to link to
    linked: bool
    username: str | None  # the linked Telegram account's @username, if it has one
    linked_at: datetime | None


class TelegramLink(BaseModel):
    url: str  # https://t.me/<bot>?start=<one-time token>
    expires_at: datetime
