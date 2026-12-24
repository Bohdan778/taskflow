"""Data isolation between users (issue #11).

MVP acceptance criterion: no user can get another user's data through the API.

* Every by-id endpoint answers another user's resource exactly as it answers a
  resource that does not exist (404, same body), so ids cannot be probed, and
  the owner's data stays unchanged. A guard test fails if a by-id endpoint
  is missing from FOREIGN_REQUESTS. Ids beyond Postgres INTEGER are a 422.
* List and aggregate endpoints contain only the caller's records.
* Every protected route rejects missing, malformed, expired, forged,
  exp-less and orphaned tokens with 401. Routes are discovered from the app,
  so a new router is covered without touching this file.

Schedule overlap as a side channel (another user's event must not cause a
409) is covered in test_schedule.py.
"""

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
import pytest
import pytest_asyncio
from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute, iter_route_contexts
from sqlalchemy import text

from app.core.config import settings
from app.main import app
from tests.passkey_fake import Authenticator

API = "/api/v1"
MISSING_ID = 999_999

# The owner's resources as seen by the owner: compared before and after every
# foreign request to prove nothing was changed or deleted.
OWNER_VIEWS = (
    "/tasks",
    "/projects",
    "/schedule",
    "/habits",
    "/analytics/overview",
    "/canvases",
    "/auth/passkeys",
)


async def _post(client, headers, path, payload):
    r = await client.post(f"{API}{path}", json=payload, headers=headers)
    assert r.status_code in (200, 201), r.text
    return r.json()


async def _seed(client, headers, label):
    """One of each resource for a user. Returns their ids."""
    project = await _post(client, headers, "/projects", {"name": f"{label} project"})
    task = await _post(
        client,
        headers,
        "/tasks",
        {"title": f"{label} task", "project_id": project["id"]},
    )
    start = datetime(2030, 1, 1, 9, tzinfo=UTC)
    event = await _post(
        client,
        headers,
        "/schedule",
        {
            "title": f"{label} event",
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
        },
    )
    habit = await _post(client, headers, "/habits", {"name": f"{label} habit"})
    # Today in UTC, the settings default: DELETE /habits/{id}/logs without a
    # date then aims at this very mark.
    today = datetime.now(UTC).date().isoformat()
    r = await client.post(
        f"{API}/habits/{habit['id']}/logs",
        params={"log_date": today},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    r = await client.post(
        f"{API}/tasks/{task['id']}/attachments",
        params={"filename": "note.txt"},
        content=b"owner note",
        headers=headers,
    )
    assert r.status_code == 201, r.text
    canvas = await _post(client, headers, "/canvases", {"name": f"{label} canvas"})
    card = {
        "kind": "task",
        "client_id": "00000000-0000-4000-8000-000000000001",
        "task_id": task["id"],
        "x": 0,
        "y": 0,
        "width": 240,
        "height": 96,
    }
    await _post(client, headers, f"/canvases/{canvas['id']}/changes", {"items": {"create": [card]}})
    started = await _post(client, headers, "/auth/passkeys/register/options", None)
    passkey = await _post(
        client,
        headers,
        "/auth/passkeys/register",
        {"ceremony": started["ceremony"], "credential": Authenticator().create(started["options"])},
    )
    return {
        "passkey": passkey["id"],
        "canvas": canvas["id"],
        "project": project["id"],
        "task": task["id"],
        "event": event["id"],
        "habit": habit["id"],
        # Two ids: the owner's task, then its file.
        "attachment": (task["id"], r.json()["id"]),
    }


async def _snapshot(client, headers):
    views = {}
    for path in OWNER_VIEWS:
        r = await client.get(f"{API}{path}", headers=headers)
        assert r.status_code == 200, r.text
        views[path] = r.json()
    # Depends on the wall clock (a log from today stops counting the day
    # after tomorrow), not on other users; habit logs are compared via /habits.
    views["/analytics/overview"].pop("best_current_streak")
    return views


@pytest_asyncio.fixture
async def owner_data(client, auth_headers):
    return await _seed(client, auth_headers, "owner")


@dataclass(frozen=True)
class Upload:
    """A raw file upload: the body is the bytes, the name goes in ?filename=."""

    filename: str
    content: bytes

    def __str__(self):
        return f"upload {self.filename}"


def _fill(template, ids):
    """The path with its {id}s replaced in turn by the given ids; a single id
    fills every {id}."""
    ids = ids if isinstance(ids, tuple) else (ids,) * template.count("{id}")
    for value in ids:
        template = template.replace("{id}", str(value), 1)
    return template


async def _request(client, method, path, body, headers):
    if isinstance(body, Upload):
        return await client.request(
            method,
            path,
            params={"filename": body.filename},
            content=body.content,
            headers=headers,
        )
    return await client.request(method, path, json=body, headers=headers)


# (method, path template, resource whose id fills {id}, body)
FOREIGN_REQUESTS = [
    ("GET", "/tasks/{id}", "task", None),
    ("PATCH", "/tasks/{id}", "task", {"title": "hacked"}),
    ("PATCH", "/tasks/{id}", "task", {"status": "done"}),
    ("DELETE", "/tasks/{id}", "task", None),
    ("PATCH", "/tasks/{id}/status", "task", {"status": "done"}),
    ("GET", "/tasks/{id}/attachments", "task", None),
    ("POST", "/tasks/{id}/attachments", "task", Upload("x.txt", b"hacked")),
    ("GET", "/tasks/{id}/attachments/{id}/download", "attachment", None),
    ("DELETE", "/tasks/{id}/attachments/{id}", "attachment", None),
    ("GET", "/projects/{id}", "project", None),
    ("PATCH", "/projects/{id}", "project", {"name": "hacked"}),
    ("PATCH", "/projects/{id}", "project", {"status": "archived"}),
    ("DELETE", "/projects/{id}", "project", None),
    ("GET", "/schedule/{id}", "event", None),
    ("PATCH", "/schedule/{id}", "event", {"title": "hacked"}),
    ("DELETE", "/schedule/{id}", "event", None),
    ("PATCH", "/habits/{id}", "habit", {"name": "hacked"}),
    ("GET", "/habits/{id}/stats", "habit", None),
    ("POST", "/habits/{id}/logs", "habit", None),
    ("DELETE", "/habits/{id}/logs", "habit", None),
    ("DELETE", "/habits/{id}", "habit", None),
    ("GET", "/canvases/{id}", "canvas", None),
    ("PATCH", "/canvases/{id}", "canvas", {"name": "hacked"}),
    ("DELETE", "/canvases/{id}", "canvas", None),
    ("POST", "/canvases/{id}/duplicate", "canvas", None),
    ("POST", "/canvases/{id}/changes", "canvas", {"items": {"delete": [1]}}),
    ("POST", "/canvases/{id}/changes", "canvas", {"connectors": {"delete": [1]}}),
    ("DELETE", "/auth/passkeys/{id}", "passkey", None),
]


@pytest.mark.parametrize(
    "method,template,kind,body",
    FOREIGN_REQUESTS,
    ids=[f"{m} {t} {b or ''}".strip() for m, t, _, b in FOREIGN_REQUESTS],
)
async def test_foreign_resource_looks_missing_and_stays_unchanged(
    client, auth_headers, other_auth_headers, owner_data, method, template, kind, body
):
    before = await _snapshot(client, auth_headers)

    foreign = await _request(
        client, method, f"{API}{_fill(template, owner_data[kind])}", body, other_auth_headers
    )
    missing = await _request(
        client, method, f"{API}{_fill(template, MISSING_ID)}", body, other_auth_headers
    )

    assert foreign.status_code == 404, foreign.text
    assert missing.status_code == 404, missing.text
    assert foreign.json() == missing.json()
    assert await _snapshot(client, auth_headers) == before


BY_ID_ROUTES = sorted({(m, t) for m, t, _, _ in FOREIGN_REQUESTS})

# Routes with a path parameter that names no one's resource: the user's own
# key for an AI provider (#33) is chosen by the provider's name. Their
# isolation is tested in tests/test_ai_providers.py
# (test_users_see_and_remove_only_their_own_key).
OWN_ROUTES = {
    ("PUT", "/ai/providers/{id}"),
    ("DELETE", "/ai/providers/{id}"),
}


def _api_operations(application):
    """(METHOD, path) for every /api/v1 operation of the application.

    Read from the routes themselves, not the OpenAPI schema, which leaves out
    routes declared with include_in_schema=False. FastAPI keeps included
    routers nested in app.routes; iter_route_contexts is the walk its own
    schema generation uses to reach every route with its full path."""
    return {
        (method, context.path)
        for context in iter_route_contexts(application.routes)
        if isinstance(context.original_route, APIRoute) and context.path.startswith(API)
        for method in context.methods
    }


def test_route_discovery_includes_routes_hidden_from_schema():
    """The guard tests below must see every route, including those with
    include_in_schema=False, or a hidden endpoint would escape them."""
    things = APIRouter(prefix="/things")
    things.get("/{thing_id}", include_in_schema=False)(lambda thing_id: None)
    things.get("")(lambda: None)
    api = APIRouter(prefix=API)
    api.include_router(things)
    probe = FastAPI()
    probe.include_router(api)

    assert _api_operations(probe) == {
        ("GET", f"{API}/things/{{thing_id}}"),
        ("GET", f"{API}/things"),
    }


def test_every_by_id_route_is_in_foreign_requests():
    """A new /{id} endpoint must be added to FOREIGN_REQUESTS, otherwise a
    missing owner check in it would go unnoticed."""
    in_app = {
        (method, re.sub(r"\{[^}]+\}", "{id}", path.removeprefix(API)))
        for method, path in _api_operations(app)
        if "{" in path
    }
    assert in_app, "no by-id routes discovered"
    assert in_app - set(BY_ID_ROUTES) - OWN_ROUTES == set()


@pytest.mark.parametrize("method,template", BY_ID_ROUTES, ids=[f"{m} {t}" for m, t in BY_ID_ROUTES])
async def test_id_outside_integer_range_is_422(client, auth_headers, method, template):
    """Ids beyond Postgres INTEGER are rejected by validation, not a 500."""
    r = await client.request(
        method, f"{API}{template.format(id=2**31)}", json={}, headers=auth_headers
    )
    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == "validation_error"


async def test_foreign_project_cannot_be_used_by_other_user(
    client, auth_headers, other_auth_headers, owner_data
):
    """Neither creating nor moving a task into someone else's project works,
    and the response does not reveal that the project exists, not even through
    a 409 "archived" for an archived one."""
    archived = await _post(client, auth_headers, "/projects", {"name": "old"})
    r = await client.patch(
        f"{API}/projects/{archived['id']}",
        json={"status": "archived"},
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    before = await _snapshot(client, auth_headers)
    own_task = await _post(client, other_auth_headers, "/tasks", {"title": "mine"})

    for project_id in (owner_data["project"], archived["id"], MISSING_ID):
        created = await client.post(
            f"{API}/tasks",
            json={"title": "sneaky", "project_id": project_id},
            headers=other_auth_headers,
        )
        moved = await client.patch(
            f"{API}/tasks/{own_task['id']}",
            json={"project_id": project_id},
            headers=other_auth_headers,
        )
        assert created.status_code == 404, created.text
        assert moved.status_code == 404, moved.text

    tasks = (await client.get(f"{API}/tasks", headers=other_auth_headers)).json()
    assert [(t["id"], t["project_id"]) for t in tasks] == [(own_task["id"], None)]
    assert await _snapshot(client, auth_headers) == before


async def test_lists_contain_only_own_records(client, auth_headers, other_auth_headers, owner_data):
    other_data = await _seed(client, other_auth_headers, "other")

    for headers, mine in ((auth_headers, owner_data), (other_auth_headers, other_data)):
        tasks = (await client.get(f"{API}/tasks", headers=headers)).json()
        projects = (await client.get(f"{API}/projects", headers=headers)).json()
        events = (await client.get(f"{API}/schedule", headers=headers)).json()
        habits = (await client.get(f"{API}/habits", headers=headers)).json()
        canvases = (await client.get(f"{API}/canvases", headers=headers)).json()

        assert [c["id"] for c in canvases] == [mine["canvas"]]
        assert [t["id"] for t in tasks] == [mine["task"]]
        assert [p["id"] for p in projects] == [mine["project"]]
        assert [e["id"] for e in events] == [mine["event"]]
        assert [h["id"] for h in habits] == [mine["habit"]]
        assert len(habits[0]["logs"]) == 1


@pytest.mark.parametrize(
    "path,params",
    [
        ("/tasks", {}),
        ("/projects", {}),
        ("/projects", {"status": "active"}),
        ("/schedule", {}),
        ("/habits", {}),
        ("/canvases", {}),
    ],
)
async def test_list_is_empty_for_user_without_data(
    client, other_auth_headers, owner_data, path, params
):
    r = await client.get(f"{API}{path}", params=params, headers=other_auth_headers)
    assert r.status_code == 200
    assert r.json() == []


async def test_task_filter_by_foreign_project_returns_nothing(
    client, other_auth_headers, owner_data
):
    r = await client.get(
        f"{API}/tasks",
        params={"project_id": owner_data["project"]},
        headers=other_auth_headers,
    )
    assert r.status_code == 200
    assert r.json() == []


async def test_stats_overview_counts_only_own_data(
    client, auth_headers, other_auth_headers, owner_data
):
    # Owner: one finished task and one event in the coming week.
    r = await client.patch(
        f"{API}/tasks/{owner_data['task']}",
        json={"status": "done"},
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    soon = datetime.now(UTC) + timedelta(days=1)
    await _post(
        client,
        auth_headers,
        "/schedule",
        {
            "title": "soon",
            "start_time": soon.isoformat(),
            "end_time": (soon + timedelta(hours=1)).isoformat(),
        },
    )

    # The owner's data really is counted, so the zeros below mean isolation.
    owner = (await client.get(f"{API}/analytics/overview", headers=auth_headers)).json()
    assert owner["tasks_total"] == owner["tasks_completed"] == 1
    assert owner["habits_total"] == 1
    assert owner["upcoming_events"] >= 1

    empty = (await client.get(f"{API}/analytics/overview", headers=other_auth_headers)).json()
    assert empty == {
        "tasks_total": 0,
        "tasks_completed": 0,
        "tasks_pending": 0,
        "habits_total": 0,
        "best_current_streak": 0,
        "upcoming_events": 0,
    }

    await _post(client, other_auth_headers, "/tasks", {"title": "mine"})
    mine = (await client.get(f"{API}/analytics/overview", headers=other_auth_headers)).json()
    assert mine["tasks_total"] == 1
    assert mine["tasks_completed"] == 0
    assert mine["habits_total"] == 0


# --- Tokens ---------------------------------------------------------------

PUBLIC_PATHS = {
    f"{API}/auth/{name}"
    for name in (
        "register",
        "login",
        # Sign-ins take no token: the Mini App's (#204) proves who it is by initData.
        "telegram",
        # Opened from an email's link, maybe in another browser (#208).
        "mail-status",
        "verify-email",
        "forgot-password",
        "reset-password",
        # Signing in or up with Google (#209): who it is comes from Google.
        "google/status",
        "google/authorize",
        "google/callback",
        # Signing in with a passkey (#211): who it is comes from its signature.
        "passkeys/login/options",
        "passkeys/login",
        # The second step of a login (#210): the pending login's token says who.
        "mfa/verify",
        # So it does when the login is confirmed in Telegram instead (#391).
        "mfa/telegram",
        "mfa/telegram/status",
    )
}


def _protected_routes():
    """(method, concrete path) for every /api/v1 operation except auth."""
    return sorted(
        (method, re.sub(r"\{[^}]+\}", "1", path))
        for method, path in _api_operations(app)
        if path not in PUBLIC_PATHS
    )


PROTECTED_ROUTES = _protected_routes()


def test_protected_routes_are_discovered():
    """Guards the discovery itself: an empty list would make the token tests
    below pass vacuously."""
    paths = {path for _, path in PROTECTED_ROUTES}
    for expected in (
        f"{API}/users/me",
        f"{API}/tasks/1",
        f"{API}/projects/1",
        f"{API}/schedule/1",
        f"{API}/habits/1/logs",
        f"{API}/analytics/overview",
    ):
        assert expected in paths


def _token(claims, key=None, algorithm=None):
    return jwt.encode(claims, key or settings.SECRET_KEY, algorithm=algorithm or settings.ALGORITHM)


FOREIGN_KEY = "another-secret-key-of-32-bytes-or-more"
JTI = "A" * 22  # the shape of a token id (#328)


def _bad_auth_headers(user_id):
    future = datetime.now(UTC) + timedelta(minutes=5)
    past = datetime.now(UTC) - timedelta(seconds=1)
    valid = {"sub": str(user_id), "ver": 0, "jti": JTI, "exp": future}

    def bearer(token):
        return {"Authorization": f"Bearer {token}"}

    return {
        "missing header": {},
        "not a jwt": bearer("garbage"),
        "wrong scheme": {"Authorization": f"Basic {_token(valid)}"},
        "expired": bearer(_token({**valid, "exp": past})),
        "foreign signature": bearer(_token(valid, key=FOREIGN_KEY)),
        "alg none": bearer(jwt.encode(valid, None, algorithm="none")),
        "no sub": bearer(_token({"exp": future})),
        "no exp": bearer(_token({"sub": str(user_id), "ver": 0, "jti": JTI})),
        # A token without the user's token version (#237): one from before
        # versions existed, or made by hand to outlive a logout everywhere.
        "no ver": bearer(_token({"sub": str(user_id), "jti": JTI, "exp": future})),
        # A token without its own id (#328): one from before tokens had ids,
        # or made by hand to outlive the logout of its device.
        "no jti": bearer(_token({"sub": str(user_id), "ver": 0, "exp": future})),
        # Another version than the user's: a token from before a logout
        # everywhere or a password change has an older one (#237).
        "other ver": bearer(_token({**valid, "ver": 1})),
        "string ver": bearer(_token({**valid, "ver": "0"})),
        "non-numeric sub": bearer(_token({**valid, "sub": "admin"})),
        "unknown user": bearer(_token({**valid, "sub": str(MISSING_ID)})),
        "sub out of range": bearer(_token({**valid, "sub": str(2**31)})),
        # Past Python's int() digit limit, which raises instead of parsing.
        "huge sub": bearer(_token({**valid, "sub": "9" * 5000})),
        # int() accepts all of these for a real user id; only the canonical
        # decimal form that create_access_token writes may authenticate.
        "signed sub": bearer(_token({**valid, "sub": f"+{user_id}"})),
        "padded sub": bearer(_token({**valid, "sub": f" {user_id} "})),
        "zero-padded sub": bearer(_token({**valid, "sub": f"0{user_id}"})),
        "underscored sub": bearer(_token({**valid, "sub": f"0_{user_id}"})),
    }


BAD_TOKEN_CASES = list(_bad_auth_headers(0))


@pytest.mark.parametrize("case", BAD_TOKEN_CASES)
async def test_bad_token_is_rejected_on_every_protected_route(client, user, case):
    headers = _bad_auth_headers(user["id"])[case]
    for method, path in PROTECTED_ROUTES:
        r = await client.request(method, path, json={}, headers=headers)
        assert r.status_code == 401, f"{case}: {method} {path} -> {r.status_code} {r.text}"
        assert r.json()["error"]["code"] == "unauthorized"


async def test_valid_self_made_token_is_accepted(client, user):
    """Control for the cases above: a correctly signed, unexpired token for an
    existing user works, so the 401s come from the defect in each token."""
    future = datetime.now(UTC) + timedelta(minutes=5)
    token = _token({"sub": str(user["id"]), "ver": 0, "jti": JTI, "exp": future})
    headers = {"Authorization": f"Bearer {token}"}
    r = await client.get(f"{API}/users/me", headers=headers)
    assert r.status_code == 200
    assert r.json()["id"] == user["id"]


async def test_token_of_deleted_user_is_rejected(client, db_engine, user):
    async with db_engine.begin() as conn:
        await conn.execute(text("DELETE FROM users WHERE id = :id"), {"id": user["id"]})
    r = await client.get(f"{API}/users/me", headers=user["headers"])
    assert r.status_code == 401
