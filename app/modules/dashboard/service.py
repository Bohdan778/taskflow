"""The dashboard (#20): read-only figures for the user's local day, gathered
from the task and schedule services in one request. "Today" is the local day
in the timezone from the user's settings; nothing here writes (a missing
settings row is created by get_settings, and the caller does not commit)."""

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.dashboard.schemas import (
    BoardColumn,
    DailyProgress,
    Dashboard,
    EventPage,
    TaskPage,
)
from app.modules.schedule import service as schedule_service
from app.modules.schedule.schemas import ScheduleEventRead
from app.modules.tasks import service as task_service
from app.modules.tasks.models import Task, TaskStatus
from app.modules.tasks.schemas import TaskListQuery, TaskRead
from app.modules.users import service as user_service

# Tasks per list and upcoming events shown; the totals count the rest.
LIST_LIMIT = 10
# Cards per Kanban column in the preview.
PREVIEW_CARDS = 3
# The upcoming block covers this many local days after today.
UPCOMING_DAYS = 7

_OPEN = [TaskStatus.TODO, TaskStatus.IN_PROGRESS]
_BOARD = [TaskStatus.TODO, TaskStatus.IN_PROGRESS, TaskStatus.DONE]


def _midnight(day: date, zone: ZoneInfo) -> datetime:
    """The start of the local day as a UTC instant: built from the local date,
    since a day with a change to or from summer time is not 24 hours long."""
    return datetime.combine(day, time(0), tzinfo=zone).astimezone(UTC)


async def _page(session: AsyncSession, user_id: int, query: TaskListQuery) -> TaskPage:
    tasks, total = await task_service.list_user_tasks(session, user_id, query)
    return TaskPage(tasks=[TaskRead.model_validate(t) for t in tasks], total=total)


async def _progress(
    session: AsyncSession, user_id: int, start: datetime, end: datetime
) -> DailyProgress:
    due_today = and_(Task.due_at >= start, Task.due_at < end)
    done_today = and_(
        Task.status == TaskStatus.DONE, Task.completed_at >= start, Task.completed_at < end
    )
    planned, completed = (
        await session.execute(
            select(
                func.count(),
                func.count().filter(Task.status == TaskStatus.DONE),
            ).where(
                Task.user_id == user_id,
                Task.status != TaskStatus.ARCHIVED,
                or_(due_today, done_today),
            )
        )
    ).one()
    return DailyProgress(planned=planned, completed=completed)


async def get_dashboard(session: AsyncSession, user_id: int) -> Dashboard:
    """Today: open tasks due today, by due time. Overdue: open tasks due
    before today, oldest first. Upcoming: open tasks due in the UPCOMING_DAYS
    local days after today, and the events that start in them. Events today:
    those that intersect the day. Board: the first PREVIEW_CARDS cards of each
    column in board order, with the column's count. Lists hold at most
    LIST_LIMIT items; their totals count every match."""
    timezone = (await user_service.get_settings(session, user_id)).timezone
    zone = ZoneInfo(timezone)
    day = datetime.now(zone).date()
    start = _midnight(day, zone)
    end = _midnight(day + timedelta(days=1), zone)
    upcoming_end = _midnight(day + timedelta(days=1 + UPCOMING_DAYS), zone)

    def open_due(due_from: datetime | None, due_to: datetime) -> TaskListQuery:
        return TaskListQuery(
            status=_OPEN, due_from=due_from, due_to=due_to, sort="due_at", limit=LIST_LIMIT
        )

    board = []
    for status in _BOARD:
        column = TaskListQuery(status=[status], limit=PREVIEW_CARDS)
        page = await _page(session, user_id, column)
        board.append(BoardColumn(status=status, total=page.total, tasks=page.tasks))
    upcoming_events = [
        event
        for event in await schedule_service.list_user_events(session, user_id, end, upcoming_end)
        if event.start_time >= end
    ]
    return Dashboard(
        date=day,
        timezone=timezone,
        today=await _page(session, user_id, open_due(start, end)),
        overdue=await _page(session, user_id, open_due(None, start)),
        upcoming=await _page(session, user_id, open_due(end, upcoming_end)),
        events_today=[
            ScheduleEventRead.model_validate(event)
            for event in await schedule_service.list_user_events(session, user_id, start, end)
        ],
        upcoming_events=EventPage(
            events=[ScheduleEventRead.model_validate(e) for e in upcoming_events[:LIST_LIMIT]],
            total=len(upcoming_events),
        ),
        board=board,
        progress=await _progress(session, user_id, start, end),
    )
