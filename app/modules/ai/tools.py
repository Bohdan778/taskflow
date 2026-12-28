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
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.projects import service as project_service
from app.modules.projects.models import ProjectStatus

logger = logging.getLogger(__name__)

PROJECTS_MAX = 100
DESCRIPTION_MAX = 200


@dataclass(frozen=True)
class ToolSpec:
    """A tool as the model sees it; input_schema is a JSON Schema."""

    name: str
    description: str
    input_schema: dict[str, Any]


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


def _short(text: str | None) -> str | None:
    if text is None or len(text) <= DESCRIPTION_MAX:
        return text
    return text[:DESCRIPTION_MAX] + "…"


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


TOOLS: dict[str, Tool] = {
    "get_projects": Tool(
        "The user's projects, active ones by default. Use it to find a project's id by its name.",
        ProjectsArgs,
        _get_projects,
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
    problems = []
    for error in exc.errors(include_url=False, include_context=False, include_input=False):
        field = ".".join(str(part) for part in error["loc"])
        problems.append(f"{field}: {error['msg']}" if field else error["msg"])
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
