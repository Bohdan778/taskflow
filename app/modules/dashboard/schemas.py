from datetime import date

from pydantic import BaseModel

from app.modules.schedule.schemas import ScheduleEventRead
from app.modules.tasks.models import TaskStatus
from app.modules.tasks.schemas import TaskRead


class TaskPage(BaseModel):
    """The first tasks of a list, and how many the list has in all."""

    tasks: list[TaskRead]
    total: int


class EventPage(BaseModel):
    """The first events of a list, and how many the list has in all."""

    events: list[ScheduleEventRead]
    total: int


class BoardColumn(BaseModel):
    """A Kanban column: its first cards in board order and its task count."""

    status: TaskStatus
    total: int
    tasks: list[TaskRead]


class DailyProgress(BaseModel):
    """planned: tasks due today plus tasks finished today (archived ones left
    out); completed: those of them that are done."""

    planned: int
    completed: int


class Dashboard(BaseModel):
    """The start page (spec 4.2) for the user's today, in the timezone from
    their settings. Open tasks are those in todo or in_progress; see README,
    "Dashboard", for each block."""

    date: date
    timezone: str
    today: TaskPage
    overdue: TaskPage
    upcoming: TaskPage
    events_today: list[ScheduleEventRead]
    upcoming_events: EventPage
    board: list[BoardColumn]
    progress: DailyProgress
