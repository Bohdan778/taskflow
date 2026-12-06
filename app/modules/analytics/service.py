"""Analytics: read-only figures about the user's tasks, habits and schedule.
Every query is scoped to the user; nothing here writes."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.analytics.schemas import AnalyticsOverview
from app.modules.habits import service as habit_service
from app.modules.habits.models import Habit
from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks.models import Task, TaskStatus

UPCOMING_DAYS = 7


async def overview(session: AsyncSession, user_id: int) -> AnalyticsOverview:
    """Totals as they are now: tasks by status, habits and the best current
    streak (up to the user's today), events starting in the next
    UPCOMING_DAYS days."""
    tasks_total, tasks_completed = (
        await session.execute(
            select(
                func.count(Task.id),
                func.coalesce(func.sum(case((Task.status == TaskStatus.DONE, 1), else_=0)), 0),
            ).where(Task.user_id == user_id)
        )
    ).one()
    habits_total = await session.scalar(
        select(func.count(Habit.id)).where(Habit.user_id == user_id)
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
