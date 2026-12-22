"""Task list filters, sorting, pagination and PATCH semantics (issue #8)."""

import pytest
from sqlalchemy import text

from app.modules.tasks.schemas import TASKS_PAGE_MAX

URL = "/api/v1/tasks"


async def _create(client, headers, title="Task", **extra) -> dict:
    r = await client.post(URL, json={"title": title, **extra}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _list(client, headers, **params) -> list[str]:
    r = await client.get(URL, params=params, headers=headers)
    assert r.status_code == 200, r.text
    return [t["title"] for t in r.json()]


async def _set_status(client, headers, task_id, status):
    r = await client.patch(f"{URL}/{task_id}", json={"status": status}, headers=headers)
    assert r.status_code == 200, r.text


# --- filters -----------------------------------------------------------------


async def test_filter_by_one_or_several_statuses(client, auth_headers):
    a = await _create(client, auth_headers, "a")
    b = await _create(client, auth_headers, "b")
    await _create(client, auth_headers, "c")
    await _set_status(client, auth_headers, a["id"], "done")
    await _set_status(client, auth_headers, b["id"], "in_progress")

    assert await _list(client, auth_headers, status="done") == ["a"]
    assert await _list(client, auth_headers, status=["todo", "in_progress"]) == [
        "b",
        "c",
    ]


async def test_filter_by_priorities(client, auth_headers):
    await _create(client, auth_headers, "p1", priority=1)
    await _create(client, auth_headers, "p3", priority=3)
    await _create(client, auth_headers, "p5", priority=5)

    assert await _list(client, auth_headers, priority=[1, 5]) == ["p1", "p5"]


async def test_filter_by_category(client, auth_headers):
    await _create(client, auth_headers, "w", category="work")
    await _create(client, auth_headers, "h", category="home")
    await _create(client, auth_headers, "none")

    assert await _list(client, auth_headers, category="work") == ["w"]


async def test_filter_by_project(client, auth_headers):
    project = (
        await client.post("/api/v1/projects", json={"name": "P"}, headers=auth_headers)
    ).json()
    await _create(client, auth_headers, "in", project_id=project["id"])
    await _create(client, auth_headers, "out")

    assert await _list(client, auth_headers, project_id=project["id"]) == ["in"]


async def test_due_range_is_inclusive_from_exclusive_to(client, auth_headers):
    await _create(client, auth_headers, "before", due_at="2030-01-09T23:59:59Z")
    await _create(client, auth_headers, "start", due_at="2030-01-10T00:00:00Z")
    await _create(client, auth_headers, "inside", due_at="2030-01-12T12:00:00Z")
    await _create(client, auth_headers, "end", due_at="2030-01-15T00:00:00Z")
    await _create(client, auth_headers, "no due")

    titles = await _list(
        client,
        auth_headers,
        due_from="2030-01-10T00:00:00Z",
        due_to="2030-01-15T00:00:00Z",
    )
    assert titles == ["start", "inside"]
    assert await _list(client, auth_headers, due_from="2030-01-12T00:00:00Z") == [
        "inside",
        "end",
    ]
    assert await _list(client, auth_headers, due_to="2030-01-10T00:00:00Z") == ["before"]


async def test_due_range_accepts_offsets(client, auth_headers):
    await _create(client, auth_headers, "t", due_at="2030-01-10T10:00:00Z")
    # 12:30+02:00 == 10:30Z, so the task at 10:00Z is before it.
    assert await _list(client, auth_headers, due_to="2030-01-10T12:30:00+02:00") == ["t"]
    assert await _list(client, auth_headers, due_from="2030-01-10T12:30:00+02:00") == []


async def test_category_is_trimmed_so_filter_matches(client, auth_headers):
    task = await _create(client, auth_headers, "w", category="  work ")
    assert task["category"] == "work"
    assert await _list(client, auth_headers, category=" work") == ["w"]


async def test_filter_by_other_users_project_finds_nothing(
    client, auth_headers, other_auth_headers
):
    theirs = (
        await client.post("/api/v1/projects", json={"name": "P"}, headers=other_auth_headers)
    ).json()
    await _create(client, other_auth_headers, "theirs", project_id=theirs["id"])
    await _create(client, auth_headers, "mine")

    r = await client.get(URL, params={"project_id": theirs["id"]}, headers=auth_headers)
    assert r.json() == []
    assert r.headers["X-Total-Count"] == "0"


@pytest.mark.parametrize("method", ["get", "patch", "delete"])
async def test_out_of_range_task_id_is_not_found_or_invalid(client, auth_headers, method):
    kwargs = {"json": {"title": "x"}} if method == "patch" else {}
    r = await getattr(client, method)(f"{URL}/{2**31}", headers=auth_headers, **kwargs)
    assert r.status_code in (404, 422), r.text


def test_every_sort_option_maps_to_a_column():
    from typing import get_args

    from app.modules.tasks.schemas import TaskSort
    from app.modules.tasks.service import _SORT_COLUMNS

    assert {s.lstrip("-") for s in get_args(TaskSort)} == set(_SORT_COLUMNS)


async def test_filters_combine(client, auth_headers):
    await _create(client, auth_headers, "match", priority=1, category="work")
    await _create(client, auth_headers, "wrong prio", priority=2, category="work")
    await _create(client, auth_headers, "wrong cat", priority=1, category="home")

    assert await _list(client, auth_headers, priority=1, category="work") == ["match"]


@pytest.mark.parametrize(
    "params",
    [
        {"status": "finished"},
        {"priority": 0},
        {"priority": 6},
        {"project_id": 0},
        {"project_id": 2**31},
        {"due_from": "2030-01-10T00:00:00"},  # naive
        {"due_from": "2030-01-11T00:00:00Z", "due_to": "2030-01-10T00:00:00Z"},
        {"category": "x" * 51},
        {"sort": "user_id"},
        {"sort": "--due_at"},
        {"limit": 0},
        {"limit": 501},
        {"offset": -1},
        {"offset": 2**63},  # would overflow BIGINT in Postgres
        {"due_from": "0001-01-01T00:00:00+01:00"},  # before year 1 in UTC
        {"due_to": "9999-12-31T23:00:00-05:00"},  # after year 9999 in UTC
    ],
)
async def test_invalid_list_params_are_rejected(client, auth_headers, params):
    r = await client.get(URL, params=params, headers=auth_headers)
    assert r.status_code == 422, r.text


async def test_unknown_query_params_are_ignored(client, auth_headers):
    await _create(client, auth_headers, "t")
    # cache-busters and tracking params that browsers and libraries add
    assert await _list(client, auth_headers, _="1733300000", utm_source="x") == ["t"]


async def test_blank_category_filter_means_no_filter(client, auth_headers):
    await _create(client, auth_headers, "w", category="work")
    await _create(client, auth_headers, "none")

    assert await _list(client, auth_headers, category="") == ["w", "none"]
    assert await _list(client, auth_headers, category="  ") == ["w", "none"]


# --- sorting -----------------------------------------------------------------


async def test_default_order_is_position(client, auth_headers):
    await _create(client, auth_headers, "second", position="2")
    await _create(client, auth_headers, "first", position="1")
    await _create(client, auth_headers, "between", position="1.5")

    assert await _list(client, auth_headers) == ["first", "between", "second"]


async def test_sort_descending_with_minus_prefix_and_ties_by_id(client, auth_headers):
    await _create(client, auth_headers, "low", priority=5)
    await _create(client, auth_headers, "high-1", priority=1)
    await _create(client, auth_headers, "high-2", priority=1)

    assert await _list(client, auth_headers, sort="priority") == [
        "high-1",
        "high-2",
        "low",
    ]
    assert await _list(client, auth_headers, sort="-priority") == [
        "low",
        "high-1",
        "high-2",
    ]


@pytest.mark.parametrize(
    ("sort", "expected"),
    [
        ("due_at", ["soon", "later", "no due"]),
        ("-due_at", ["later", "soon", "no due"]),
    ],
)
async def test_tasks_without_due_date_go_last(client, auth_headers, sort, expected):
    await _create(client, auth_headers, "no due")
    await _create(client, auth_headers, "later", due_at="2030-02-01T00:00:00Z")
    await _create(client, auth_headers, "soon", due_at="2030-01-01T00:00:00Z")

    assert await _list(client, auth_headers, sort=sort) == expected


async def test_sort_by_title_and_created_at(client, auth_headers):
    await _create(client, auth_headers, "b")
    await _create(client, auth_headers, "a")

    assert await _list(client, auth_headers, sort="title") == ["a", "b"]
    assert await _list(client, auth_headers, sort="-created_at") == ["a", "b"]


# --- pagination --------------------------------------------------------------


async def test_without_limit_one_full_page_is_returned(client, auth_headers, user, db_engine):
    """No limit is a page of TASKS_PAGE_MAX (#329): the rest is reached with
    offset, and X-Total-Count says how many there are."""
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO tasks (user_id, title, position, priority, status) "
                "SELECT :user, 't' || n, n, 3, 'todo' FROM generate_series(1, :count) AS n"
            ),
            {"user": user["id"], "count": TASKS_PAGE_MAX + 1},
        )

    r = await client.get(URL, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert len(r.json()) == TASKS_PAGE_MAX
    assert r.headers["X-Total-Count"] == str(TASKS_PAGE_MAX + 1)
    r = await client.get(URL, params={"offset": TASKS_PAGE_MAX}, headers=auth_headers)
    assert [t["title"] for t in r.json()] == [f"t{TASKS_PAGE_MAX + 1}"]


async def test_limit_offset_and_total_count(client, auth_headers):
    for i in range(5):
        await _create(client, auth_headers, f"t{i}")

    r = await client.get(URL, params={"limit": 2, "offset": 1}, headers=auth_headers)
    assert r.status_code == 200
    assert [t["title"] for t in r.json()] == ["t1", "t2"]
    assert r.headers["X-Total-Count"] == "5"


async def test_total_count_respects_filters(client, auth_headers):
    await _create(client, auth_headers, "a", priority=1)
    await _create(client, auth_headers, "b", priority=1)
    await _create(client, auth_headers, "c", priority=2)

    r = await client.get(URL, params={"priority": 1, "limit": 1}, headers=auth_headers)
    assert len(r.json()) == 1
    assert r.headers["X-Total-Count"] == "2"


async def test_offset_past_the_end_returns_empty_page(client, auth_headers):
    await _create(client, auth_headers, "only")

    r = await client.get(URL, params={"offset": 10}, headers=auth_headers)
    assert r.json() == []
    assert r.headers["X-Total-Count"] == "1"


async def test_total_count_header_is_readable_by_browser_frontend(client, auth_headers):
    from app.core.config import settings

    origin = settings.cors_origins_list[0]
    r = await client.get(URL, headers={**auth_headers, "Origin": origin})
    exposed = r.headers.get("Access-Control-Expose-Headers", "")
    assert "X-Total-Count" in exposed


async def test_list_and_total_never_include_other_users_tasks(
    client, auth_headers, other_auth_headers
):
    await _create(client, auth_headers, "mine", priority=1)
    await _create(client, other_auth_headers, "theirs", priority=1)

    r = await client.get(URL, params={"priority": 1}, headers=auth_headers)
    assert [t["title"] for t in r.json()] == ["mine"]
    assert r.headers["X-Total-Count"] == "1"


# --- PATCH semantics ---------------------------------------------------------

FULL = {
    "title": "Full",
    "description": "desc",
    "start_at": "2030-01-10T09:00:00Z",
    "due_at": "2030-01-10T18:00:00Z",
    "estimated_duration": 60,
    "priority": 2,
    "category": "work",
}


async def test_patch_leaves_fields_that_are_not_sent(client, auth_headers):
    task = await _create(client, auth_headers, **FULL)

    r = await client.patch(f"{URL}/{task['id']}", json={"title": "Renamed"}, headers=auth_headers)
    assert r.status_code == 200
    updated = r.json()
    assert updated["title"] == "Renamed"
    for field in (
        "description",
        "start_at",
        "due_at",
        "estimated_duration",
        "priority",
        "category",
        "position",
        "status",
    ):
        assert updated[field] == task[field], field


@pytest.mark.parametrize(
    "field",
    ["description", "start_at", "due_at", "estimated_duration", "category"],
)
async def test_patch_null_clears_nullable_field(client, auth_headers, field):
    task = await _create(client, auth_headers, **FULL)

    r = await client.patch(f"{URL}/{task['id']}", json={field: None}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()[field] is None
    again = await client.get(f"{URL}/{task['id']}", headers=auth_headers)
    assert again.json()[field] is None


async def test_patch_null_project_detaches_task(client, auth_headers):
    project = (
        await client.post("/api/v1/projects", json={"name": "P"}, headers=auth_headers)
    ).json()
    task = await _create(client, auth_headers, project_id=project["id"])

    r = await client.patch(f"{URL}/{task['id']}", json={"project_id": None}, headers=auth_headers)
    assert r.status_code == 200
    assert r.json()["project_id"] is None


async def test_patch_value_sets_field(client, auth_headers):
    task = await _create(client, auth_headers, **FULL)

    r = await client.patch(
        f"{URL}/{task['id']}",
        json={"category": "home", "estimated_duration": 15},
        headers=auth_headers,
    )
    assert r.status_code == 200
    assert r.json()["category"] == "home"
    assert r.json()["estimated_duration"] == 15


async def test_rejected_patch_changes_nothing(client, auth_headers):
    task = await _create(client, auth_headers, **FULL)

    r = await client.patch(
        f"{URL}/{task['id']}",
        json={"description": None, "title": None},
        headers=auth_headers,
    )
    assert r.status_code == 422
    after = (await client.get(f"{URL}/{task['id']}", headers=auth_headers)).json()
    assert after["description"] == "desc"
    assert after["title"] == "Full"


# --- field limits (would otherwise reach Postgres and fail with 500) ---------


@pytest.mark.parametrize(
    "payload",
    [
        {"title": ""},
        {"title": "   "},
        {"title": "x" * 201},
        {"category": "x" * 51},
        {"due_at": "0001-01-01T00:00:00+01:00"},
        {"estimated_duration": 2**31},  # tasks.estimated_duration is INTEGER
    ],
)
async def test_field_limits_on_create_and_update(client, auth_headers, payload):
    created = await client.post(URL, json={"title": "ok", **payload}, headers=auth_headers)
    assert created.status_code == 422, created.text

    task = await _create(client, auth_headers)
    patched = await client.patch(f"{URL}/{task['id']}", json=payload, headers=auth_headers)
    assert patched.status_code == 422, patched.text


async def test_title_is_trimmed_and_max_length_accepted(client, auth_headers):
    task = await _create(client, auth_headers, "  Padded  ")
    assert task["title"] == "Padded"
    long = await _create(client, auth_headers, "x" * 200, category="c" * 50)
    assert len(long["title"]) == 200


@pytest.mark.parametrize("blank", ["", "   "])
async def test_blank_category_is_stored_as_null(client, auth_headers, blank):
    created = await _create(client, auth_headers, category=blank)
    assert created["category"] is None

    task = await _create(client, auth_headers, category="work")
    r = await client.patch(
        f"{URL}/{task['id']}",
        json={"category": blank, "title": "renamed"},
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    assert r.json()["category"] is None
    assert r.json()["title"] == "renamed"


async def test_max_estimated_duration_is_accepted(client, auth_headers):
    task = await _create(client, auth_headers, estimated_duration=2**31 - 1)
    assert task["estimated_duration"] == 2**31 - 1


async def test_no_room_at_end_of_list_is_conflict_not_crash(client, auth_headers):
    await _create(client, auth_headers, "last", position="9999999999.5")

    r = await client.post(URL, json={"title": "next"}, headers=auth_headers)
    assert r.status_code == 409, r.text

    # An explicit position still works.
    await _create(client, auth_headers, "placed", position="1")
