import sys
from functools import lru_cache
from typing import Literal, Self

from cryptography.fernet import Fernet
from pydantic import Field, ValidationError, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

GOOGLE_REDIRECT_DEFAULT = "http://localhost:5173/settings/google-calendar/callback"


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
    # Key for credentials stored in the database (app/core/encryption.py).
    # With another key the stored ones cannot be read: users connect again.
    CREDENTIALS_ENCRYPTION_KEY: str | None = None
    # Google Calendar (#38): an OAuth client of type "Web application" from
    # Google Cloud. Without it the API says connecting is unavailable.
    GOOGLE_CLIENT_ID: str | None = None
    GOOGLE_CLIENT_SECRET: str | None = None
    # The frontend page Google sends the browser back to; the client in
    # Google Cloud must list exactly this address.
    GOOGLE_REDIRECT_URI: str = GOOGLE_REDIRECT_DEFAULT
    # Rate limits (#236, app/core/rate_limit.py), counted in Redis per window.
    # Over a limit the API answers 429 with Retry-After. If Redis is down the
    # limits are skipped, so an outage does not lock everyone out.
    RATE_LIMIT_ENABLED: bool = True
    # Login, per window. Attempts that did not end in a login (a success
    # starts these counts again): per email from one address, and per email
    # from all addresses together, against guessing spread over addresses.
    # A stranger's wrong passwords from elsewhere do not lock the owner out
    # until the second, higher limit. Then all attempts from one address.
    RATE_LIMIT_LOGIN_PER_EMAIL_AND_IP: int = Field(default=5, gt=0)
    RATE_LIMIT_LOGIN_PER_EMAIL: int = Field(default=50, gt=0)
    RATE_LIMIT_LOGIN_PER_IP: int = Field(default=30, gt=0)
    RATE_LIMIT_LOGIN_WINDOW_MINUTES: int = Field(default=15, gt=0)
    # Registration attempts from one address.
    RATE_LIMIT_REGISTER_PER_IP: int = Field(default=10, gt=0)
    RATE_LIMIT_REGISTER_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Starting to connect Google Calendar (authorize), per user.
    RATE_LIMIT_GOOGLE_PER_USER: int = Field(default=20, gt=0)
    RATE_LIMIT_GOOGLE_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Password changes (#237) per user, from any device and address: guesses
    # at the current password by whoever holds a token (a success starts the
    # count again).
    RATE_LIMIT_PASSWORD_CHANGE_PER_USER: int = Field(default=5, gt=0)
    RATE_LIMIT_PASSWORD_CHANGE_WINDOW_MINUTES: int = Field(default=15, gt=0)
    # Logs of the API, worker and bot (#230, app/core/log_config.py): one JSON
    # object per line, or readable lines. "auto" is JSON with ENV=prod and
    # text otherwise. Secrets are masked in both.
    LOG_FORMAT: Literal["auto", "json", "text"] = "auto"
    LOG_LEVEL: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"

    @field_validator("LOG_FORMAT", "LOG_LEVEL", mode="before")
    @classmethod
    def _log_case(cls, v: object, info: ValidationInfo) -> object:
        # LOG_LEVEL=info and LOG_FORMAT=JSON mean the same as the listed values.
        if isinstance(v, str):
            v = v.strip()
            return v.upper() if info.field_name == "LOG_LEVEL" else v.lower()
        return v

    @property
    def log_json(self) -> bool:
        if self.LOG_FORMAT == "auto":
            return self.ENV == "prod"
        return self.LOG_FORMAT == "json"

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

    @field_validator(
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_BOT_USERNAME",
        "CREDENTIALS_ENCRYPTION_KEY",
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        mode="before",
    )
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

    @field_validator("GOOGLE_REDIRECT_URI")
    @classmethod
    def _redirect_address(cls, v: str) -> str:
        v = v.strip() or GOOGLE_REDIRECT_DEFAULT  # GOOGLE_REDIRECT_URI= means unset
        if not v.startswith(("http://", "https://")):
            raise ValueError("must start with 'http://' or 'https://'")
        return v

    @field_validator("CREDENTIALS_ENCRYPTION_KEY")
    @classmethod
    def _fernet_key(cls, v: str | None) -> str | None:
        if v is not None:
            try:
                Fernet(v)
            except ValueError as exc:
                raise ValueError("must be a Fernet key, see .env.example") from exc
        return v

    @model_validator(mode="after")
    def _google_is_complete(self) -> Self:
        if self.GOOGLE_CLIENT_ID or self.GOOGLE_CLIENT_SECRET:
            needed = ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "CREDENTIALS_ENCRYPTION_KEY")
            missing = [name for name in needed if not getattr(self, name)]
            if missing:
                raise ValueError(
                    f"Google Calendar is half configured, missing: {', '.join(missing)}"
                )
        return self

    @property
    def google_enabled(self) -> bool:
        return bool(
            self.GOOGLE_CLIENT_ID and self.GOOGLE_CLIENT_SECRET and self.CREDENTIALS_ENCRYPTION_KEY
        )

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
        lines = [
            f"  - {'.'.join(str(p) for p in e['loc']) or 'settings'}: {e['msg']}"
            for e in exc.errors()
        ]
        sys.exit("Invalid configuration. Fix your .env (see .env.example):\n" + "\n".join(lines))


settings = get_settings()
