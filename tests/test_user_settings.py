"""UserSettings: GET/PATCH /api/v1/users/me/settings (issue #10)."""

import json
import re
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import text

URL = "/api/v1/users/me/settings"


async def _sql(db_engine, query: str, **params) -> list:
    async with db_engine.begin() as conn:
        result = await conn.execute(text(query), params)
        return list(result) if result.returns_rows else []


async def test_registration_creates_settings_with_utc(client, db_engine, user):
    rows = await _sql(
        db_engine, "SELECT timezone FROM user_settings WHERE user_id = :id", id=user["id"]
    )
    assert [r.timezone for r in rows] == ["UTC"]


async def test_duplicate_email_still_409(client, db_engine, user):
    r = await client.post(
        "/api/v1/auth/register", json={"email": user["email"], "password": "tram-violet-36"}
    )
    assert r.status_code == 409, r.text
    assert len(await _sql(db_engine, "SELECT user_id FROM user_settings")) == 1


async def test_get_creates_missing_settings(client, db_engine, user):
    await _sql(db_engine, "DELETE FROM user_settings")

    r = await client.get(URL, headers=user["headers"])

    assert r.status_code == 200, r.text
    assert r.json()["timezone"] == "UTC"
    rows = await _sql(db_engine, "SELECT user_id FROM user_settings")
    assert [r.user_id for r in rows] == [user["id"]]


async def test_patch_sets_timezone(client, user):
    r = await client.patch(URL, json={"timezone": "Europe/Kyiv"}, headers=user["headers"])
    assert r.status_code == 200, r.text
    assert r.json()["timezone"] == "Europe/Kyiv"

    again = await client.get(URL, headers=user["headers"])
    assert again.json()["timezone"] == "Europe/Kyiv"


async def test_patch_accepts_legacy_alias(client, user):
    # Europe/Kiev is a backward link in the IANA database, still valid.
    r = await client.patch(URL, json={"timezone": "Europe/Kiev"}, headers=user["headers"])
    assert r.status_code == 200, r.text
    assert r.json()["timezone"] == "Europe/Kiev"


async def test_patch_empty_body_changes_nothing(client, user):
    r = await client.patch(URL, json={}, headers=user["headers"])
    assert r.status_code == 200, r.text
    assert r.json()["timezone"] == "UTC"


@pytest.mark.parametrize(
    "tz",
    # Case matters (europe/kyiv loads on Windows only); localtime and
    # posixrules are files in some zone directories but not IANA zones.
    ["europe/kyiv", "Mars/Olympus", "localtime", "posixrules", "", "A" * 65, None, 3],
)
async def test_patch_rejects_invalid_timezone(client, user, tz):
    r = await client.patch(URL, json={"timezone": tz}, headers=user["headers"])
    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == "validation_error"

    again = await client.get(URL, headers=user["headers"])
    assert again.json()["timezone"] == "UTC"


async def test_patch_changes_only_own_settings(client, user, other_user):
    r = await client.patch(URL, json={"timezone": "Asia/Tokyo"}, headers=user["headers"])
    assert r.status_code == 200, r.text

    other = await client.get(URL, headers=other_user["headers"])
    assert other.json()["timezone"] == "UTC"


async def test_settings_in_openapi(client):
    paths = (await client.get("/openapi.json")).json()["paths"]
    assert {"get", "patch"} <= set(paths[URL])


async def test_patch_updated_at_uses_database_clock(client, db_engine, user, monkeypatch):
    """updated_at comes from the same clock as created_at (the database's),
    so an application server whose clock lags cannot move it backwards."""
    import app.modules.users.models as model

    class LaggingClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2000, 1, 1, tzinfo=UTC)

    monkeypatch.setattr(model, "datetime", LaggingClock)

    r = await client.patch(URL, json={"timezone": "Europe/Kyiv"}, headers=user["headers"])

    assert r.status_code == 200, r.text
    rows = await _sql(
        db_engine,
        "SELECT created_at, updated_at FROM user_settings WHERE user_id = :id",
        id=user["id"],
    )
    assert rows[0].updated_at >= rows[0].created_at


# --- #24: working hours and days -------------------------------------------------


async def test_new_settings_have_default_working_hours(client, user):
    body = (await client.get(URL, headers=user["headers"])).json()
    assert body["work_day_start"] == "09:00:00"
    assert body["work_day_end"] == "18:00:00"
    assert body["work_days"] == [1, 2, 3, 4, 5]  # ISO weekdays: Monday is 1


async def test_patch_sets_working_hours_and_days(client, user):
    r = await client.patch(
        URL,
        json={"work_day_start": "08:30", "work_day_end": "17:15", "work_days": [7, 1, 3, 1]},
        headers=user["headers"],
    )
    assert r.status_code == 200, r.text
    again = (await client.get(URL, headers=user["headers"])).json()
    assert again["work_day_start"] == "08:30:00"
    assert again["work_day_end"] == "17:15:00"
    assert again["work_days"] == [1, 3, 7]  # unique, sorted
    assert again["timezone"] == "UTC"  # untouched


@pytest.mark.parametrize(
    "change",
    [
        {"work_day_end": "08:00"},  # before the stored start (09:00)
        {"work_day_start": "18:00"},  # equal to the stored end
        {"work_day_start": "12:00", "work_day_end": "11:00"},
        {"work_day_start": "22:00", "work_day_end": "06:00"},  # overnight: not supported
    ],
)
async def test_working_day_must_end_after_it_starts(client, user, change):
    r = await client.patch(URL, json=change, headers=user["headers"])
    assert r.status_code == 422, r.text
    again = (await client.get(URL, headers=user["headers"])).json()
    assert (again["work_day_start"], again["work_day_end"]) == ("09:00:00", "18:00:00")


@pytest.mark.parametrize(
    "change",
    [
        {"work_day_start": None},
        {"work_day_end": None},
        {"work_days": None},
        {"work_days": []},
        {"work_days": [0]},
        {"work_days": [8]},
        {"work_day_start": "25:00"},
        {"work_day_start": "09:00+02:00"},  # a time of day, not an instant
    ],
)
async def test_patch_rejects_bad_working_hours(client, user, change):
    r = await client.patch(URL, json=change, headers=user["headers"])
    assert r.status_code == 422, r.text


# --- #89: a working day that ends at midnight ------------------------------------


@pytest.mark.parametrize("start", ["16:00", "00:00"])  # 00:00-00:00 is the whole day
async def test_working_day_can_end_at_midnight(client, user, start):
    r = await client.patch(
        URL, json={"work_day_start": start, "work_day_end": "00:00"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text
    again = (await client.get(URL, headers=user["headers"])).json()
    assert (again["work_day_start"], again["work_day_end"]) == (f"{start}:00", "00:00:00")


async def test_a_midnight_end_is_kept_when_only_the_start_changes(client, user):
    headers = user["headers"]
    r = await client.patch(URL, json={"work_day_end": "00:00"}, headers=headers)
    assert r.status_code == 200, r.text
    r = await client.patch(URL, json={"work_day_start": "23:30"}, headers=headers)
    assert r.status_code == 200, r.text
    again = (await client.get(URL, headers=headers)).json()
    assert (again["work_day_start"], again["work_day_end"]) == ("23:30:00", "00:00:00")


async def test_an_end_before_the_start_is_still_refused_after_a_midnight_end(client, user):
    headers = user["headers"]
    r = await client.patch(
        URL, json={"work_day_start": "16:00", "work_day_end": "00:00"}, headers=headers
    )
    assert r.status_code == 200, r.text
    r = await client.patch(URL, json={"work_day_end": "15:00"}, headers=headers)
    assert r.status_code == 422, r.text
    again = (await client.get(URL, headers=headers)).json()
    assert (again["work_day_start"], again["work_day_end"]) == ("16:00:00", "00:00:00")


# --- reminders (#32) ----------------------------------------------------------

REMINDER_DEFAULTS = {
    "remind_task_due": True,
    "task_due_lead_minutes": 60,
    "remind_event_start": True,
    "event_start_lead_minutes": 15,
    "morning_plan": True,
    "evening_summary": True,
    "remind_habits": True,
    "habit_reminder_time": "20:00:00",
}


async def test_settings_reminder_defaults(client, user):
    r = await client.get(URL, headers=user["headers"])
    assert r.status_code == 200, r.text
    assert {k: r.json().get(k) for k in REMINDER_DEFAULTS} == REMINDER_DEFAULTS


async def test_patch_reminder_settings(client, user):
    r = await client.patch(
        URL, json={"task_due_lead_minutes": 30, "morning_plan": False}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text

    again = (await client.get(URL, headers=user["headers"])).json()
    assert {k: again.get(k) for k in REMINDER_DEFAULTS} == {
        **REMINDER_DEFAULTS,
        "task_due_lead_minutes": 30,
        "morning_plan": False,
    }


@pytest.mark.parametrize("field", ["task_due_lead_minutes", "event_start_lead_minutes"])
@pytest.mark.parametrize(("value", "status"), [(0, 422), (1, 200), (1440, 200), (1441, 422)])
async def test_reminder_lead_bounds(client, user, field, value, status):
    r = await client.patch(URL, json={field: value}, headers=user["headers"])
    assert r.status_code == status, r.text
    if status == 200:
        assert (await client.get(URL, headers=user["headers"])).json()[field] == value


@pytest.mark.parametrize("field", list(REMINDER_DEFAULTS))
async def test_reminder_fields_not_null(client, user, field):
    r = await client.patch(URL, json={field: None}, headers=user["headers"])
    assert r.status_code == 422, r.text


async def test_patch_habit_reminder_time(client, user):
    r = await client.patch(URL, json={"habit_reminder_time": "07:30"}, headers=user["headers"])
    assert r.status_code == 200, r.text

    assert (await client.get(URL, headers=user["headers"])).json()["habit_reminder_time"] == (
        "07:30:00"
    )


@pytest.mark.parametrize("value", ["25:00", "07:30+02:00", "soon"])
async def test_habit_reminder_time_must_be_a_minute_of_the_day(client, user, value):
    r = await client.patch(URL, json={"habit_reminder_time": value}, headers=user["headers"])
    assert r.status_code == 422, r.text


FRONTEND_DEFAULTS = Path(__file__).resolve().parent.parent / (
    "frontend/src/features/settings/defaults.ts"
)


def _frontend_defaults() -> dict:
    """SETTINGS_DEFAULTS from the frontend, one `key: value,` per line."""
    source = FRONTEND_DEFAULTS.read_text(encoding="utf-8")
    block = re.search(r"SETTINGS_DEFAULTS = \{\n(.*?)\n\} as const", source, re.S)
    assert block is not None, "SETTINGS_DEFAULTS not found in defaults.ts"
    pairs = re.findall(r"^\s*(\w+): (.+),$", block.group(1), re.M)
    return {key: json.loads(value) for key, value in pairs}


async def test_the_defaults_the_frontend_shows_are_a_new_users(client, user):
    """Settings → Reminders says each field's default (#360): it must be what
    a new account gets, or the hint would put back a wrong value."""
    defaults = _frontend_defaults()
    assert set(defaults) == {
        "task_due_lead_minutes",
        "event_start_lead_minutes",
        "habit_reminder_time",
        "work_day_start",
        "work_day_end",
        "work_days",
    }

    # The card says the days as "first to last" (DEFAULT_WORK_DAYS_TEXT):
    # true only while they run in a row.
    days = defaults["work_days"]
    assert days == list(range(days[0], days[-1] + 1)), "work_days are not in a row"

    settings = (await client.get(URL, headers=user["headers"])).json()

    for key, value in defaults.items():
        given = settings[key]
        if key.endswith(("_time", "_start", "_end")):
            given = given[:5]  # "20:00:00" from the API, "20:00" in the hint
        assert given == value, key
