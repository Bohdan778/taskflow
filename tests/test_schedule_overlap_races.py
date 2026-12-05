"""Overlapping events written at the same time (#23).

Whatever the timing, two events of one user never overlap in the database,
and the request that loses answers 409 naming the event in its way, never
500."""

import asyncio

import pytest
from sqlalchemy import text

from app.modules.schedule.service import SCHEDULE_LOCK
from tests.locks import run_after_commit_of

URL = "/api/v1/schedule"
SLOT = {"start_time": "2030-01-15T10:00:00Z", "end_time": "2030-01-15T11:00:00Z"}
INSERT = text(
    "INSERT INTO schedule_events (user_id, title, start_time, end_time) "
    "VALUES (:user_id, 'by another writer', '2030-01-15 10:30Z', '2030-01-15 11:30Z') "
    "RETURNING id"
)


async def _event(client, headers, **times) -> dict:
    r = await client.post(URL, json={"title": "e", **SLOT, **times}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _ids(client, headers) -> list[int]:
    return [e["id"] for e in (await client.get(URL, headers=headers)).json()]


async def test_concurrent_creates_for_one_slot_leave_one_event(client, auth_headers):
    results = await asyncio.gather(
        *(client.post(URL, json={"title": f"e{i}", **SLOT}, headers=auth_headers) for i in range(5))
    )
    codes = sorted(r.status_code for r in results)
    assert codes == [201, 409, 409, 409, 409], [r.text for r in results]
    assert len(await _ids(client, auth_headers)) == 1


@pytest.mark.parametrize("how", ["create", "patch"])
async def test_an_uncommitted_overlapping_event_of_another_writer_makes_it_409(
    client, auth_headers, user, db_engine, how
):
    """Another writer (one that does not take the schedule lock, say a
    future calendar sync) has inserted an overlapping event but not yet
    committed. The request waits for it and answers 409 naming it; before,
    the check did not see the uncommitted row and both events were saved."""
    if how == "create":
        request = client.post(URL, json={"title": "mine", **SLOT}, headers=auth_headers)
    else:
        mine = await _event(
            client, auth_headers, start_time="2030-01-15T12:00:00Z", end_time="2030-01-15T13:00:00Z"
        )
        request = client.patch(f"{URL}/{mine['id']}", json=SLOT, headers=auth_headers)
    async with db_engine.connect() as conn:
        theirs = await conn.scalar(INSERT, {"user_id": user["id"]})
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 409, r.text
    assert [e["id"] for e in r.json()["error"]["details"]] == [theirs]
    events = (await client.get(URL, headers=auth_headers)).json()
    assert theirs in [e["id"] for e in events]
    assert all(e["start_time"] != SLOT["start_time"] for e in events), events


@pytest.mark.parametrize("how", ["create", "patch"])
async def test_schedule_writes_of_one_user_wait_for_each_other(
    client, auth_headers, user, db_engine, how
):
    """Every API write of a user's events takes the schedule lock first, so
    the overlap check sees all committed events and two PATCHes moving
    events into each other's slots cannot deadlock in the constraint check."""
    mine = await _event(client, auth_headers)
    if how == "create":
        request = client.post(
            URL,
            json={
                "title": "next",
                "start_time": "2030-01-15T12:00:00Z",
                "end_time": "2030-01-15T13:00:00Z",
            },
            headers=auth_headers,
        )
    else:
        request = client.patch(f"{URL}/{mine['id']}", json={"title": "x"}, headers=auth_headers)
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(:k, :u)"), {"k": SCHEDULE_LOCK, "u": user["id"]}
        )
        r = await run_after_commit_of(conn, request)
    assert r.status_code in (200, 201), r.text


async def test_schedule_lock_is_per_user(client, auth_headers, other_user, db_engine):
    """Another user's schedule write does not wait for this user's lock."""
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(:k, :u)"),
            {"k": SCHEDULE_LOCK, "u": other_user["id"]},
        )
        r = await asyncio.wait_for(
            client.post(URL, json={"title": "e", **SLOT}, headers=auth_headers), timeout=5
        )
        await conn.rollback()
    assert r.status_code == 201, r.text


async def test_events_moved_into_each_others_slots_at_once_never_500(client, auth_headers):
    """A swap: each PATCH wants the slot the other event is leaving. Without
    the schedule lock the two constraint checks could wait for each other
    (deadlock, 500). With it they run one after the other: the first finds
    the other event still in place."""
    for _ in range(10):
        a = await _event(client, auth_headers)
        b = await _event(
            client, auth_headers, start_time="2030-01-15T12:00:00Z", end_time="2030-01-15T13:00:00Z"
        )
        ra, rb = await asyncio.gather(
            client.patch(
                f"{URL}/{a['id']}",
                json={"start_time": b["start_time"], "end_time": b["end_time"]},
                headers=auth_headers,
            ),
            client.patch(
                f"{URL}/{b['id']}",
                json={"start_time": a["start_time"], "end_time": a["end_time"]},
                headers=auth_headers,
            ),
        )
        assert {ra.status_code, rb.status_code} <= {200, 409}, (ra.text, rb.text)
        for e in (a, b):
            assert (
                await client.delete(f"{URL}/{e['id']}", headers=auth_headers)
            ).status_code == 204
