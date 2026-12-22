from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    String,
    Text,
    func,
    literal_column,
)
from sqlalchemy.dialects.postgresql import ExcludeConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.limits import description_check

EXTERNAL_ID_MAX = 255  # an id from an external calendar (Phase 6)
# Constraint names. The service recognizes NO_OVERLAP in database errors.
NO_OVERLAP = "ex_schedule_events_no_overlap"
END_AFTER_START = "ck_schedule_events_end_after_start"


class ScheduleEvent(Base):
    __tablename__ = "schedule_events"
    __table_args__ = (
        description_check("schedule_events"),
        CheckConstraint("end_time > start_time", name=END_AFTER_START),
        # Two events of one user never overlap, whoever writes them (#23).
        # '[)': an event ending at 11:00 and one starting at 11:00 do not.
        ExcludeConstraint(
            ("user_id", "="),
            (
                func.tstzrange(literal_column("start_time"), literal_column("end_time"), "[)"),
                "&&",
            ),
            name=NO_OVERLAP,
            using="gist",
        ),
        # An event can only link to a task of its own user, whatever writes
        # it (#329): the service checks it too (ensure_linkable). Deleting the
        # task clears task_id alone, and the event stays.
        ForeignKeyConstraint(
            ["task_id", "user_id"],
            ["tasks.id", "tasks.user_id"],
            name="fk_schedule_events_task_same_user",
            ondelete="SET NULL (task_id)",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text, default=None)
    # Indexed for the reminders, which look for the starts of the next day.
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    end_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # An event may exist without a task; deleting the task keeps the event.
    task_id: Mapped[int | None] = mapped_column(index=True, default=None)
    # Its id in the Google Calendar it is copied to (#39); not part of the API.
    external_event_id: Mapped[str | None] = mapped_column(String(EXTERNAL_ID_MAX), default=None)
