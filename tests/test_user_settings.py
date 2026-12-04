"""UserSettings: GET/PATCH /api/v1/users/me/settings (issue #10)."""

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
        "/api/v1/auth/register", json={"email": user["email"], "password": "password123"}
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
