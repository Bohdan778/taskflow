"""The assistant's read tools (#34): what the model may ask, what it gets back
and that it never gets another user's data."""

import json
import logging

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.ai import tools
from app.modules.ai.tools import run_tool, tool_specs

PROJECTS = "/api/v1/projects"


@pytest.fixture
async def session(db_engine):
    async with async_sessionmaker(db_engine, expire_on_commit=False)() as session:
        yield session


async def _made(client, url, headers, **body) -> dict:
    r = await client.post(url, json=body, headers=headers)
    assert r.status_code in (200, 201), r.text
    return r.json()


async def _ok(session, user, name, arguments) -> dict:
    result = await run_tool(session, user["id"], name, arguments)
    assert not result.is_error, result.content
    json.dumps(result.content)  # goes to the model as it is
    return result.content


async def _error(session, user, name, arguments) -> str:
    result = await run_tool(session, user["id"], name, arguments)
    assert result.is_error, result.content
    assert set(result.content) == {"error"}
    return result.content["error"]


# --- the registry -----------------------------------------------------------------


def test_specs_are_plain_json_schemas():
    specs = tool_specs()
    assert [spec.name for spec in specs] == list(tools.TOOLS)
    for spec in specs:
        assert spec.description
        assert spec.input_schema["type"] == "object"
        assert spec.input_schema["additionalProperties"] is False
        assert "user_id" not in spec.input_schema["properties"]
        text = json.dumps(spec.input_schema)
        assert "$ref" not in text
        assert '"null"' not in text  # an optional argument is left out instead


async def test_unknown_tool_is_an_error_result(session, user):
    error = await _error(session, user, "delete_everything", {})
    assert "get_projects" in error


@pytest.mark.parametrize("arguments", [None, "x", [1]])
async def test_arguments_that_are_not_an_object_are_an_error_result(session, user, arguments):
    assert "object" in await _error(session, user, "get_projects", arguments)


async def test_unknown_argument_is_an_error_result(session, user, other_user):
    error = await _error(session, user, "get_projects", {"user_id": other_user["id"]})
    assert "user_id" in error


async def test_null_argument_is_not_given(client, session, user):
    await _made(client, PROJECTS, user["headers"], name="Home")
    given_null = await _ok(session, user, "get_projects", {"include_archived": None})
    assert given_null == await _ok(session, user, "get_projects", {})


async def test_log_has_no_content(client, session, user, caplog):
    await _made(client, PROJECTS, user["headers"], name="Secret plans")
    caplog.clear()
    with caplog.at_level(logging.DEBUG, logger="app"):
        await _ok(session, user, "get_projects", {})
        await _error(session, user, "get_projects", {"private words": 1})
        await _error(session, user, "tool with private words", {})
    messages = [r.getMessage() for r in caplog.records if r.name == tools.__name__]
    assert len(messages) == 3
    assert "get_projects" in messages[0] and str(user["id"]) in messages[0]
    assert not any("Secret" in m or "private" in m for m in messages)


# --- get_projects -----------------------------------------------------------------


async def test_get_projects(client, session, user, other_user):
    home = await _made(client, PROJECTS, user["headers"], name="Home", description="Flat")
    old = await _made(client, PROJECTS, user["headers"], name="Old")
    r = await client.patch(
        f"{PROJECTS}/{old['id']}", json={"status": "archived"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text
    await _made(client, PROJECTS, other_user["headers"], name="Foreign")

    home_item = {"id": home["id"], "name": "Home", "description": "Flat", "status": "active"}
    old_item = {"id": old["id"], "name": "Old", "description": None, "status": "archived"}
    assert await _ok(session, user, "get_projects", {}) == {"more": False, "projects": [home_item]}
    everything = await _ok(session, user, "get_projects", {"include_archived": True})
    assert everything == {"more": False, "projects": [home_item, old_item]}


async def test_get_projects_says_when_there_are_more(client, session, user, monkeypatch):
    monkeypatch.setattr(tools, "PROJECTS_MAX", 2)
    for name in ("A", "B"):
        await _made(client, PROJECTS, user["headers"], name=name)
    assert (await _ok(session, user, "get_projects", {}))["more"] is False
    await _made(client, PROJECTS, user["headers"], name="C")
    result = await _ok(session, user, "get_projects", {})
    assert result["more"] is True
    assert [p["name"] for p in result["projects"]] == ["A", "B"]
