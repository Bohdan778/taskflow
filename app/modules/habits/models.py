import enum
from datetime import date, datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.core.limits import description_check


class HabitFrequency(enum.StrEnum):
    """How often a habit is due (#263). frequency_value is None for DAILY,
    the marks a week needs (1 to 6) for WEEKLY_COUNT, and a mask of the days
    for WEEKDAYS: bit 0 is Monday … bit 6 Sunday, as date.weekday()."""

    DAILY = "daily"
    WEEKLY_COUNT = "weekly_count"
    WEEKDAYS = "weekdays"


class HabitTimeOfDay(enum.StrEnum):
    MORNING = "morning"
    EVENING = "evening"
    ANYTIME = "anytime"


class HabitColor(enum.StrEnum):
    """The palette: the frontend has a light and a dark shade of each."""

    RED = "red"
    ORANGE = "orange"
    AMBER = "amber"
    GREEN = "green"
    TEAL = "teal"
    BLUE = "blue"
    VIOLET = "violet"
    PINK = "pink"


class HabitIcon(enum.StrEnum):
    """Icon names (lucide): the frontend draws each of them."""

    BOOK_OPEN = "book-open"
    DUMBBELL = "dumbbell"
    DROPLET = "droplet"
    FOOTPRINTS = "footprints"
    BIKE = "bike"
    BED = "bed"
    MOON = "moon"
    SUN = "sun"
    BRAIN = "brain"
    HEART = "heart"
    APPLE = "apple"
    LEAF = "leaf"
    PENCIL = "pencil"
    MUSIC = "music"
    CODE = "code"
    LANGUAGES = "languages"


WEEKLY_COUNT_MAX = 6  # seven a week is DAILY
WEEKDAYS_MASK_MAX = 0b1111111  # every day of the week
# The marks a day needs (#263): 1 is a plain habit, more a quantity habit
# (8 glasses of water), marked +1 at a time.
TARGET_MAX = 100

COLOR_LENGTH = 16
ICON_LENGTH = 32


def _enum(cls: type[enum.StrEnum], name: str) -> Enum:
    return Enum(cls, name=name, values_callable=lambda e: [m.value for m in e])


class Habit(Base):
    __tablename__ = "habits"
    __table_args__ = (
        description_check("habits"),
        CheckConstraint(
            "(frequency_type = 'daily' AND frequency_value IS NULL)"
            # IS NOT NULL: a NULL BETWEEN makes the check NULL, which passes.
            " OR (frequency_type = 'weekly_count' AND frequency_value IS NOT NULL"
            f" AND frequency_value BETWEEN 1 AND {WEEKLY_COUNT_MAX})"
            " OR (frequency_type = 'weekdays' AND frequency_value IS NOT NULL"
            f" AND frequency_value BETWEEN 1 AND {WEEKDAYS_MASK_MAX})",
            name="ck_habits_frequency",
        ),
        CheckConstraint(f"target BETWEEN 1 AND {TARGET_MAX}", name="ck_habits_target"),
        Index("ix_habits_user_id_sort_order", "user_id", "sort_order"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str | None] = mapped_column(Text, default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # A HabitColor / HabitIcon value, None for the default look. Plain
    # strings, so the lists can grow without a migration. Values are only
    # ever added: HabitRead reads these as the enums, so removing or
    # renaming one needs a data migration of the rows that hold it first.
    color: Mapped[str | None] = mapped_column(String(COLOR_LENGTH), default=None)
    icon: Mapped[str | None] = mapped_column(String(ICON_LENGTH), default=None)
    frequency_type: Mapped[HabitFrequency] = mapped_column(
        _enum(HabitFrequency, "habit_frequency"), default=HabitFrequency.DAILY
    )
    frequency_value: Mapped[int | None] = mapped_column(SmallInteger, default=None)
    time_of_day: Mapped[HabitTimeOfDay] = mapped_column(
        _enum(HabitTimeOfDay, "habit_time_of_day"), default=HabitTimeOfDay.ANYTIME
    )
    # The marks a day needs to count as done: a log's count >= target.
    target: Mapped[int] = mapped_column(SmallInteger, server_default="1", default=1)
    # The place in the user's list, ascending; equal places go by id.
    sort_order: Mapped[int]
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)

    # By day: clients read the marks in order (#183).
    logs: Mapped[list["HabitLog"]] = relationship(
        back_populates="habit", cascade="all, delete-orphan", order_by="HabitLog.log_date"
    )


class HabitLog(Base):
    __tablename__ = "habit_logs"
    __table_args__ = (
        UniqueConstraint("habit_id", "log_date"),
        CheckConstraint("count >= 1", name="ck_habit_logs_count"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    habit_id: Mapped[int] = mapped_column(ForeignKey("habits.id", ondelete="CASCADE"), index=True)
    log_date: Mapped[date]
    # The marks of the day, 1 or more: the row goes when the last is taken
    # back. The day counts as done once count >= the habit's target; count
    # is above it only if the target was lowered since (#263).
    count: Mapped[int] = mapped_column(SmallInteger, server_default="1", default=1)

    habit: Mapped["Habit"] = relationship(back_populates="logs")
