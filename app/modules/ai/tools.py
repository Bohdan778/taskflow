"""The assistant's read tools (#34, ТЗ 11.3): what the model may ask about the
user's tasks, projects, calendar, free time and analytics.

tool_specs() describes them to the model and run_tool() answers its call; the
chat (#36) uses both. Nothing here knows a provider. The tools only read, and
only through the other modules' services.

user_id comes from the server and is never an argument, so whatever the model
is talked into asking for, it gets this user's data. Days in arguments are the
user's local days, since small models get UTC offsets wrong. Answers are cut
short, since every token counts against a limit, and say so when they are."""

import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal, Self
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.ai.chat import ToolSpec
from app.modules.analytics import service as analytics_service
from app.modules.analytics.schemas import Day, PeriodQuery
from app.modules.projects import service as project_service
from app.modules.projects.models import ProjectStatus
from app.modules.projects.schemas import ProjectId
from app.modules.schedule import service as schedule_service
from app.modules.tasks import service as task_service
from app.modules.tasks.models import TaskStatus
from app.modules.tasks.schemas import Priority, TaskListQuery
from app.modules.users import service as user_service

logger = logging.getLogger(__name__)

TASKS_DEFAULT, TASKS_MAX = 20, 50
PROJECTS_MAX = 100
EVENTS_MAX = 100
SLOTS_MAX = 100
ANALYTICS_MAX = 20  # of projects, of time by project and of habits each
RANGE_DAYS_MAX = 31
# In English whatever the server's locale, unlike calendar.day_name.
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
DESCRIPTION_MAX = 200
CHOICES_MAX = 10  # values in a list argument
PROBLEMS_MAX = 5  # wrong arguments explained at once


@dataclass(frozen=True)
class ToolResult:
    """The answer to a call, ready for JSON. With is_error, content is
    {"error": text}, written for the model to correct its call."""

    content: dict[str, Any]
    is_error: bool = False


class ToolArgs(BaseModel):
    """Base of the arguments: an unknown one is an error, not ignored."""

    model_config = ConfigDict(extra="forbid")


@dataclass(frozen=True)
class Tool:
    description: str
    args: type[ToolArgs]
    run: Callable[[AsyncSession, int, Any], Awaitable[dict[str, Any]]]


def _now() -> datetime:
    return datetime.now(UTC)


def _short(text: str | None) -> str | None:
    if text is None or len(text) <= DESCRIPTION_MAX:
        return text
    return text[:DESCRIPTION_MAX] + "…"


def _day(value: Any) -> date:
    """A day only as text such as 2030-01-14: Pydantic also takes a number,
    as seconds since 1970, which would be a wrong day and no error."""
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ValueError("must be a day such as 2030-01-14") from None


def _local(value: datetime | None, zone: ZoneInfo) -> str | None:
    return None if value is None else value.astimezone(zone).isoformat(timespec="seconds")


class TasksArgs(ToolArgs):
    # Not the enum: its schema would be a $ref, which not every provider resolves.
    status: list[Literal["todo", "in_progress", "done", "archived"]] | None = Field(
        default=None,
        max_length=CHOICES_MAX,
        description="Any of these. By default the open ones: todo, in_progress.",
    )
    priority: list[Priority] | None = Field(
        default=None,
        max_length=CHOICES_MAX,
        description="Any of these; 1 is the highest, 5 the lowest.",
    )
    project_id: ProjectId | None = Field(default=None, description="An id from get_projects.")
    due_from: Day | None = Field(
        default=None, description="First day of the deadline, the user's local day."
    )
    due_to: Day | None = Field(
        default=None, description="Last day of the deadline, included, the user's local day."
    )
    limit: int = Field(default=TASKS_DEFAULT, ge=1, le=TASKS_MAX)

    _days = field_validator("due_from", "due_to", mode="before")(_day)

    @model_validator(mode="after")
    def from_before_to(self) -> Self:
        if self.due_from is not None and self.due_to is not None and self.due_from > self.due_to:
            raise ValueError("due_from must not be after due_to")
        return self


async def _get_tasks(session: AsyncSession, user_id: int, args: TasksArgs) -> dict[str, Any]:
    zone = ZoneInfo((await user_service.get_settings(session, user_id)).timezone)
    query = TaskListQuery(
        status=[TaskStatus(status) for status in args.status or ("todo", "in_progress")],
        priority=args.priority or None,
        project_id=args.project_id,
        due_from=user_service.midnight(args.due_from, zone) if args.due_from else None,
        # Exclusive there: the midnight that ends the last day.
        due_to=user_service.midnight(args.due_to + timedelta(days=1), zone)
        if args.due_to
        else None,
        sort="due_at",
        limit=args.limit,
    )
    tasks, total = await task_service.list_user_tasks(session, user_id, query)
    return {
        "timezone": zone.key,
        "total": total,
        "tasks": [
            {
                "id": t.id,
                "title": t.title,
                "description": _short(t.description),
                "status": t.status.value,
                "priority": t.priority,
                "category": t.category,
                "project_id": t.project_id,
                "start_at": _local(t.start_at, zone),
                "due_at": _local(t.due_at, zone),
                "estimated_minutes": t.estimated_duration,
            }
            for t in tasks
        ],
    }


class ProjectsArgs(ToolArgs):
    include_archived: bool = Field(default=False, description="Also give archived projects.")


async def _get_projects(session: AsyncSession, user_id: int, args: ProjectsArgs) -> dict[str, Any]:
    projects = await project_service.list_user_projects(
        session,
        user_id,
        status=None if args.include_archived else ProjectStatus.ACTIVE,
        limit=PROJECTS_MAX + 1,  # one over, to know whether there are more
    )
    return {
        "more": len(projects) > PROJECTS_MAX,
        "projects": [
            {
                "id": p.id,
                "name": p.name,
                "description": _short(p.description),
                "status": p.status.value,
            }
            for p in projects[:PROJECTS_MAX]
        ],
    }


class DaysArgs(ToolArgs):
    start: Day = Field(description="First day, the user's local day.")
    end: Day = Field(
        description=f"Last day, included; at most {RANGE_DAYS_MAX} days with the first."
    )

    _days = field_validator("start", "end", mode="before")(_day)

    @model_validator(mode="after")
    def a_short_range(self) -> Self:
        if self.end < self.start:
            raise ValueError("end must not be before start")
        if (self.end - self.start).days + 1 > RANGE_DAYS_MAX:
            raise ValueError(f"start to end is at most {RANGE_DAYS_MAX} days")
        return self


def _instants(first: date, last: date, zone: ZoneInfo) -> tuple[datetime, datetime]:
    """The local days as [start, end) instants, the last day included."""
    return (
        user_service.midnight(first, zone),
        user_service.midnight(last + timedelta(days=1), zone),
    )


async def _get_calendar(session: AsyncSession, user_id: int, args: DaysArgs) -> dict[str, Any]:
    zone = ZoneInfo((await user_service.get_settings(session, user_id)).timezone)
    start, end = _instants(args.start, args.end, zone)
    events, total = await schedule_service.list_user_events_page(
        session, user_id, start, end, limit=EVENTS_MAX, offset=0
    )
    return {
        "timezone": zone.key,
        "total": total,
        "events": [
            {
                "id": e.id,
                "title": e.title,
                "description": _short(e.description),
                "start": _local(e.start_time, zone),
                "end": _local(e.end_time, zone),
                "task_id": e.task_id,
            }
            for e in events
        ],
    }


class FreeTimeArgs(DaysArgs):
    min_minutes: int = Field(
        default=30, ge=1, le=24 * 60, description="Leave out shorter free time."
    )


async def _get_free_time(session: AsyncSession, user_id: int, args: FreeTimeArgs) -> dict[str, Any]:
    settings = await user_service.get_settings(session, user_id)
    zone = ZoneInfo(settings.timezone)
    start, end = _instants(args.start, args.end, zone)
    # Time that has passed is not free: from the next whole minute.
    now = _now() + timedelta(minutes=1) - timedelta(microseconds=1)
    start = max(start, now.replace(second=0, microsecond=0))
    slots = []
    if start < end:
        slots = await schedule_service.find_free_slots(
            session, user_id, start, end, timedelta(minutes=args.min_minutes)
        )
    # 00:00 as an end is the midnight that closes the day (#89).
    day_end = settings.work_day_end.strftime("%H:%M").replace("00:00", "24:00")
    return {
        "timezone": zone.key,
        "working_hours": {
            "start": settings.work_day_start.strftime("%H:%M"),
            "end": day_end,
            "days": [WEEKDAYS[day - 1] for day in sorted(settings.work_days)],
        },
        "more": len(slots) > SLOTS_MAX,
        "slots": [
            {
                "start": _local(slot_start, zone),
                "end": _local(slot_end, zone),
                "minutes": int((slot_end - slot_start) / timedelta(minutes=1)),
            }
            for slot_start, slot_end in slots[:SLOTS_MAX]
        ],
    }


class AnalyticsArgs(ToolArgs, PeriodQuery):
    """The API's own query, so both read a period the same way."""

    _days = field_validator("date", "start", "end", mode="before")(_day)


async def _get_analytics(
    session: AsyncSession, user_id: int, args: AnalyticsArgs
) -> dict[str, Any]:
    figures = await analytics_service.period_figures(session, user_id, args)
    # The biggest first, so that a cut leaves out the smallest.
    projects = sorted(figures.projects, key=lambda p: -(p.created + p.completed))
    habits = sorted(figures.habits, key=lambda h: -h.marks)
    lists: dict[str, Sequence[BaseModel]] = {
        "projects": projects,
        "time_allocation": figures.time_allocation,  # already so
        "habits": habits,
    }
    # The trend is up to 53 buckets; the totals are enough to sum a period up.
    content = figures.model_dump(mode="json", exclude={"trend", "granularity", *lists})
    content["more"] = any(len(items) > ANALYTICS_MAX for items in lists.values())
    for name, items in lists.items():
        content[name] = [item.model_dump(mode="json") for item in items[:ANALYTICS_MAX]]
    return content


TOOLS: dict[str, Tool] = {
    "get_tasks": Tool(
        "The user's tasks, the earliest deadline first and those without one last; open ones by "
        "default. total is how many match, which may be more than are given.",
        TasksArgs,
        _get_tasks,
    ),
    "get_projects": Tool(
        "The user's projects, active ones by default. Use it to find a project's id by its name.",
        ProjectsArgs,
        _get_projects,
    ),
    "get_calendar": Tool(
        "The user's calendar events on the given days, in order, also those that only partly "
        "fall on them. total is how many there are, which may be more than are given.",
        DaysArgs,
        _get_calendar,
    ),
    "get_free_time": Tool(
        "When the user is free on the given days: their working hours without their events, from "
        "now on. Days off have no free time. Use it before suggesting a time for anything.",
        FreeTimeArgs,
        _get_free_time,
    ),
    "get_analytics": Tool(
        "Totals for a period: tasks created and completed, minutes of events by project, habits "
        "and their streaks. The minutes also count events still ahead: until the period is over "
        "they are planned time, not time spent; for time spent so far, end the period today. "
        "overdue counts the tasks that were not done by their deadline, even "
        "if done since: for what is overdue now, compare due_at in get_tasks with the time now. "
        "completion_rate is the share of the tasks created in the period that were completed in "
        "it. Give either period, the week, month or year that contains date "
        "(today by default), or start and end, both included. more means that the lists were cut "
        "to the biggest entries.",
        AnalyticsArgs,
        _get_analytics,
    ),
}


def _plain(schema: Any) -> Any:
    """Pydantic's schema without what only costs tokens: titles, and the null
    of an optional argument, which the model leaves out instead."""
    if isinstance(schema, list):
        return [_plain(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    plain = {
        key: _plain(value)
        for key, value in schema.items()
        if not (key == "title" and isinstance(value, str))
        and not (key == "default" and value is None)
    }
    options = [option for option in plain.get("anyOf", []) if option != {"type": "null"}]
    if len(options) == 1:
        del plain["anyOf"]
        plain = options[0] | plain
    return plain


def _input_schema(args: type[ToolArgs]) -> dict[str, Any]:
    schema = _plain(args.model_json_schema())
    schema.pop("description", None)  # the class's docstring
    return schema


def tool_specs() -> list[ToolSpec]:
    return [
        ToolSpec(name, tool.description, _input_schema(tool.args)) for name, tool in TOOLS.items()
    ]


def _explain(exc: ValidationError) -> str:
    errors = exc.errors(include_url=False, include_context=False, include_input=False)
    problems = []
    for error in errors[:PROBLEMS_MAX]:
        # Cut: the name of an unknown argument is the model's own text.
        field = _short(".".join(str(part) for part in error["loc"]))
        message = error["msg"].removeprefix("Value error, ")
        problems.append(f"{field}: {message}" if field else message)
    if len(errors) > PROBLEMS_MAX:
        problems.append(f"and {len(errors) - PROBLEMS_MAX} more")
    return "; ".join(problems)


async def run_tool(session: AsyncSession, user_id: int, name: str, arguments: Any) -> ToolResult:
    """Answer the model's call of a tool with this user's data. A wrong name
    or wrong arguments are an error result, for the model to correct; a bug or
    a database error is raised. Does not commit: the caller does, since
    reading the user's settings may create a missing row.

    The log gets the tool's name and the user's id, never what was asked or
    answered, nor a name the model made up."""
    tool = TOOLS.get(name)
    if tool is None:
        logger.info("AI tool for user %s: no such tool", user_id)
        return _failed(f"There is no such tool. The tools are: {', '.join(TOOLS)}")
    if not isinstance(arguments, dict):
        logger.info("AI tool %s for user %s: wrong arguments", name, user_id)
        return _failed("The arguments must be a JSON object")
    # Small models often fill in every argument: null is one not given.
    given = {key: value for key, value in arguments.items() if value is not None}
    try:
        args = tool.args.model_validate(given)
    except ValidationError as exc:
        logger.info("AI tool %s for user %s: wrong arguments", name, user_id)
        return _failed(_explain(exc))
    content = await tool.run(session, user_id, args)
    logger.info("AI tool %s for user %s: ok", name, user_id)
    return ToolResult(content)


def _failed(error: str) -> ToolResult:
    return ToolResult({"error": error}, is_error=True)
