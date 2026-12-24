from datetime import datetime, time

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Time,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# The timezone a user gets until they choose one (issue #10).
DEFAULT_TIMEZONE = "UTC"
# Working hours and days a user gets until they choose others (issue #24).
DEFAULT_WORK_DAY_START = time(9, 0)
DEFAULT_WORK_DAY_END = time(18, 0)
DEFAULT_WORK_DAYS = (1, 2, 3, 4, 5)  # Monday to Friday
# How many minutes before a task's deadline and an event's start a reminder
# goes out, until the user chooses otherwise (issue #32); at most a day.
DEFAULT_TASK_DUE_LEAD = 60
DEFAULT_EVENT_START_LEAD = 15
MAX_LEAD_MINUTES = 1440
# When the list of habits not yet marked goes out, local time (#201).
DEFAULT_HABIT_REMINDER_TIME = time(20, 0)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (CheckConstraint("token_version >= 0", name="ck_users_token_version"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255))
    # None for a user who signed up with Google (#209) and set no password
    # yet: a password login never succeeds then.
    password_hash: Mapped[str | None] = mapped_column(String(255))
    # Raised by a password change and a logout everywhere (#237): access
    # tokens carry the version they were made with, and only the current one
    # authenticates.
    token_version: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    # When the owner of the address opened the link of a confirmation email
    # (#208); None until then. Users made before #208 start with None and are
    # not held up: only a forgotten password needs a confirmed address.
    email_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    # When the user's Google sign-in was last removed (#209): by them in
    # Settings, or by ending every session. Signing in with Google then no
    # longer links that user by email: only Settings adds it again, after a
    # login, so a removed Google account does not come back on its own.
    google_unlinked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    # When the user last closed the reminder to turn on two-step login
    # (#404); None if never. Kept here, not in the browser, so closing it on
    # one device closes it on all of them for mfa.service.REMINDER_PAUSE.
    mfa_reminder_dismissed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


# One account per email, whatever its case (#251): Bob@ and bob@ are one
# mailbox. The API stores emails in lower case; an address stored earlier
# keeps its case and is found by lower(email), which this index serves. The
# service recognizes EMAIL_UNIQUE in database errors (#302).
EMAIL_UNIQUE = "ix_users_email_lower"
Index(EMAIL_UNIQUE, func.lower(User.email), unique=True)


class UserSettings(Base):
    """Per-user settings, one row per user (created at registration).

    timezone is an IANA name; datetimes are stored in UTC and shown in it."""

    __tablename__ = "user_settings"
    __table_args__ = (
        # users.service.ends_after_start: 00:00 as the end is the end of the day.
        CheckConstraint(
            "work_day_end > work_day_start OR work_day_end = '00:00'",
            name="ck_user_settings_work_day_order",
        ),
        CheckConstraint(
            "cardinality(work_days) > 0 AND work_days <@ '{1,2,3,4,5,6,7}'::smallint[]",
            name="ck_user_settings_work_days",
        ),
        CheckConstraint(
            f"task_due_lead_minutes BETWEEN 1 AND {MAX_LEAD_MINUTES}",
            name="ck_user_settings_task_due_lead",
        ),
        CheckConstraint(
            f"event_start_lead_minutes BETWEEN 1 AND {MAX_LEAD_MINUTES}",
            name="ck_user_settings_event_start_lead",
        ),
    )

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    timezone: Mapped[str] = mapped_column(
        String(64), default=DEFAULT_TIMEZONE, server_default=DEFAULT_TIMEZONE
    )
    # Working hours, local time in `timezone` (free slots, #24). The day ends
    # after it starts, or at 00:00, the midnight that ends it (#89): no
    # overnight hours.
    work_day_start: Mapped[time] = mapped_column(
        Time, default=DEFAULT_WORK_DAY_START, server_default=text("'09:00'")
    )
    work_day_end: Mapped[time] = mapped_column(
        Time, default=DEFAULT_WORK_DAY_END, server_default=text("'18:00'")
    )
    # ISO weekdays (Monday 1 .. Sunday 7), unique and sorted.
    work_days: Mapped[list[int]] = mapped_column(
        ARRAY(SmallInteger),
        default=lambda: list(DEFAULT_WORK_DAYS),
        server_default=text("'{1,2,3,4,5}'"),
    )
    # Telegram reminders (#32), sent only while a Telegram account is linked:
    # before a task's deadline, before an event starts, the day's plan at
    # work_day_start and its summary at work_day_end, on work_days.
    remind_task_due: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    task_due_lead_minutes: Mapped[int] = mapped_column(
        SmallInteger,
        default=DEFAULT_TASK_DUE_LEAD,
        server_default=text(str(DEFAULT_TASK_DUE_LEAD)),
    )
    remind_event_start: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    event_start_lead_minutes: Mapped[int] = mapped_column(
        SmallInteger,
        default=DEFAULT_EVENT_START_LEAD,
        server_default=text(str(DEFAULT_EVENT_START_LEAD)),
    )
    morning_plan: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    evening_summary: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    # The habits due today and not yet marked (#201), every day, not only on
    # work_days: habits keep no working hours.
    remind_habits: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    habit_reminder_time: Mapped[time] = mapped_column(
        Time, default=DEFAULT_HABIT_REMINDER_TIME, server_default=text("'20:00'")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        # The database clock, like server_default: created_at and updated_at
        # must not come from two clocks that can disagree.
        onupdate=func.now(),
    )
