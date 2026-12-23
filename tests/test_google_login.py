"""Signing in and up with Google (#209), and Settings → Sign-in methods,
through the API against tests/google_fake.py."""

import json
import time
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.encryption import decrypt_state, encrypt_state
from app.modules.integrations import google
from app.modules.mail.messages import MailKind
from app.modules.notifications.models import Notification
from app.modules.users.models import User
from tests.google_fake import CLIENT_ID, CLIENT_SECRET, LOGIN_REDIRECT_URI, SIGNING_KEY

API = "/api/v1"
NEW_PASSWORD = "marble-heron-lantern-58"


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


async def _start(client, headers=None, path="/auth/google/authorize") -> dict:
    r = await client.post(f"{API}{path}", headers=headers or {})
    assert r.status_code == 200, r.text
    return r.json()


async def _sign_in(client, fake, **change):
    """Start, agree on Google's page, and come back: the callback's answer."""
    started = await _start(client)
    code, state = fake.consent(started["url"])
    body = {"code": code, "state": state, "binding": started["binding"]} | change
    return await client.post(f"{API}/auth/google/callback", json=body)


async def _me(client, token: str) -> dict:
    r = await client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text
    return r.json()


async def _verify(sessions, user_id: int) -> None:
    async with sessions() as s:
        await s.execute(update(User).where(User.id == user_id).values(email_verified_at=func.now()))
        await s.commit()


async def _mails(sessions, user_id: int) -> list[str]:
    async with sessions() as s:
        rows = await s.scalars(
            select(Notification.type)
            .where(Notification.user_id == user_id)
            .order_by(Notification.id)
        )
        return list(rows)


async def _links(db_engine) -> list:
    async with db_engine.connect() as conn:
        return list(
            await conn.execute(text("SELECT user_id, account_id, email FROM google_logins"))
        )


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def _google_user(client, fake, email="ann@gmail.com", account="1001") -> dict:
    """A user who signed up with Google and has no password."""
    fake.account, fake.email = account, email
    r = await _sign_in(client, fake)
    assert r.status_code == 200, r.text
    token = r.json()["access_token"]
    return {"id": (await _me(client, token))["id"], "headers": _headers(token), "email": email}


# --- availability and Google's page ------------------------------------------


async def test_the_status_says_whether_google_is_configured(client, google_configured):
    assert (await client.get(f"{API}/auth/google/status")).json() == {"enabled": True}


async def test_without_google_there_is_no_sign_in(client):
    assert (await client.get(f"{API}/auth/google/status")).json() == {"enabled": False}
    r = await client.post(f"{API}/auth/google/authorize")
    assert r.status_code == 503


async def test_the_page_asks_only_who_the_user_is_with_pkce_and_a_nonce(client, fake):
    started = await _start(client)

    asked = {k: v[0] for k, v in parse_qs(urlsplit(started["url"]).query).items()}
    assert asked["scope"].split() == ["openid", "email", "profile"]
    assert asked["redirect_uri"] == LOGIN_REDIRECT_URI
    assert asked["access_type"] == "online"
    assert asked["code_challenge_method"] == "S256"
    assert len(asked["nonce"]) >= 16
    assert CLIENT_SECRET not in started["url"]
    # The binding stays in the browser: the state holds only its hash.
    assert started["binding"] not in decrypt_state(asked["state"])


# --- signing up and in -------------------------------------------------------


async def test_a_new_google_account_signs_up_with_a_confirmed_address_and_no_password(
    client, fake, db_engine, sessions, mail_server
):
    r = await _sign_in(client, fake)

    assert r.status_code == 200, r.text
    me = await _me(client, r.json()["access_token"])
    assert me["email"] == "ann@gmail.com"
    assert me["email_verified_at"] is not None
    [link] = await _links(db_engine)
    assert (link.user_id, link.account_id, link.email) == (me["id"], "1001", "ann@gmail.com")
    methods = await client.get(
        f"{API}/auth/sign-in-methods", headers=_headers(r.json()["access_token"])
    )
    assert methods.json()["password"] is False
    assert methods.json()["google"]["email"] == "ann@gmail.com"
    # No confirmation email: Google vouched for the address.
    assert await _mails(sessions, me["id"]) == []


async def test_the_same_google_account_signs_in_to_the_same_user(client, fake, db_engine):
    first = await _google_user(client, fake)

    again = await _sign_in(client, fake)

    assert again.status_code == 200, again.text
    assert (await _me(client, again.json()["access_token"]))["id"] == first["id"]
    assert len(await _links(db_engine)) == 1


async def test_the_account_is_found_by_its_id_even_after_its_address_changed(
    client, fake, db_engine
):
    first = await _google_user(client, fake)
    fake.email = "ann.new@gmail.com"

    again = await _sign_in(client, fake)

    assert (await _me(client, again.json()["access_token"]))["id"] == first["id"]
    [link] = await _links(db_engine)
    assert link.email == "ann.new@gmail.com"  # shown in Settings


async def test_an_address_google_gives_later_is_kept_for_settings(client, fake, db_engine):
    """A sign-in whose address could not be kept (NULL) fills it later."""
    await _google_user(client, fake)
    async with db_engine.begin() as conn:
        await conn.execute(text("UPDATE google_logins SET email = NULL"))

    await _sign_in(client, fake)

    [link] = await _links(db_engine)
    assert link.email == "ann@gmail.com"


async def test_a_sign_up_whose_google_account_was_just_added_elsewhere_keeps_no_user(
    client, fake, user, db_engine, monkeypatch
):
    """The same Google account is added to another user from Settings while
    it signs up: the sign-in goes to that user, and no user without a way in
    is left holding the address."""
    from app.modules.google_login import service

    real_insert = service._insert_link

    async def added_elsewhere_first(session, user_id, who):
        async with db_engine.begin() as conn:
            await conn.execute(
                text("INSERT INTO google_logins (user_id, account_id) VALUES (:u, :a)"),
                {"u": user["id"], "a": who.account_id},
            )
        return await real_insert(session, user_id, who)

    monkeypatch.setattr(service, "_insert_link", added_elsewhere_first)
    r = await _sign_in(client, fake)

    assert r.status_code == 200, r.text
    assert (await _me(client, r.json()["access_token"]))["id"] == user["id"]
    async with db_engine.connect() as conn:
        left = await conn.scalar(text("SELECT count(*) FROM users WHERE email = 'ann@gmail.com'"))
    assert left == 0


async def test_the_address_is_stored_in_lower_case(client, fake):
    fake.email = "Ann.Smith@Gmail.com"
    r = await _sign_in(client, fake)
    assert (await _me(client, r.json()["access_token"]))["email"] == "ann.smith@gmail.com"


async def test_a_google_account_without_a_confirmed_address_signs_nobody_up(
    client, fake, db_engine
):
    fake.email_verified = False
    r = await _sign_in(client, fake)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "google_email_unverified"
    assert await _links(db_engine) == []


async def test_a_google_account_without_an_address_signs_nobody_up(client, fake):
    fake.email = None
    r = await _sign_in(client, fake)
    assert r.json()["error"]["code"] == "google_email_unverified"


async def test_a_google_only_user_cannot_log_in_with_a_password(client, fake):
    await _google_user(client, fake)
    r = await client.post(
        f"{API}/auth/login", json={"email": "ann@gmail.com", "password": "anything-at-all"}
    )
    assert r.status_code == 401


# --- linking to an account that has the address ------------------------------


async def _password_user(client, email="ann@gmail.com", password="tram-violet-36") -> dict:
    r = await client.post(f"{API}/auth/register", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    login = await client.post(f"{API}/auth/login", json={"email": email, "password": password})
    return {"id": r.json()["id"], "headers": _headers(login.json()["access_token"])}


async def test_a_confirmed_account_with_the_address_is_linked_and_its_owner_told(
    client, fake, sessions, db_engine, mail_server
):
    owner = await _password_user(client)
    await _verify(sessions, owner["id"])

    r = await _sign_in(client, fake)

    assert r.status_code == 200, r.text
    assert (await _me(client, r.json()["access_token"]))["id"] == owner["id"]
    assert [link.user_id for link in await _links(db_engine)] == [owner["id"]]
    assert MailKind.GOOGLE_LINKED in await _mails(sessions, owner["id"])
    # The password still logs in.
    login = await client.post(
        f"{API}/auth/login", json={"email": "ann@gmail.com", "password": "tram-violet-36"}
    )
    assert login.status_code == 200


async def test_an_account_whose_address_nobody_confirmed_is_not_linked(client, fake, db_engine):
    """Whoever registered it may not own the address, and knows its
    password: linking would let them into the owner's account."""
    await _password_user(client)

    r = await _sign_in(client, fake)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "account_not_confirmed"
    assert await _links(db_engine) == []


async def test_an_address_google_is_not_the_authority_for_is_linked_only_from_settings(
    client, fake, sessions, db_engine
):
    """Google checked that address's mailbox once, maybe long ago; it may be
    the TaskFlow user's by now."""
    owner = await _password_user(client, email="ann@example.com")
    await _verify(sessions, owner["id"])
    fake.email = "ann@example.com"

    r = await _sign_in(client, fake)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "google_link_from_settings"
    assert await _links(db_engine) == []
    assert (await _link(client, fake, owner)).status_code == 200


async def test_a_google_workspace_address_is_linked_by_email(client, fake, sessions):
    owner = await _password_user(client, email="ann@example.com")
    await _verify(sessions, owner["id"])
    fake.email, fake.hosted_domain = "ann@example.com", "example.com"

    r = await _sign_in(client, fake)

    assert (await _me(client, r.json()["access_token"]))["id"] == owner["id"]


async def test_a_new_user_signs_up_with_any_address_google_confirmed(client, fake):
    fake.email = "ann@example.com"
    assert (await _sign_in(client, fake)).status_code == 200


async def test_an_unconfirmed_google_address_links_to_nobody(client, fake, sessions, db_engine):
    owner = await _password_user(client)
    await _verify(sessions, owner["id"])
    fake.email_verified = False

    r = await _sign_in(client, fake)

    assert r.json()["error"]["code"] == "google_email_unverified"
    assert await _links(db_engine) == []


async def test_an_account_that_signs_in_with_another_google_account_is_not_relinked(
    client, fake, sessions
):
    await _google_user(client, fake, account="1001")
    fake.account = "2002"  # another Google account now has the address

    r = await _sign_in(client, fake)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "google_mismatch"


# --- what the callback refuses -----------------------------------------------


async def test_a_callback_from_another_browser_signs_nobody_in(client, fake, db_engine):
    """Login CSRF: someone else's code and state, without their binding."""
    r = await _sign_in(client, fake, binding="the-victims-browser-has-another")

    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_google_sign_in"
    assert await _links(db_engine) == []


async def test_a_made_up_or_expired_state_is_refused(client, fake, monkeypatch):
    started = await _start(client)
    code, state = fake.consent(started["url"])
    made_up = {"code": code, "state": "not-a-state", "binding": started["binding"]}
    assert (await client.post(f"{API}/auth/google/callback", json=made_up)).status_code == 400

    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + 601)
    late = {"code": code, "state": state, "binding": started["binding"]}
    assert (await client.post(f"{API}/auth/google/callback", json=late)).status_code == 400


async def test_a_calendar_state_is_no_sign_in_state(client, fake, user):
    calendar = await client.post(
        f"{API}/integrations/google-calendar/authorize", headers=user["headers"]
    )
    code, state = fake.consent(calendar.json()["url"])

    r = await client.post(
        f"{API}/auth/google/callback", json={"code": code, "state": state, "binding": "x"}
    )
    assert r.status_code == 400


async def test_a_sign_in_state_connects_no_calendar(client, fake, user):
    started = await _start(client, user["headers"], "/auth/google/link/authorize")
    code, state = fake.consent(started["url"])

    r = await client.post(
        f"{API}/integrations/google-calendar/callback",
        headers=user["headers"],
        json={"code": code, "state": state},
    )
    assert r.status_code == 400


async def test_a_link_state_does_not_sign_in(client, fake, user):
    started = await _start(client, user["headers"], "/auth/google/link/authorize")
    code, state = fake.consent(started["url"])
    body = {"code": code, "state": state, "binding": started["binding"]}
    assert (await client.post(f"{API}/auth/google/callback", json=body)).status_code == 400


async def test_a_code_works_once(client, fake):
    started = await _start(client)
    code, state = fake.consent(started["url"])
    body = {"code": code, "state": state, "binding": started["binding"]}

    first = await client.post(f"{API}/auth/google/callback", json=body)
    second = await client.post(f"{API}/auth/google/callback", json=body)

    assert first.status_code == 200
    assert second.status_code == 400
    assert second.json()["error"]["code"] == "invalid_google_sign_in"


@pytest.mark.parametrize(
    "claims",
    [
        {"aud": "another-client.apps.googleusercontent.com"},
        {"iss": "https://evil.example.com"},
        {"exp": int(time.time()) - 3600},
        {"nonce": "another-sign-in"},
        {"nonce": None},
        {"sub": None},
    ],
)
async def test_an_id_token_not_made_for_this_sign_in_is_refused(client, fake, db_engine, claims):
    fake.odd_claims = claims
    r = await _sign_in(client, fake)

    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_google_token"
    assert await _links(db_engine) == []


async def test_an_id_token_with_a_forged_signature_is_refused(client, fake, db_engine):
    fake.forge = True
    r = await _sign_in(client, fake)

    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_google_token"
    assert await _links(db_engine) == []


async def test_googles_keys_are_fetched_once_and_kept(client, fake):
    await _google_user(client, fake)
    await _sign_in(client, fake)
    assert fake.certs_served == 1


async def test_kept_keys_serve_on_while_google_lists_none(client, fake, monkeypatch):
    """Google's certs endpoint is down once the kept keys are stale: they
    serve on, and the next try waits a minute, not every sign-in."""
    await _google_user(client, fake)
    monkeypatch.setattr(google, "_keys_expire", 0.0)
    monkeypatch.setattr(google, "_keys_fetched", 0.0)
    fake.certs_broken = 503

    first = await _sign_in(client, fake)
    second = await _sign_in(client, fake)

    assert (first.status_code, second.status_code) == (200, 200)
    assert fake.certs_served == 2  # the first fetch, and one failed try


async def test_without_any_keys_a_certs_outage_is_a_502(client, fake):
    fake.certs_broken = 503
    assert (await _sign_in(client, fake)).status_code == 502


async def test_a_key_google_does_not_list_is_refused(fake):
    now = int(time.time())
    claims = {"iss": "https://accounts.google.com", "aud": CLIENT_ID, "sub": "1", "iat": now}
    token = jwt.encode(
        claims | {"exp": now + 60, "nonce": "n"},
        SIGNING_KEY,
        algorithm="RS256",
        headers={"kid": "unknown-key"},
    )
    with pytest.raises(google.InvalidIdToken):
        await google.verify_id_token(token, "n")


async def test_google_down_is_a_502(client, fake):
    fake.broken = 500
    assert (await _sign_in(client, fake)).status_code == 502


async def test_the_sign_in_start_counts_against_the_login_limit(client, fake, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_PER_IP", 2)
    codes = [(await client.post(f"{API}/auth/google/authorize")).status_code for _ in range(3)]
    assert codes == [200, 200, 429]


async def test_the_callback_counts_against_the_login_limit(client, fake, monkeypatch):
    """One state with made-up codes, each a request to Google."""
    from app.core.config import settings

    started = await _start(client)
    _, state = fake.consent(started["url"])
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_PER_IP", 2)
    body = {"code": "4/made-up", "state": state, "binding": started["binding"]}
    codes = [
        (await client.post(f"{API}/auth/google/callback", json=body)).status_code for _ in range(3)
    ]
    assert codes == [400, 400, 429]


# --- Settings: adding and removing Google -----------------------------------


async def _link(client, fake, user, start=None, **change):
    """Start from Settings, agree on Google's page, and come back. `start`
    is the body of the start: the password or a code with two-step login
    on (#395)."""
    r = await client.post(f"{API}/auth/google/link/authorize", headers=user["headers"], json=start)
    assert r.status_code == 200, r.text
    started = r.json()
    code, state = fake.consent(started["url"])
    body = {"code": code, "state": state, "binding": started["binding"]} | change
    return await client.post(f"{API}/auth/google/link/callback", headers=user["headers"], json=body)


async def test_a_password_user_adds_google_and_signs_in_with_it(
    client, fake, user, sessions, mail_server
):
    fake.email = "someone.else@gmail.com"  # any address: the user is logged in

    r = await _link(client, fake, user)

    assert r.status_code == 200, r.text
    assert r.json()["password"] is True
    assert r.json()["google"]["email"] == "someone.else@gmail.com"
    assert MailKind.GOOGLE_LINKED in await _mails(sessions, user["id"])
    signed_in = await _sign_in(client, fake)
    assert (await _me(client, signed_in.json()["access_token"]))["id"] == user["id"]


async def test_only_the_user_who_started_can_finish_adding(client, fake, user, other_user):
    started = await _start(client, user["headers"], "/auth/google/link/authorize")
    code, state = fake.consent(started["url"])
    body = {"code": code, "state": state, "binding": started["binding"]}

    r = await client.post(
        f"{API}/auth/google/link/callback", headers=other_user["headers"], json=body
    )
    assert r.status_code == 400


async def test_a_google_account_of_another_user_is_not_added(client, fake, user):
    await _google_user(client, fake, email="ann@gmail.com", account="1001")

    r = await _link(client, fake, user)

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "google_taken"


async def test_a_second_google_account_is_not_added(client, fake, user, db_engine):
    assert (await _link(client, fake, user)).status_code == 200
    fake.account = "2002"

    r = await _link(client, fake, user)

    assert r.json()["error"]["code"] == "google_already_linked"
    assert [link.account_id for link in await _links(db_engine)] == ["1001"]


async def test_adding_after_every_session_ended_is_refused(client, fake, user, db_engine):
    started = await _start(client, user["headers"], "/auth/google/link/authorize")
    code, state = fake.consent(started["url"])
    other = await client.post(
        f"{API}/auth/login", json={"email": user["email"], "password": user["password"]}
    )
    await client.post(f"{API}/auth/logout-all", headers=_headers(other.json()["access_token"]))

    r = await client.post(
        f"{API}/auth/google/link/callback",
        headers=user["headers"],
        json={"code": code, "state": state, "binding": started["binding"]},
    )
    assert r.status_code == 401
    assert await _links(db_engine) == []


async def test_a_password_user_removes_google(client, fake, user, db_engine):
    await _link(client, fake, user)

    r = await client.delete(f"{API}/auth/google/link", headers=user["headers"])

    assert r.status_code == 204
    assert await _links(db_engine) == []


async def test_a_removed_google_account_does_not_sign_in_again_by_its_email(
    client, fake, sessions, db_engine
):
    """Removing Google must stop that Google account, not last until its next
    sign-in links it again by the same address."""
    owner = await _password_user(client)
    await _verify(sessions, owner["id"])
    assert (await _sign_in(client, fake)).status_code == 200  # linked by email

    await client.delete(f"{API}/auth/google/link", headers=owner["headers"])
    again = await _sign_in(client, fake)

    assert again.status_code == 409
    assert again.json()["error"]["code"] == "google_removed"
    assert await _links(db_engine) == []
    # Settings adds it again, and from then on it signs in.
    assert (await _link(client, fake, owner)).status_code == 200
    assert (await _sign_in(client, fake)).status_code == 200


async def test_google_removed_by_logging_out_everywhere_does_not_come_back_by_email(
    client, fake, sessions
):
    owner = await _password_user(client)
    await _verify(sessions, owner["id"])
    await _sign_in(client, fake)

    await client.post(f"{API}/auth/logout-all", headers=owner["headers"])

    assert (await _sign_in(client, fake)).json()["error"]["code"] == "google_removed"


async def test_a_user_without_a_password_cannot_remove_google(client, fake, db_engine):
    ann = await _google_user(client, fake)

    r = await client.delete(f"{API}/auth/google/link", headers=ann["headers"])

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "last_sign_in_method"
    assert len(await _links(db_engine)) == 1


async def test_removing_when_nothing_is_linked_is_fine(client, user):
    assert (
        await client.delete(f"{API}/auth/google/link", headers=user["headers"])
    ).status_code == 204


# --- a first password ---------------------------------------------------------


async def test_a_google_user_sets_a_password_then_logs_in_with_it_and_can_remove_google(
    client, fake, sessions, mail_server
):
    ann = await _google_user(client, fake)

    r = await client.post(
        f"{API}/auth/set-password", headers=ann["headers"], json={"new_password": NEW_PASSWORD}
    )

    assert r.status_code == 204, r.text
    login = await client.post(
        f"{API}/auth/login", json={"email": "ann@gmail.com", "password": NEW_PASSWORD}
    )
    assert login.status_code == 200
    # Sessions stay: nothing was taken away.
    assert (await client.get(f"{API}/users/me", headers=ann["headers"])).status_code == 200
    assert MailKind.PASSWORD_SET in await _mails(sessions, ann["id"])
    assert (
        await client.delete(f"{API}/auth/google/link", headers=ann["headers"])
    ).status_code == 204


async def test_a_password_is_not_set_once_every_session_ended_meanwhile(
    client, fake, db_engine, monkeypatch
):
    """Log out everywhere lands after the request's token was checked: the
    password is not set (#313), or it would outlive the logout."""
    from app.modules.auth import passwords

    ann = await _google_user(client, fake)
    check = passwords.check_new

    async def logout_meanwhile(password, email):
        async with db_engine.begin() as conn:
            await conn.execute(
                text("UPDATE users SET token_version = token_version + 1 WHERE id = :id"),
                {"id": ann["id"]},
            )
        await check(password, email)

    monkeypatch.setattr(passwords, "check_new", logout_meanwhile)
    r = await client.post(
        f"{API}/auth/set-password", headers=ann["headers"], json={"new_password": NEW_PASSWORD}
    )

    assert r.status_code == 401
    async with db_engine.connect() as conn:
        stored = await conn.scalar(
            text("SELECT password_hash FROM users WHERE id = :id"), {"id": ann["id"]}
        )
    assert stored is None


async def test_setting_a_password_over_one_is_refused(client, user):
    r = await client.post(
        f"{API}/auth/set-password", headers=user["headers"], json={"new_password": NEW_PASSWORD}
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "has_password"


async def test_a_first_password_follows_the_rules_of_registration(client, fake):
    ann = await _google_user(client, fake)
    r = await client.post(
        f"{API}/auth/set-password", headers=ann["headers"], json={"new_password": "password123"}
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "weak_password"


async def test_a_google_user_has_no_password_to_change(client, fake):
    ann = await _google_user(client, fake)
    r = await client.post(
        f"{API}/auth/change-password",
        headers=ann["headers"],
        json={"current_password": "", "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "no_password"


# --- ending every session -----------------------------------------------------


async def test_logging_out_everywhere_removes_google_from_a_user_with_a_password(
    client, fake, user, db_engine
):
    """A stolen token may have added the thief's Google account (#313)."""
    await _link(client, fake, user)

    await client.post(f"{API}/auth/logout-all", headers=user["headers"])

    assert await _links(db_engine) == []


async def test_logging_out_everywhere_keeps_google_for_a_user_without_a_password(
    client, fake, db_engine
):
    ann = await _google_user(client, fake)

    await client.post(f"{API}/auth/logout-all", headers=ann["headers"])

    assert len(await _links(db_engine)) == 1
    assert (await _sign_in(client, fake)).status_code == 200


async def test_a_password_change_removes_google(client, fake, user, db_engine):
    await _link(client, fake, user)
    r = await client.post(
        f"{API}/auth/change-password",
        headers=user["headers"],
        json={"current_password": user["password"], "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200, r.text
    assert await _links(db_engine) == []


async def test_a_google_sign_in_does_not_connect_the_calendar(client, fake):
    ann = await _google_user(client, fake)
    status = await client.get(f"{API}/integrations/google-calendar", headers=ann["headers"])
    assert status.json()["status"] is None


def test_the_login_state_says_its_purpose(google_configured):
    from app.modules.google_login import service

    started = service.start(service.LOGIN)
    state = parse_qs(urlsplit(started.url).query)["state"][0]
    assert json.loads(decrypt_state(state))["purpose"] == "login"
    # A state of the same key without a purpose is refused, not a crash.
    with pytest.raises(service.InvalidState):
        service._open(encrypt_state(json.dumps({"user_id": None})), "b", service.LOGIN, None)


def test_the_calendar_refuses_a_state_with_a_purpose(google_configured):
    """Defence in depth: Google would refuse the code anyway, as the
    redirect address differs."""
    from app.modules.integrations import service as calendar

    state = encrypt_state(json.dumps({"purpose": "link", "user_id": 1, "verifier": "v"}))
    with pytest.raises(calendar.InvalidState):
        calendar._verifier(state, 1)


async def _reset_token(sessions, user_id: int) -> str:
    from app.modules.mail import service as mail_service
    from app.modules.mail.models import EmailTokenPurpose

    async with sessions() as s:
        user = await s.get(User, user_id)
        token = await mail_service.issue_token(s, user, EmailTokenPurpose.RESET_PASSWORD)
        await s.commit()
    return token


async def test_a_password_reset_removes_google(client, fake, user, sessions, db_engine):
    """Whoever resets may be the owner taking the account back (#313)."""
    await _link(client, fake, user)
    token = await _reset_token(sessions, user["id"])

    r = await client.post(
        f"{API}/auth/reset-password", json={"token": token, "new_password": NEW_PASSWORD}
    )

    assert r.status_code == 204, r.text
    assert await _links(db_engine) == []


async def test_a_google_user_who_resets_a_password_keeps_the_password_not_google(
    client, fake, sessions, db_engine
):
    """Forgot password gives a Google-only user a password, and ends every
    session: Google sign-in goes, as Settings adds it back."""
    ann = await _google_user(client, fake)
    token = await _reset_token(sessions, ann["id"])

    await client.post(
        f"{API}/auth/reset-password", json={"token": token, "new_password": NEW_PASSWORD}
    )

    assert await _links(db_engine) == []
    login = await client.post(
        f"{API}/auth/login", json={"email": "ann@gmail.com", "password": NEW_PASSWORD}
    )
    assert login.status_code == 200
    assert (await _sign_in(client, fake)).json()["error"]["code"] == "google_removed"
