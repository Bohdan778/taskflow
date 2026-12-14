"""Parser for the Telegram `/add <title> [!1-!5] [date] [time]` command.

Pure module: no database, no I/O. The bot handler passes the text that follows
`/add` and the current time in the user's zone.
"""

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from app.modules.tasks.schemas import TITLE_MAX

USAGE = (
    "Usage: /add <title> [!1-!5] [today|tomorrow|DD.MM|YYYY-MM-DD] [HH:MM]. "
    "Example: /add Write report !1 tomorrow 18:00"
)
DEFAULT_PRIORITY = 3

_PRIORITY_SHAPE = re.compile(r"!\d+")
_DAY_MONTH_SHAPE = re.compile(r"(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?")
_ISO_DATE_SHAPE = re.compile(r"(\d{4})-(\d{2})-(\d{2})")
_TIME_SHAPE = re.compile(r"(\d{1,2}):(\d{2})")
_TODAY_WORDS = {"today", "сьогодні"}
_TOMORROW_WORDS = {"tomorrow", "завтра"}


class AddCommandError(ValueError):
    """The /add arguments cannot be used; str() is the reply for the user."""


@dataclass(frozen=True)
class NewTask:
    title: str
    priority: int
    due_at: datetime | None


def _bad_value(token: str) -> AddCommandError:
    return AddCommandError(f'Can\'t read the date or time "{token}". {USAGE}')


def _parse_date(token: str, today: date) -> date | None:
    """Return the date for a date-shaped token, None if the token is not date-shaped.

    Raises AddCommandError when the token looks like a date but is not a real one.
    """
    word = token.lower()
    if word in _TODAY_WORDS:
        return today
    if word in _TOMORROW_WORDS:
        return today + timedelta(days=1)

    if match := _ISO_DATE_SHAPE.fullmatch(token):
        year, month, day = (int(part) for part in match.groups())
        try:
            return date(year, month, day)
        except ValueError:
            raise _bad_value(token) from None

    if match := _DAY_MONTH_SHAPE.fullmatch(token):
        day, month = int(match[1]), int(match[2])
        if match[3] is not None:
            try:
                return date(int(match[3]), month, day)
            except ValueError:
                raise _bad_value(token) from None
        # No year: this year, or next year when the date has already passed.
        for year in (today.year, today.year + 1):
            try:
                candidate = date(year, month, day)
            except ValueError:
                continue
            if candidate >= today:
                return candidate
        raise _bad_value(token)

    return None


def _is_date_shaped(token: str) -> bool:
    return (
        token.lower() in _TODAY_WORDS | _TOMORROW_WORDS
        or _ISO_DATE_SHAPE.fullmatch(token) is not None
        or _DAY_MONTH_SHAPE.fullmatch(token) is not None
    )


def _parse_time(token: str) -> tuple[int, int] | None:
    match = _TIME_SHAPE.fullmatch(token)
    if match is None:
        return None
    hour, minute = int(match[1]), int(match[2])
    if hour > 23 or minute > 59:
        raise _bad_value(token)
    return hour, minute


def parse_add(text: str, now: datetime) -> NewTask:
    """Parse the arguments of `/add`; `now` is timezone-aware, in the user's zone."""
    new = parse_tokens(text, now)
    if not new.title:
        raise AddCommandError(USAGE)
    if len(new.title) > TITLE_MAX:
        raise AddCommandError(f"The title is too long: at most {TITLE_MAX} characters.")
    return new


def parse_tokens(text: str, now: datetime) -> NewTask:
    """The priority, date and time at the end of `text`, and the title before
    them, which may be empty or too long. Raises AddCommandError for a token
    shaped like a priority, date or time that is not a real one."""
    tokens = text.split()
    priority: int | None = None
    due_date: date | None = None
    due_time: tuple[int, int] | None = None
    have_date = False
    have_time = False

    while tokens:
        token = tokens[-1]
        if _PRIORITY_SHAPE.fullmatch(token):
            if priority is not None:
                break
            value = int(token[1:])
            if not 1 <= value <= 5:
                raise AddCommandError(f"Priority must be 1-5, for example !1. {USAGE}")
            priority = value
        elif _is_date_shaped(token):
            if have_date:
                break
            due_date = _parse_date(token, now.date())
            have_date = True
        elif _TIME_SHAPE.fullmatch(token):
            if have_time:
                break
            due_time = _parse_time(token)
            have_time = True
        else:
            break
        tokens.pop()

    title = " ".join(tokens)

    due_at: datetime | None = None
    if due_date is not None or due_time is not None:
        hour, minute = due_time if due_time is not None else (23, 59)
        day = due_date if due_date is not None else now.date()
        due_at = datetime(day.year, day.month, day.day, hour, minute, tzinfo=now.tzinfo)

    return NewTask(
        title=title,
        priority=priority if priority is not None else DEFAULT_PRIORITY,
        due_at=due_at,
    )
