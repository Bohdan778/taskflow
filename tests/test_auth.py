from datetime import UTC, datetime, timedelta


async def test_register_returns_user_without_password(client):
    r = await client.post(
        "/api/v1/auth/register", json={"email": "a@example.com", "password": "password123"}
    )
    assert r.status_code == 201
    body = r.json()
    assert body["email"] == "a@example.com"
    assert "password" not in body and "password_hash" not in body


async def test_user_created_at_is_an_instant_with_its_offset(client):
    """created_at carries its offset like every other time in the API, and
    it is the moment of registration, not the database server's local time
    read as if it had no zone (#183)."""
    before = datetime.now(UTC)
    credentials = {"email": "t@example.com", "password": "password123"}
    registered = await client.post("/api/v1/auth/register", json=credentials)
    token = (await client.post("/api/v1/auth/login", json=credentials)).json()["access_token"]
    me = await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})

    for value in (registered.json()["created_at"], me.json()["created_at"]):
        created = datetime.fromisoformat(value)
        assert created.tzinfo is not None, f"{value} has no timezone"
        assert abs(created - before) < timedelta(minutes=1)


async def test_register_duplicate_email_conflicts(client, user):
    r = await client.post(
        "/api/v1/auth/register", json={"email": user["email"], "password": "password123"}
    )
    assert r.status_code == 409


async def test_register_validates_input(client):
    short = await client.post(
        "/api/v1/auth/register", json={"email": "a@example.com", "password": "short"}
    )
    bad_email = await client.post(
        "/api/v1/auth/register", json={"email": "not-an-email", "password": "password123"}
    )
    assert short.status_code == 422
    assert bad_email.status_code == 422


async def test_login_returns_bearer_token(client, user):
    r = await client.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": user["password"]}
    )
    assert r.status_code == 200
    assert r.json()["token_type"] == "bearer"
    assert r.json()["access_token"]


async def test_login_wrong_password_or_unknown_user_is_401(client, user):
    wrong = await client.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": "wrong-password"}
    )
    unknown = await client.post(
        "/api/v1/auth/login", json={"email": "nobody@example.com", "password": "password123"}
    )
    assert wrong.status_code == 401
    assert unknown.status_code == 401


async def test_protected_endpoint_requires_valid_token(client):
    no_token = await client.get("/api/v1/tasks")
    bad_token = await client.get("/api/v1/tasks", headers={"Authorization": "Bearer garbage"})
    assert no_token.status_code in (401, 403)
    assert bad_token.status_code == 401
