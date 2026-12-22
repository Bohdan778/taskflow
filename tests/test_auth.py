from datetime import UTC, datetime, timedelta

from sqlalchemy import text


async def test_register_returns_user_without_password(client):
    r = await client.post(
        "/api/v1/auth/register", json={"email": "a@example.com", "password": "tram-violet-36"}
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
    credentials = {"email": "t@example.com", "password": "tram-violet-36"}
    registered = await client.post("/api/v1/auth/register", json=credentials)
    token = (await client.post("/api/v1/auth/login", json=credentials)).json()["access_token"]
    me = await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})

    for value in (registered.json()["created_at"], me.json()["created_at"]):
        created = datetime.fromisoformat(value)
        assert created.tzinfo is not None, f"{value} has no timezone"
        assert abs(created - before) < timedelta(minutes=1)


async def test_register_duplicate_email_conflicts(client, user):
    r = await client.post(
        "/api/v1/auth/register", json={"email": user["email"], "password": "tram-violet-36"}
    )
    assert r.status_code == 409


async def test_register_conflicts_with_an_email_that_differs_only_in_case(client):
    """bob@ and Bob@ are one mailbox, so they are one account (#251)."""
    credentials = {"email": "bob@example.com", "password": "tram-violet-36"}
    assert (await client.post("/api/v1/auth/register", json=credentials)).status_code == 201

    again = await client.post(
        "/api/v1/auth/register", json={**credentials, "email": "Bob@Example.com"}
    )

    assert again.status_code == 409


async def test_register_stores_the_email_in_lower_case(client):
    r = await client.post(
        "/api/v1/auth/register", json={"email": " Bob@Example.COM ", "password": "tram-violet-36"}
    )

    assert r.status_code == 201
    assert r.json()["email"] == "bob@example.com"


async def test_login_accepts_the_email_in_any_case(client, user):
    r = await client.post(
        "/api/v1/auth/login", json={"email": "USER@Example.com", "password": user["password"]}
    )

    assert r.status_code == 200, r.text


async def test_login_finds_an_account_stored_before_emails_were_lower_cased(client, db_engine):
    """A user registered before #251 may have upper-case letters stored: the
    migration keeps the address as it was, and login still finds it."""
    from app.core.security import hash_password

    async with db_engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO users (email, password_hash) VALUES (:email, :hash)"),
            {"email": "Old@example.com", "hash": await hash_password("tram-violet-36")},
        )

    r = await client.post(
        "/api/v1/auth/login", json={"email": "old@example.com", "password": "tram-violet-36"}
    )

    assert r.status_code == 200, r.text


async def test_register_validates_input(client):
    short = await client.post(
        "/api/v1/auth/register", json={"email": "a@example.com", "password": "short"}
    )
    bad_email = await client.post(
        "/api/v1/auth/register", json={"email": "not-an-email", "password": "tram-violet-36"}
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
        "/api/v1/auth/login", json={"email": "nobody@example.com", "password": "tram-violet-36"}
    )
    assert wrong.status_code == 401
    assert unknown.status_code == 401


async def test_a_huge_password_is_refused_before_it_is_hashed(client, user):
    """Login and a password change cap what they hash (#241); 1024 is far
    above the 128 a new password may have, so no account is cut off."""
    huge = "x" * 1025
    r = await client.post("/api/v1/auth/login", json={"email": user["email"], "password": huge})
    assert r.status_code == 422
    r = await client.post(
        "/api/v1/auth/change-password",
        json={"current_password": huge, "new_password": "new-password-1"},
        headers=user["headers"],
    )
    assert r.status_code == 422


async def test_protected_endpoint_requires_valid_token(client):
    no_token = await client.get("/api/v1/tasks")
    bad_token = await client.get("/api/v1/tasks", headers={"Authorization": "Bearer garbage"})
    assert no_token.status_code in (401, 403)
    assert bad_token.status_code == 401


class _CountingHasher:
    """Delegates to the real hasher, counts hashes and records the hash each
    verify got."""

    def __init__(self, inner):
        self.inner = inner
        self.hashed = 0
        self.verified: list[str] = []

    def __getattr__(self, name):
        return getattr(self.inner, name)

    def hash(self, password):
        self.hashed += 1
        return self.inner.hash(password)

    def verify(self, password_hash, password):
        self.verified.append(password_hash)
        return self.inner.verify(password_hash, password)


async def test_login_with_an_unknown_email_verifies_a_password_too(client, user, monkeypatch):
    """Without a hash to check, a wrong email would answer at once and a wrong
    password only after Argon2: the time would tell which emails are
    registered (#254). An unknown email checks the password against a hash
    with the same parameters as a real one."""
    import app.core.security as security

    hasher = _CountingHasher(security.ph)
    monkeypatch.setattr(security, "ph", hasher)

    unknown = await client.post(
        "/api/v1/auth/login", json={"email": "nobody@example.com", "password": "tram-violet-36"}
    )

    assert unknown.status_code == 401
    assert len(hasher.verified) == 1
    assert not hasher.inner.check_needs_rehash(hasher.verified[0])

    wrong = await client.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": "wrong-password"}
    )
    assert wrong.status_code == 401
    assert len(hasher.verified) == 2


async def test_unknown_emails_reuse_one_hash(client, monkeypatch):
    """Making the hash takes as long as verifying it: made on every unknown
    email, it would make those logins twice as slow as a wrong password, and
    the time would tell again (#254)."""
    import app.core.security as security

    hasher = _CountingHasher(security.ph)
    monkeypatch.setattr(security, "ph", hasher)

    for email in ("nobody@example.com", "nobody-else@example.com"):
        r = await client.post(
            "/api/v1/auth/login", json={"email": email, "password": "tram-violet-36"}
        )
        assert r.status_code == 401

    assert hasher.hashed == 1
    assert len(hasher.verified) == 2


async def test_the_hash_for_unknown_emails_is_made_at_startup(client, monkeypatch):
    """Made on the first unknown email, that login would take a hash and a
    verify, twice as long as a wrong password, after every start and in every
    worker (#254)."""
    import app.core.security as security
    from app.main import app

    hasher = _CountingHasher(security.ph)
    monkeypatch.setattr(security, "ph", hasher)

    async with app.router.lifespan_context(app):
        made_at_startup = hasher.hashed
        r = await client.post(
            "/api/v1/auth/login", json={"email": "nobody@example.com", "password": "tram-violet-36"}
        )

    assert r.status_code == 401
    assert made_at_startup == 1
    assert hasher.hashed == 1
