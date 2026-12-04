"""UserSettings: GET/PATCH /api/v1/users/me/settings (issue #10)."""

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
