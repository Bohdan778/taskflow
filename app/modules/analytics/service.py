"""Analytics: read-only figures about the user's tasks, habits and schedule.
Every query is scoped to the user; nothing here writes."""

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.analytics.schemas import (
    AnalyticsOverview,
    AnalyticsPeriod,
    HabitFigures,
    PeriodQuery,
    ProjectFigures,
    TaskFigures,
    TimeAllocation,
    TrendBucket,
)
from app.modules.habits import service as habit_service
from app.modules.habits.models import Habit
from app.modules.projects.models import Project
from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks.models import Task, TaskStatus, TaskStatusHistory
from app.modules.users import service as user_service

UPCOMING_DAYS = 7


# Done, or archived after it was done: the archive job puts finished tasks
# away the next day (tasks.service.archive_user_tasks), and they stay finished.
_finished = or_(
    Task.status == TaskStatus.DONE,
    and_(Task.status == TaskStatus.ARCHIVED, Task.completed_at.is_not(None)),
)


async def overview(session: AsyncSession, user_id: int) -> AnalyticsOverview:
    """Totals as they are now: tasks by status, habits and the best current
    streak (up to the user's today), events starting in the next
    UPCOMING_DAYS days."""
    tasks_total, tasks_completed = (
        await session.execute(
            select(
                func.count(Task.id),
                func.coalesce(func.sum(case((_finished, 1), else_=0)), 0),
            ).where(Task.user_id == user_id)
        )
    ).one()
    habits_total = await session.scalar(
        select(func.count(Habit.id)).where(Habit.user_id == user_id, Habit.archived_at.is_(None))
    )
    now = datetime.now(UTC)  # start_time is timestamptz: compare with an aware instant
    upcoming = await session.scalar(
        select(func.count(ScheduleEvent.id)).where(
            ScheduleEvent.user_id == user_id,
            ScheduleEvent.start_time >= now,
            ScheduleEvent.start_time <= now + timedelta(days=UPCOMING_DAYS),
        )
    )
    return AnalyticsOverview(
        tasks_total=tasks_total,
        tasks_completed=tasks_completed,
        tasks_pending=tasks_total - tasks_completed,
        habits_total=habits_total or 0,
        best_current_streak=await habit_service.best_current_streak(session, user_id),
        upcoming_events=upcoming or 0,
    )


# Up to this many days the trend is by day, beyond it by week.
DAILY_TREND_MAX_DAYS = 31


@dataclass(frozen=True)
class Period:
    kind: Literal["week", "month", "year", "custom"]
    first: date
    last: date  # included
    granularity: Literal["day", "week"]


def resolve_period(query: PeriodQuery, today: date) -> Period:
    """The days of the period the (already validated) query asks for: weeks
    start on Monday."""
    if query.period is None:
        assert query.start is not None and query.end is not None
        return _period("custom", query.start, query.end)
    day, kind = query.date or today, query.period
    if kind == "week":
        first = day - timedelta(days=day.weekday())
        return _period(kind, first, first + timedelta(days=6))
    if kind == "month":
        first = day.replace(day=1)
        return _period(kind, first, (first + timedelta(days=32)).replace(day=1) - timedelta(days=1))
    return _period(kind, date(day.year, 1, 1), date(day.year, 12, 31))


def _period(kind, first: date, last: date) -> Period:
    granularity: Literal["day", "week"] = (
        "day" if (last - first).days + 1 <= DAILY_TREND_MAX_DAYS else "week"
    )
    return Period(kind, first, last, granularity)


def _bucket_start(day: date, period: Period) -> date:
    if period.granularity == "day":
        return day
    return max(day - timedelta(days=day.weekday()), period.first)


def _bucket_starts(period: Period) -> list[date]:
    starts: list[date] = []
    day = period.first
    while day <= period.last:
        bucket = _bucket_start(day, period)
        if not starts or starts[-1] != bucket:
            starts.append(bucket)
        day += timedelta(days=1)
    return starts


def _completion_moves(user_id: int, start: datetime, end: datetime):
    """Per task, the last move into done inside [start, end): task_id, when,
    and the task's project (id and name, null without one)."""
    return (
        select(
            TaskStatusHistory.task_id,
            func.max(TaskStatusHistory.changed_at).label("done_at"),
            Task.project_id,
            Project.name,
        )
        .join(Task, Task.id == TaskStatusHistory.task_id)
        .outerjoin(Project, Project.id == Task.project_id)
        .where(
            Task.user_id == user_id,
            TaskStatusHistory.new_status == TaskStatus.DONE,
            TaskStatusHistory.changed_at >= start,
            TaskStatusHistory.changed_at < end,
        )
        .group_by(TaskStatusHistory.task_id, Task.project_id, Project.name)
    )


async def _overdue(session: AsyncSession, user_id: int, start: datetime, end: datetime) -> int:
    """Tasks due inside [start, min(end, now)) that, by the history, were still
    open (todo or in progress) at their due time: done or archived (put away)
    by then is not overdue. A task created after its due time has no status
    at it and counts as overdue: it was not done by then."""
    until = min(end, datetime.now(UTC))
    status_at_due = (
        select(TaskStatusHistory.new_status)
        .where(TaskStatusHistory.task_id == Task.id, TaskStatusHistory.changed_at <= Task.due_at)
        .order_by(TaskStatusHistory.changed_at.desc(), TaskStatusHistory.id.desc())
        .limit(1)
        .correlate(Task)
        .scalar_subquery()
    )
    count = await session.scalar(
        select(func.count(Task.id)).where(
            Task.user_id == user_id,
            Task.due_at >= start,
            Task.due_at < until,
            func.coalesce(status_at_due.not_in([TaskStatus.DONE, TaskStatus.ARCHIVED]), True),
        )
    )
    return count or 0


async def period_figures(
    session: AsyncSession, user_id: int, query: PeriodQuery
) -> AnalyticsPeriod:
    settings = await user_service.get_settings(session, user_id)
    tz = ZoneInfo(settings.timezone)
    today = datetime.now(tz).date()  # read the clock once for the whole answer
    period = resolve_period(query, today)
    start = user_service.midnight(period.first, tz)
    end = user_service.midnight(period.last + timedelta(days=1), tz)

    # The task's project comes with each row: no later query by a list of ids,
    # which would need one bind parameter per task.
    projects: dict[int, tuple[int | None, str | None]] = {}
    created_rows = await session.execute(
        select(Task.id, Task.created_at, Task.project_id, Project.name)
        .outerjoin(Project, Project.id == Task.project_id)
        .where(Task.user_id == user_id, Task.created_at >= start, Task.created_at < end)
    )
    created: dict[int, datetime] = {}
    for task_id, at, project_id, name in created_rows:
        created[task_id], projects[task_id] = at, (project_id, name)
    completed_rows = await session.execute(_completion_moves(user_id, start, end))
    completed: dict[int, datetime] = {}
    for task_id, at, project_id, name in completed_rows:
        completed[task_id], projects[task_id] = at, (project_id, name)

    trend = {s: TrendBucket(start=s, created=0, completed=0) for s in _bucket_starts(period)}
    for at in created.values():
        trend[_bucket_start(at.astimezone(tz).date(), period)].created += 1
    for at in completed.values():
        trend[_bucket_start(at.astimezone(tz).date(), period)].completed += 1

    done_of_created = sum(1 for task_id in created if task_id in completed)
    return AnalyticsPeriod(
        period=period.kind,
        start=period.first,
        end=period.last,
        timezone=settings.timezone,
        granularity=period.granularity,
        tasks=TaskFigures(
            created=len(created),
            completed=len(completed),
            completion_rate=done_of_created / len(created) if created else None,
            overdue=await _overdue(session, user_id, start, end),
        ),
        trend=list(trend.values()),
        projects=_projects(projects, created, completed),
        time_allocation=await _time_allocation(session, user_id, start, end),
        habits=await _habits(session, user_id, period, today),
    )


def _by_project_order(item) -> tuple:
    """Named projects by name, then the entry without a project."""
    return (item.project_id is None, (item.name or "").casefold(), item.project_id or 0)


def _projects(
    projects: dict[int, tuple[int | None, str | None]],
    created: dict[int, datetime],
    completed: dict[int, datetime],
) -> list[ProjectFigures]:
    figures: dict[int | None, ProjectFigures] = {}
    for task_id, (project_id, name) in projects.items():
        entry = figures.setdefault(
            project_id, ProjectFigures(project_id=project_id, name=name, created=0, completed=0)
        )
        entry.created += task_id in created
        entry.completed += task_id in completed
    return sorted(figures.values(), key=_by_project_order)


async def _time_allocation(
    session: AsyncSession, user_id: int, start: datetime, end: datetime
) -> list[TimeAllocation]:
    rows = await session.execute(
        select(ScheduleEvent.start_time, ScheduleEvent.end_time, Task.project_id, Project.name)
        .outerjoin(Task, Task.id == ScheduleEvent.task_id)
        .outerjoin(Project, Project.id == Task.project_id)
        .where(
            ScheduleEvent.user_id == user_id,
            ScheduleEvent.end_time > start,
            ScheduleEvent.start_time < end,
        )
    )
    seconds: dict[int | None, float] = {}
    names: dict[int | None, str | None] = {}
    for event_start, event_end, project_id, name in rows:
        inside = min(event_end, end) - max(event_start, start)
        seconds[project_id] = seconds.get(project_id, 0) + inside.total_seconds()
        names[project_id] = name
    allocation = [
        TimeAllocation(project_id=pid, name=names[pid], minutes=round(total / 60))
        for pid, total in seconds.items()
        if round(total / 60) > 0
    ]
    return sorted(allocation, key=lambda a: (-a.minutes, *_by_project_order(a)))


async def _habits(
    session: AsyncSession, user_id: int, period: Period, today: date
) -> list[HabitFigures]:
    """Each habit in the list, and each archived one done on a day of the period:
    its marks there are still the user's history (#263)."""
    figures = []
    for s in await habit_service.habit_streaks(session, user_id, today):
        done = habit_service.done_dates(s.habit)
        marks = sum(period.first <= day <= period.last for day in done)
        if s.habit.archived_at is not None and marks == 0:
            continue
        figures.append(
            HabitFigures(
                habit_id=s.habit.id,
                name=s.habit.name,
                marks=marks,
                current_streak=s.current,
                longest_streak=s.longest,
                streak_unit=s.unit,
            )
        )
    return figures
