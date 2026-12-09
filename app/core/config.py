import sys
from functools import lru_cache
from typing import Literal

from pydantic import Field, ValidationError, ValidationInfo, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    ENV: Literal["dev", "test", "prod"] = "dev"
    DATABASE_URL: str
    SECRET_KEY: str = Field(min_length=16)
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = Field(default=30, gt=0)
    REFRESH_TOKEN_EXPIRE_DAYS: int = Field(default=14, gt=0)
    # Comma-separated list in .env: CORS_ORIGINS=http://localhost:5173,http://localhost:3000
    CORS_ORIGINS: str = "http://localhost:5173"
    # Broker of the background worker (Celery, app/worker.py).
    REDIS_URL: str = "redis://localhost:6379/0"
    # Telegram bot (#30). Without both, the API says linking is unavailable
    # and the bot process does not start. The username is the bot's, without
    # "@": it makes the link t.me/<username>?start=<token>.
    TELEGRAM_BOT_TOKEN: str | None = None
    TELEGRAM_BOT_USERNAME: str | None = None
    # How long a link from Settings works (it works once). At most a day: the
    # browser times the link with setTimeout, which overflows past ~24.8 days.
    TELEGRAM_LINK_TOKEN_TTL_MINUTES: int = Field(default=10, gt=0, le=1440)
    # Resolve api.telegram.org as IPv4 only, for machines whose resolver
    # answers 127.0.0.2 otherwise (app/modules/telegram/network.py).
    TELEGRAM_FORCE_IPV4: bool = False

    @field_validator("DATABASE_URL")
    @classmethod
    def _async_driver(cls, v: str) -> str:
        if not v.startswith("postgresql+asyncpg://"):
            raise ValueError("must start with 'postgresql+asyncpg://'")
        return v

    @field_validator("REDIS_URL")
    @classmethod
    def _redis_scheme(cls, v: str) -> str:
        if not v.startswith(("redis://", "rediss://")):
            raise ValueError("must start with 'redis://' or 'rediss://'")
        return v

    @field_validator("TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_USERNAME", mode="before")
    @classmethod
    def _blank_is_unset(cls, v: object, info: ValidationInfo) -> object:
        # TELEGRAM_BOT_TOKEN= in .env (the template's empty line) means unset;
        # a username copied as "@name" loses the "@".
        if isinstance(v, str):
            v = v.strip()
            if info.field_name == "TELEGRAM_BOT_USERNAME":
                v = v.removeprefix("@")
            return v or None
        return v

    @property
    def telegram_enabled(self) -> bool:
        return bool(self.TELEGRAM_BOT_TOKEN and self.TELEGRAM_BOT_USERNAME)

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    try:
        return Settings()  # type: ignore[call-arg]  # values come from env/.env
    except ValidationError as exc:
        lines = [f"  - {'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors()]
        sys.exit("Invalid configuration. Fix your .env (see .env.example):\n" + "\n".join(lines))


settings = get_settings()
