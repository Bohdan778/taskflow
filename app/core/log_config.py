"""Logs of the API, the worker and the bot (#230).

One place sets them up: configure_logging(), called by app/main.py, by the
worker's setup_logging signal and by app/bot.py. Settings choose the format
(LOG_FORMAT: one JSON object per line in prod, readable lines in dev) and
the level (LOG_LEVEL).

Every record carries the time in UTC, the level, the logger (module), the
request id and the user id when there is one (request_context), and the
message. Both formats mask secrets before anything is written, whoever
logged them: passwords, tokens, keys, Authorization headers, OAuth codes in
query strings, JWTs, Telegram bot tokens and the parameters SQLAlchemy puts
in its errors (they may hold a password hash or an email). The masking is a
safety net, not a licence: code still logs ids, not bodies.
"""

import json
import logging
import re
import sys
import threading
import traceback
from datetime import UTC, datetime
from types import TracebackType
from typing import Any

from app.core.config import Settings, settings
from app.core.request_context import request_id_var, user_id_var

MASK = "[REDACTED]"

# Words that make a name a secret's, as a key of an extra field, a query
# parameter, or "name=value" / "name": "value" in a message. A name holding
# one anywhere counts: client_secret, GOOGLE_CLIENT_SECRET, csrf_token,
# encrypted_refresh_token, X-Api-Key, new_password.
SECRET_WORDS = (
    "password",
    "passwd",
    "secret",
    "token",
    "api_key",
    "api-key",
    "apikey",
    "authorization",
    "cookie",
    "credential",
    "encryption_key",
)
# Names that hold one of the words but no secret.
NOT_SECRET_NAMES = frozenset({"token_version", "token_type"})
# Only as query parameters: an OAuth code or state in a callback address.
SECRET_QUERY_PARAMETERS = ("code", "state")

_words = "|".join(re.escape(w) for w in sorted(SECRET_WORDS, key=len, reverse=True))
# Bounded, so a long run of letters (a request path is the client's) costs
# linear time, not quadratic.
_name = rf"[A-Za-z0-9_.-]{{0,40}}?(?:{_words})[A-Za-z0-9_-]{{0,40}}"
_query_names = "|".join(re.escape(n) for n in SECRET_QUERY_PARAMETERS)


def is_secret_name(name: str) -> bool:
    name = name.lower()
    return name not in NOT_SECRET_NAMES and re.search(_words, name) is not None


def _mask_named(match: re.Match[str]) -> str:
    if not is_secret_name(match["name"]):
        return match[0]
    return f"{match['before']}{MASK}"


_PATTERNS: tuple[tuple[re.Pattern[str], Any], ...] = (
    # Authorization: Bearer <token> or Basic <credentials>; a bearer token
    # anywhere.
    (
        re.compile(
            r"(authorization[\"']?\s*[:=]\s*[\"']?)(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+",
            re.IGNORECASE,
        ),
        rf"\1{MASK}",
    ),
    (re.compile(r"\b(Bearer)\s+[A-Za-z0-9._~+/=-]+", re.IGNORECASE), rf"\1 {MASK}"),
    # A JWT anywhere: three base64url parts, the first a JSON header.
    (re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+"), MASK),
    # A Telegram bot token, e.g. in an api.telegram.org/bot<token>/... address.
    (re.compile(r"(?<!\d)\d{6,12}:[A-Za-z0-9_-]{30,}"), MASK),
    # An Anthropic API key (#33) anywhere, such as a user's own (BYOK).
    (re.compile(r"\bsk-ant-[A-Za-z0-9_-]{8,}"), MASK),
    # The password in an address: postgresql+asyncpg://user:pw@db, redis://:pw@host
    (re.compile(r"(://[^/\s:@]*:)[^@\s/]+@"), rf"\1{MASK}@"),
    # ?code=...&refresh_token=... in an address.
    (
        re.compile(rf"([?&](?:{_query_names}|{_name})=)[^&#\s\"']*", re.IGNORECASE),
        rf"\1{MASK}",
    ),
    # "password": "x", 'token': 'x', password=x, secret: x, and the same in
    # JSON that was escaped into a string ({\"password\": \"x\"}).
    (
        re.compile(
            rf"(?P<before>(?<![A-Za-z0-9_.-])\\?[\"']?(?P<name>{_name})\\?[\"']?\s*[:=]\s*)"
            # Not a value masked above already.
            rf"(?!{re.escape(MASK)})"
            r"(?:\\\"(?:(?!\\\").)*\\\"|\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|[^\s,;&}\])\"'\\]+)",
            re.IGNORECASE,
        ),
        _mask_named,
    ),
    # An Argon2 password hash.
    (re.compile(r"\$argon2(?:id|i|d)\$[^\s'\")\]]+"), MASK),
    # SQLAlchemy errors give the statement's parameters, to the end of the line.
    (re.compile(r"\[parameters: [^\n]*"), f"[parameters: {MASK}]"),
)


def redact(text: str) -> str:
    """The text with every secret it shows replaced by MASK."""
    for pattern, replacement in _PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def _redact_value(key: str, value: Any) -> Any:
    if is_secret_name(key):
        return MASK
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, bool | int | float) or value is None:
        return value
    if isinstance(value, dict):
        return {str(k): _redact_value(str(k), v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [_redact_value(key, v) for v in value]
    return redact(repr(value))


# Attributes every LogRecord has; the rest came in through extra=.
_RECORD_ATTRS = frozenset(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {
    "message",
    "asctime",
    "taskName",
    "request_id",
    "user_id",
    "context",  # TextFormatter's
    # Copies of what the message already says: uvicorn's message with ANSI
    # colours, Celery's task context (arguments and result reprs).
    "color_message",
    "data",
}


class ContextFilter(logging.Filter):
    """Puts the request id and the user id of the current request (or the
    worker's task) on the record, None outside one."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.__dict__["request_id"] = request_id_var.get()
        record.__dict__["user_id"] = user_id_var.get()
        return True


def _message(record: logging.LogRecord) -> str:
    try:
        return record.getMessage()
    except Exception:  # a bad format string must not lose the record
        return f"{record.msg!r} {record.args!r}"


def _exception(record: logging.LogRecord) -> str | None:
    if record.exc_info and record.exc_info[0] is not None:
        return "".join(traceback.format_exception(*record.exc_info)).rstrip()
    if record.exc_text:
        return record.exc_text
    return None


class JsonFormatter(logging.Formatter):
    """One JSON object per line: time (UTC), level, logger, message,
    request_id, user_id, then exception and stack when present, then any
    extra fields. Every string is masked."""

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "time": datetime.fromtimestamp(record.created, UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": redact(_message(record)),
            "request_id": getattr(record, "request_id", None),
            "user_id": getattr(record, "user_id", None),
        }
        exception = _exception(record)
        if exception:
            entry["exception"] = redact(exception)
        if record.stack_info:
            entry["stack"] = redact(record.stack_info)
        for key, value in vars(record).items():
            if key not in _RECORD_ATTRS and key not in entry:
                entry[key] = _redact_value(key, value)
        return json.dumps(entry, ensure_ascii=False, default=str)


class TextFormatter(logging.Formatter):
    """Readable lines for dev: local time, level, logger, the request id in
    brackets when there is one, the message; then the traceback. Masked like
    the JSON."""

    def __init__(self) -> None:
        super().__init__("%(asctime)s %(levelname)-8s %(name)s%(context)s: %(message)s")

    def format(self, record: logging.LogRecord) -> str:
        parts = []
        request_id = getattr(record, "request_id", None)
        user_id = getattr(record, "user_id", None)
        if request_id:
            parts.append(f"req={request_id}")
        if user_id is not None:
            parts.append(f"user={user_id}")
        record.__dict__["context"] = f" [{' '.join(parts)}]" if parts else ""
        return redact(super().format(record))


# Loggers that come with handlers of their own: they go through the root's
# handler instead, so their lines are formatted and masked the same way.
_HANDED_OVER = ("uvicorn", "uvicorn.error", "uvicorn.access", "celery", "aiogram")
# At DEBUG the Anthropic SDK logs whole requests: what the user asked and
# what the assistant read about them (#422). Never below INFO.
_NOT_BELOW_INFO = ("anthropic",)


def _log_uncaught(
    kind: type[BaseException], error: BaseException, tb: TracebackType | None
) -> None:
    """Crash tracebacks go through logging, so they are masked like the rest."""
    if issubclass(kind, KeyboardInterrupt):
        sys.__excepthook__(kind, error, tb)
        return
    logging.getLogger("taskflow").critical("Uncaught exception", exc_info=(kind, error, tb))


def _log_uncaught_in_thread(args: threading.ExceptHookArgs) -> None:
    if args.exc_value is None:
        return
    _log_uncaught(args.exc_type, args.exc_value, args.exc_traceback)


def configure_logging(config: Settings = settings) -> None:
    """Send every log to stderr in the configured format and level. Safe to
    call again: it replaces the handler it installed before."""
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(JsonFormatter() if config.log_json else TextFormatter())
    handler.addFilter(ContextFilter())
    handler._taskflow = True  # type: ignore[attr-defined]

    root = logging.getLogger()
    for old in [h for h in root.handlers if getattr(h, "_taskflow", False)]:
        root.removeHandler(old)
        old.close()
    root.addHandler(handler)
    root.setLevel(config.LOG_LEVEL)

    for name in _HANDED_OVER:
        logger = logging.getLogger(name)
        if name == "uvicorn.access" and not logger.handlers and not logger.propagate:
            continue  # uvicorn --no-access-log: stays off
        logger.handlers.clear()
        logger.propagate = True
        # Their level comes from LOG_LEVEL, not from the one uvicorn set.
        logger.setLevel(logging.NOTSET)
    for name in _NOT_BELOW_INFO:
        logging.getLogger(name).setLevel(max(root.level, logging.INFO))

    # Warnings and crashes otherwise print straight to stderr, unmasked.
    logging.captureWarnings(True)
    sys.excepthook = _log_uncaught
    threading.excepthook = _log_uncaught_in_thread
