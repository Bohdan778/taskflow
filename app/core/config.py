import ipaddress
import re
import sys
from email.utils import parseaddr
from functools import lru_cache
from typing import Literal, Self
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from pydantic import Field, ValidationError, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

CORS_ORIGINS_DEFAULT = "http://localhost:5173"
GOOGLE_REDIRECT_PATH = "/settings/google-calendar/callback"
GOOGLE_REDIRECT_DEFAULT = "http://localhost:5173" + GOOGLE_REDIRECT_PATH
# The page Google sends the browser back to after signing in with Google
# (#209): an address of its own, not the calendar's.
GOOGLE_LOGIN_REDIRECT_PATH = "/login/google/callback"
CLOUDFLARE_AI_MODEL_DEFAULT = "@cf/google/gemma-4-26b-a4b-it"
# Where the links in emails lead (#208) without DOMAIN: the Vite dev server.
APP_URL_DEFAULT = "http://localhost:5173"
# ENV=prod (#231): SECRET_KEY at least this long, the length of
# secrets.token_urlsafe(32), 32 random bytes (#328; token_urlsafe(48), as in
# .env.example, gives 64), and none of the placeholders in this repository
# (.env.example, docker-compose.yml, CI, tests) contain these.
PROD_SECRET_KEY_MIN_LENGTH = 43
SECRET_KEY_PLACEHOLDER_MARKERS = ("change-me", "not-for-production")
# A host name, optionally with a port: taskflow.example.com, 1.2.3.4.sslip.io:8443
_DOMAIN_PATTERN = re.compile(r"[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?")


def _is_local_host(host: str | None) -> bool:
    """localhost, *.localhost and loopback or unspecified addresses."""
    if not host:
        return False
    host = host.strip("[]").lower()
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_unspecified


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return True


def _derived_addresses(domain: str | None) -> tuple[str, str]:
    """CORS_ORIGINS and GOOGLE_REDIRECT_URI when they are not set."""
    if domain:
        return f"https://{domain}", f"https://{domain}{GOOGLE_REDIRECT_PATH}"
    return CORS_ORIGINS_DEFAULT, GOOGLE_REDIRECT_DEFAULT


def _derived_login_redirect(domain: str | None) -> str:
    """GOOGLE_LOGIN_REDIRECT_URI when it is not set (#209)."""
    return f"{_derived_app_url(domain)}{GOOGLE_LOGIN_REDIRECT_PATH}"


def _derived_app_url(domain: str | None) -> str:
    """APP_URL when it is not set (#208)."""
    return f"https://{domain}" if domain else APP_URL_DEFAULT


def _origin_of(url: str) -> str:
    """The origin of an address: scheme and host, and the port if any."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}".lower()


def _origin_is_local(origin: str) -> bool:
    try:
        return _is_local_host(urlsplit(origin).hostname)
    except ValueError:  # an unparsable origin, such as an unclosed "[::1"
        return "localhost" in origin.lower()


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        # An error at start goes to the log: without the values, secrets among them.
        hide_input_in_errors=True,
    )

    # ENV=prod refuses to start on a placeholder SECRET_KEY, local or "*" CORS
    # origins, no CREDENTIALS_ENCRYPTION_KEY or no DOMAIN (#231, _prod_checks).
    ENV: Literal["dev", "test", "prod"] = "dev"
    # The site's host name, without https:// (#231): taskflow.example.com.
    # CORS_ORIGINS and GOOGLE_REDIRECT_URI follow from it unless set
    # themselves. Required with ENV=prod.
    DOMAIN: str | None = None
    DATABASE_URL: str
    SECRET_KEY: str = Field(min_length=16)
    # JWT signing (#241): only HMAC algorithms, which SECRET_KEY can sign
    # with; any other value fails at start, not at the first login.
    ALGORITHM: Literal["HS256", "HS384", "HS512"] = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = Field(default=30, gt=0)
    # Comma-separated list in .env: CORS_ORIGINS=http://localhost:5173,http://localhost:3000
    # Unset: https://DOMAIN, or http://localhost:5173 without DOMAIN.
    CORS_ORIGINS: str = ""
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
    # How long the Mini App's initData signs in after Telegram made it (#204).
    # It is a bearer credential: a copy that leaked works until this old.
    TELEGRAM_INIT_DATA_MAX_AGE_MINUTES: int = Field(default=60, gt=0, le=1440)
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
    # Google Cloud must list exactly this address. Unset: that page on
    # https://DOMAIN, or on http://localhost:5173 without DOMAIN.
    GOOGLE_REDIRECT_URI: str = ""
    # Signing in with Google (#209) uses the same client, which must also
    # list this address, the page Google returns to after the sign-in.
    # Unset: /login/google/callback on https://DOMAIN, or on
    # http://localhost:5173 without DOMAIN.
    GOOGLE_LOGIN_REDIRECT_URI: str = ""
    # The assistant without a key of the user's own (#422): this server's free
    # Cloudflare Workers AI account. The token needs Workers AI Read and Edit
    # only. Both or neither; without them the assistant answers only users who
    # saved a key of their own (#33). The model must be able to call tools.
    CLOUDFLARE_ACCOUNT_ID: str | None = None
    CLOUDFLARE_AI_TOKEN: str | None = None
    CLOUDFLARE_AI_MODEL: str = CLOUDFLARE_AI_MODEL_DEFAULT
    # Limits of that free account (#37), counted in the database
    # (ai_usage_log) per UTC day, as Cloudflare counts its 10,000 free
    # Neurons. Questions a user may ask it, and Neurons the whole site may
    # spend, below Cloudflare's limit: estimates run low, and each running
    # question holds AI_NEURONS_PER_QUESTION until it ends. Questions with a
    # user's own key are not held by these, only recorded.
    AI_FREE_QUESTIONS_PER_DAY: int = Field(default=5, ge=0)
    AI_FREE_NEURONS_PER_DAY: int = Field(default=8000, ge=0)
    AI_NEURONS_PER_QUESTION: int = Field(default=100, gt=0)
    # Days the record of questions is kept (#37); the account takes its rows
    # along when it is deleted.
    AI_USAGE_RETENTION_DAYS: int = Field(default=90, gt=0)
    # Passkeys (#211, WebAuthn). The origin is the address of the site that
    # asks for a passkey, scheme and host (and port); the browser signs it
    # into every answer, and an answer made on another site is refused.
    # Unset: the origin of APP_URL. The relying party id is the domain a
    # passkey belongs to: the origin's host, or a domain it is under. A
    # passkey added for one id works only on sites of that id. Unset: the
    # origin's host. Browsers allow passkeys only on https, and on
    # http://localhost for development.
    WEBAUTHN_ORIGIN: str = ""
    WEBAUTHN_RP_ID: str = ""
    # Rate limits (#236, app/core/rate_limit.py), counted in Redis per window.
    # Over a limit the API answers 429 with Retry-After. If Redis is down the
    # limits are skipped, so an outage does not lock everyone out.
    RATE_LIMIT_ENABLED: bool = True
    # Login, per window. Attempts that did not end in a login, per email from
    # one address (a success there starts the count again), and per email
    # from all addresses together, against guessing spread over addresses.
    # A stranger's wrong passwords from elsewhere do not lock the owner out:
    # the second limit does not apply from an address the email logged in
    # from within RATE_LIMIT_LOGIN_KNOWN_DAYS (#328). Then all attempts from
    # one address.
    RATE_LIMIT_LOGIN_PER_EMAIL_AND_IP: int = Field(default=5, gt=0)
    RATE_LIMIT_LOGIN_PER_EMAIL: int = Field(default=50, gt=0)
    RATE_LIMIT_LOGIN_PER_IP: int = Field(default=30, gt=0)
    RATE_LIMIT_LOGIN_WINDOW_MINUTES: int = Field(default=15, gt=0)
    RATE_LIMIT_LOGIN_KNOWN_DAYS: int = Field(default=30, gt=0)
    # Registration attempts from one address.
    RATE_LIMIT_REGISTER_PER_IP: int = Field(default=10, gt=0)
    RATE_LIMIT_REGISTER_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Starting to connect Google Calendar (authorize), per user.
    RATE_LIMIT_GOOGLE_PER_USER: int = Field(default=20, gt=0)
    RATE_LIMIT_GOOGLE_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Saving an AI provider key (#33) per user: each save asks the provider
    # whether the key works, so a token must not make this server test keys
    # in bulk.
    RATE_LIMIT_AI_KEY_PER_USER: int = Field(default=10, gt=0)
    RATE_LIMIT_AI_KEY_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Questions to the assistant per user (#37), with either key: each asks a
    # model, so a token must not make the server ask it in bulk.
    RATE_LIMIT_AI_CHAT_PER_USER: int = Field(default=20, gt=0)
    RATE_LIMIT_AI_CHAT_WINDOW_MINUTES: int = Field(default=10, gt=0)
    # Password changes (#237) per user, from any device and address: guesses
    # at the current password by whoever holds a token (a success starts the
    # count again).
    RATE_LIMIT_PASSWORD_CHANGE_PER_USER: int = Field(default=5, gt=0)
    RATE_LIMIT_PASSWORD_CHANGE_WINDOW_MINUTES: int = Field(default=15, gt=0)
    # File uploads to tasks (#241) per user: each upload holds up to 10 MB
    # in the API's memory, and the files go into the database.
    RATE_LIMIT_UPLOAD_PER_USER: int = Field(default=100, gt=0)
    RATE_LIMIT_UPLOAD_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Emails asked for (#208): Send again of the confirmation per user, and
    # Forgot password per email and per client address. Every request counts,
    # sent or not, so the limit does not tell whether an account exists.
    RATE_LIMIT_VERIFY_RESEND_PER_USER: int = Field(default=3, gt=0)
    # And per day: whoever registered a stranger's address cannot mail them
    # every hour, for good.
    RATE_LIMIT_VERIFY_RESEND_PER_USER_PER_DAY: int = Field(default=10, gt=0)
    RATE_LIMIT_PASSWORD_RESET_PER_EMAIL: int = Field(default=3, gt=0)
    RATE_LIMIT_PASSWORD_RESET_PER_IP: int = Field(default=20, gt=0)
    RATE_LIMIT_MAIL_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Passkeys (#211): ceremonies started per client address, in the login
    # window. The login page starts one each time it opens, so the browser
    # can offer a passkey in the email field; finishing a sign-in counts
    # against RATE_LIMIT_LOGIN_PER_IP too. And passkeys added per user.
    RATE_LIMIT_PASSKEY_START_PER_IP: int = Field(default=60, gt=0)
    RATE_LIMIT_PASSKEY_REGISTER_PER_USER: int = Field(default=20, gt=0)
    RATE_LIMIT_PASSKEY_REGISTER_WINDOW_MINUTES: int = Field(default=60, gt=0)
    # Codes of the authenticator app typed in Settings (#210), per user, in
    # the password-change window. The second step of a login has limits of
    # its own, kept in the database (app/modules/mfa/service.py).
    RATE_LIMIT_MFA_CODE_PER_USER: int = Field(default=10, gt=0)
    # All the files attached to one user's tasks together, in bytes (#241):
    # 20 files of 10 MB per task with no cap on tasks would let one account
    # fill the database disk and every backup with it.
    ATTACHMENTS_MAX_BYTES_PER_USER: int = Field(default=500 * 1024 * 1024, gt=0)
    # How many tasks (archived ones too), schedule events and habits one user
    # may have (#329): without a cap one account could fill the database and
    # make every list of theirs slow. Far above what a person keeps.
    TASKS_MAX_PER_USER: int = Field(default=10_000, gt=0)
    EVENTS_MAX_PER_USER: int = Field(default=10_000, gt=0)
    HABITS_MAX_PER_USER: int = Field(default=200, gt=0)
    # New passwords are looked up in Pwned Passwords (#207,
    # app/modules/auth/passwords.py) by k-anonymity: only the first 5
    # characters of the password's SHA-1 leave the server. If the service
    # does not answer within the timeout, the password is not held up.
    PWNED_PASSWORDS_ENABLED: bool = True
    PWNED_PASSWORDS_TIMEOUT_SECONDS: float = Field(default=3, gt=0, le=30)
    # Emails (#208, app/modules/mail): confirming the address and resetting a
    # forgotten password. The worker sends them over SMTP; without SMTP_HOST
    # nothing is sent and the worker says so at start. SMTP_SECURITY:
    # starttls (port 587), ssl (465), or none, for a local test server such
    # as Mailpit (docker-compose.yml) only. Production also needs a domain
    # with SPF, DKIM and DMARC for MAIL_FROM (#244).
    SMTP_HOST: str | None = None
    SMTP_PORT: int = Field(default=587, ge=1, le=65535)
    SMTP_USERNAME: str | None = None
    SMTP_PASSWORD: str | None = None
    SMTP_SECURITY: Literal["starttls", "ssl", "none"] = "starttls"
    # Per SMTP step (connect, STARTTLS, login, send). Capped so the steps
    # together stay under the notifications' SEND_TIMEOUT (60 s): a send cut
    # off by that counts as possibly gone out and is not retried.
    SMTP_TIMEOUT_SECONDS: float = Field(default=10, gt=0, le=15)
    # Unset: TaskFlow <noreply@DOMAIN>, or noreply@localhost without DOMAIN.
    MAIL_FROM: str = ""
    # The address of the site the links in emails open. Unset: https://DOMAIN,
    # or http://localhost:5173 without DOMAIN.
    APP_URL: str = ""
    # How long the link in an email works. A newer link of the same kind
    # replaces the older one, and a link works once.
    EMAIL_VERIFY_TOKEN_TTL_HOURS: int = Field(default=24, gt=0, le=168)
    PASSWORD_RESET_TOKEN_TTL_MINUTES: int = Field(default=60, ge=10, le=120)
    # Logs of the API, worker and bot (#230, app/core/log_config.py): one JSON
    # object per line, or readable lines. "auto" is JSON with ENV=prod and
    # text otherwise. Secrets are masked in both.
    LOG_FORMAT: Literal["auto", "json", "text"] = "auto"
    LOG_LEVEL: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    # Threads hashing passwords at once (app/core/security.py). Unset: the
    # cores this process may use / Argon2's parallelism. Set it when a CPU
    # quota (docker --cpus, compose cpus limits) caps the container, which
    # the process cannot see (review of #273).
    PASSWORD_HASH_WORKERS: int | None = Field(default=None, gt=0)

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
        "DOMAIN",
        "PASSWORD_HASH_WORKERS",
        "SMTP_HOST",
        "SMTP_USERNAME",
        "SMTP_PASSWORD",
        "CLOUDFLARE_ACCOUNT_ID",
        "CLOUDFLARE_AI_TOKEN",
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

    @field_validator("CLOUDFLARE_ACCOUNT_ID")
    @classmethod
    def _cloudflare_account(cls, v: str | None) -> str | None:
        if v is not None and not re.fullmatch(r"[0-9a-f]{32}", v):
            raise ValueError("must be the account's id, 32 hexadecimal characters")
        return v

    @field_validator("CLOUDFLARE_AI_MODEL")
    @classmethod
    def _cloudflare_model(cls, v: str) -> str:
        return v.strip() or CLOUDFLARE_AI_MODEL_DEFAULT  # CLOUDFLARE_AI_MODEL= means unset

    @model_validator(mode="after")
    def _cloudflare_whole(self) -> Self:
        if self.CLOUDFLARE_AI_TOKEN and not self.CLOUDFLARE_ACCOUNT_ID:
            raise ValueError("CLOUDFLARE_ACCOUNT_ID is missing: CLOUDFLARE_AI_TOKEN needs it")
        if self.CLOUDFLARE_ACCOUNT_ID and not self.CLOUDFLARE_AI_TOKEN:
            raise ValueError("CLOUDFLARE_AI_TOKEN is missing: CLOUDFLARE_ACCOUNT_ID needs it")
        return self

    @field_validator("DOMAIN")
    @classmethod
    def _domain_is_a_host(cls, v: str | None) -> str | None:
        if v is not None:
            v = v.lower()
            if not _DOMAIN_PATTERN.fullmatch(v):
                raise ValueError("must be a host name only, like taskflow.example.com")
            _, colon, port = v.partition(":")
            if colon and not 1 <= int(port) <= 65535:
                raise ValueError("port must be from 1 to 65535")
        return v

    @field_validator("CORS_ORIGINS")
    @classmethod
    def _cors_strip(cls, v: str) -> str:
        return v.strip()  # CORS_ORIGINS= means unset

    @field_validator("GOOGLE_REDIRECT_URI", "GOOGLE_LOGIN_REDIRECT_URI")
    @classmethod
    def _redirect_address(cls, v: str) -> str:
        v = v.strip()  # GOOGLE_REDIRECT_URI= means unset
        if v and not v.startswith(("http://", "https://")):
            raise ValueError("must start with 'http://' or 'https://'")
        return v

    @field_validator("APP_URL")
    @classmethod
    def _app_url(cls, v: str) -> str:
        v = v.strip().rstrip("/")  # APP_URL= means unset
        if v and not v.startswith(("http://", "https://")):
            raise ValueError("must start with 'http://' or 'https://'")
        return v

    @field_validator("WEBAUTHN_ORIGIN")
    @classmethod
    def _webauthn_origin(cls, v: str) -> str:
        v = v.strip()  # WEBAUTHN_ORIGIN= means unset
        if not v:
            return v
        parts = urlsplit(v)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("must be an origin, like https://taskflow.example.com")
        if parts.path.strip("/") or parts.query or parts.fragment or parts.username:
            raise ValueError("must be an origin only: scheme, host and port, no path")
        return _origin_of(v)

    @field_validator("WEBAUTHN_RP_ID")
    @classmethod
    def _webauthn_rp_id(cls, v: str) -> str:
        v = v.strip().lower()  # WEBAUTHN_RP_ID= means unset
        if v and (":" in v or not _DOMAIN_PATTERN.fullmatch(v)):
            raise ValueError("must be a domain without a port, like taskflow.example.com")
        # Browsers refuse an IP address as the relying party id. One derived
        # from APP_URL on 127.0.0.1 is let through: the app starts, and only
        # passkeys do not work there (README, "Passkeys").
        if v and _is_ip(v):
            raise ValueError("must be a domain, not an IP address: browsers refuse that")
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
    def _addresses_from_domain(self) -> Self:
        cors, redirect = _derived_addresses(self.DOMAIN)
        self.CORS_ORIGINS = self.CORS_ORIGINS or cors
        self.GOOGLE_REDIRECT_URI = self.GOOGLE_REDIRECT_URI or redirect
        self.GOOGLE_LOGIN_REDIRECT_URI = self.GOOGLE_LOGIN_REDIRECT_URI or _derived_login_redirect(
            self.DOMAIN
        )
        self.APP_URL = self.APP_URL or _derived_app_url(self.DOMAIN)
        self.WEBAUTHN_ORIGIN = self.WEBAUTHN_ORIGIN or _origin_of(self.APP_URL)
        origin_host = (urlsplit(self.WEBAUTHN_ORIGIN).hostname or "").lower()
        self.WEBAUTHN_RP_ID = self.WEBAUTHN_RP_ID or origin_host
        if not (
            origin_host == self.WEBAUTHN_RP_ID or origin_host.endswith("." + self.WEBAUTHN_RP_ID)
        ):
            raise ValueError(
                "WEBAUTHN_RP_ID must be the host of WEBAUTHN_ORIGIN or a domain it is under"
            )
        host = self.DOMAIN.partition(":")[0] if self.DOMAIN else "localhost"
        self.MAIL_FROM = self.MAIL_FROM.strip() or f"TaskFlow <noreply@{host}>"
        _, address = parseaddr(self.MAIL_FROM)
        local, at, domain = address.rpartition("@")
        if not (local and at and domain) or "\r" in self.MAIL_FROM or "\n" in self.MAIL_FROM:
            raise ValueError("MAIL_FROM must be an address, like TaskFlow <noreply@example.com>")
        return self

    @model_validator(mode="after")
    def _prod_checks(self) -> Self:
        if self.ENV != "prod":
            return self
        problems = []
        key = self.SECRET_KEY.lower()
        if any(marker in key for marker in SECRET_KEY_PLACEHOLDER_MARKERS):
            problems.append("SECRET_KEY is a placeholder, generate one (see .env.example)")
        elif len(self.SECRET_KEY) < PROD_SECRET_KEY_MIN_LENGTH:
            problems.append(f"SECRET_KEY must be at least {PROD_SECRET_KEY_MIN_LENGTH} characters")
        domain_ok = False
        if not self.DOMAIN:
            problems.append("DOMAIN is required, like taskflow.example.com")
        elif _is_local_host(self.DOMAIN.rsplit(":", 1)[0]):
            problems.append("DOMAIN must not be a local address")
        else:
            domain_ok = True
        # Addresses derived from a missing or local DOMAIN are local too: the
        # DOMAIN problem alone names that cause. Ones set by hand are checked.
        cors, redirect = _derived_addresses(self.DOMAIN)
        origins = self.cors_origins_list
        if "*" in origins:
            problems.append("CORS_ORIGINS must not contain '*'")
        if any(not o.startswith(("http://", "https://")) for o in origins if o != "*"):
            # A browser always sends the scheme: such an entry never matches.
            problems.append("CORS_ORIGINS entries must start with http:// or https://")
        if (domain_ok or self.CORS_ORIGINS != cors) and any(
            _origin_is_local(o) for o in origins if o != "*"
        ):
            problems.append("CORS_ORIGINS must not contain localhost or a loopback address")
        if (domain_ok or self.GOOGLE_REDIRECT_URI != redirect) and _origin_is_local(
            self.GOOGLE_REDIRECT_URI
        ):
            problems.append("GOOGLE_REDIRECT_URI must not point to localhost")
        # Plain http:// for a public address (#241): the site is served only
        # over https, so such an entry is a typo that would let a page on
        # http:// call the API, or send Google's code over plain http.
        if any(o.startswith("http://") and not _origin_is_local(o) for o in origins):
            problems.append("CORS_ORIGINS entries must use https://")
        if self.GOOGLE_REDIRECT_URI.startswith("http://") and not _origin_is_local(
            self.GOOGLE_REDIRECT_URI
        ):
            problems.append("GOOGLE_REDIRECT_URI must use https://")
        login_redirect = self.GOOGLE_LOGIN_REDIRECT_URI
        if (
            domain_ok or login_redirect != _derived_login_redirect(self.DOMAIN)
        ) and _origin_is_local(login_redirect):
            problems.append("GOOGLE_LOGIN_REDIRECT_URI must not point to localhost")
        if login_redirect.startswith("http://") and not _origin_is_local(login_redirect):
            problems.append("GOOGLE_LOGIN_REDIRECT_URI must use https://")
        if (domain_ok or self.APP_URL != _derived_app_url(self.DOMAIN)) and _origin_is_local(
            self.APP_URL
        ):
            problems.append("APP_URL must not point to localhost")
        if self.APP_URL.startswith("http://") and not _origin_is_local(self.APP_URL):
            problems.append("APP_URL must use https://")
        if (
            domain_ok or self.WEBAUTHN_ORIGIN != _origin_of(_derived_app_url(self.DOMAIN))
        ) and _origin_is_local(self.WEBAUTHN_ORIGIN):
            problems.append("WEBAUTHN_ORIGIN must not point to localhost")
        if self.WEBAUTHN_ORIGIN.startswith("http://") and not _origin_is_local(
            self.WEBAUTHN_ORIGIN
        ):
            problems.append("WEBAUTHN_ORIGIN must use https://")
        if self.SMTP_HOST and self.SMTP_SECURITY == "none":
            # The password and every link would cross the network in plain text.
            problems.append("SMTP_SECURITY=none is for a local test server only")
        if not self.CREDENTIALS_ENCRYPTION_KEY:
            problems.append("CREDENTIALS_ENCRYPTION_KEY is required (see .env.example)")
        if problems:
            raise ValueError("ENV=prod refuses to start: " + "; ".join(problems))
        return self

    @model_validator(mode="after")
    def _google_is_complete(self) -> Self:
        if self.GOOGLE_CLIENT_ID or self.GOOGLE_CLIENT_SECRET:
            needed = ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "CREDENTIALS_ENCRYPTION_KEY")
            missing = [name for name in needed if not getattr(self, name)]
            if missing:
                raise ValueError(f"Google is half configured, missing: {', '.join(missing)}")
        return self

    @property
    def google_enabled(self) -> bool:
        return bool(
            self.GOOGLE_CLIENT_ID and self.GOOGLE_CLIENT_SECRET and self.CREDENTIALS_ENCRYPTION_KEY
        )

    @property
    def mail_enabled(self) -> bool:
        return self.SMTP_HOST is not None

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
