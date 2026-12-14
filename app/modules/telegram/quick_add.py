"""Quick add (#203): a plain or forwarded message as a task draft.

Pure module: no database, no I/O. The first line is read like the arguments
of /add (priority, date and time at its end); the other lines are the
description."""

from dataclasses import dataclass
from datetime import datetime

from app.modules.tasks.schemas import TITLE_MAX
from app.modules.telegram.add_command import DEFAULT_PRIORITY, AddCommandError, parse_tokens


@dataclass(frozen=True)
class QuickDraft:
    title: str
    description: str | None
    priority: int
    due_at: datetime | None  # aware, in the user's zone, as parse_add gives it


def _cut(title: str) -> str:
    return title if len(title) <= TITLE_MAX else title[: TITLE_MAX - 1] + "…"


def draft_from_text(text: str, now: datetime, *, forwarded: bool) -> QuickDraft:
    """The draft of the message `text`; `now` is aware, in the user's zone.

    Raises AddCommandError for a bad date, time or priority in the user's own
    text, as /add does. A forwarded text is someone else's, and cannot be
    corrected: its first line is then the title as it is."""
    lines = text.strip().splitlines()
    first = lines[0].strip()
    rest = "\n".join(lines[1:]).strip() or None
    try:
        new = parse_tokens(first, now)
    except AddCommandError:
        if not forwarded:
            raise
        title, priority, due_at = " ".join(first.split()), DEFAULT_PRIORITY, None
    else:
        title, priority, due_at = new.title, new.priority, new.due_at
    if not title:
        # Only a date, a time or a priority: they are the title, not the task's.
        title, priority, due_at = " ".join(first.split()), DEFAULT_PRIORITY, None
    if len(title) > TITLE_MAX:
        # Cut, and the whole text kept in the description.
        return QuickDraft(_cut(title), text.strip(), priority, due_at)
    return QuickDraft(title, rest, priority, due_at)
