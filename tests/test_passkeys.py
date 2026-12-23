"""Passkeys (#211): adding one in Settings, signing in with it, removing it,
and the rules around the last way in and ending every session, through the
API against the software authenticator of tests/passkey_fake.py."""

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.mail.messages import MailKind
from app.modules.notifications.models import Notification
from app.modules.passkeys import service
from app.modules.passkeys.models import PasskeyCeremony
from app.modules.users.models import User
from tests.passkey_fake import Authenticator, b64, unb64

API = "/api/v1"
NEW_PASSWORD = "marble-heron-lantern-58"


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def _start_adding(client, headers) -> dict:
    r = await client.post(f"{API}/auth/passkeys/register/options", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _finish_adding(client, headers, started, credential, **extra):
    body = {"ceremony": started["ceremony"], "credential": credential} | extra
    return await client.post(f"{API}/auth/passkeys/register", headers=headers, json=body)


async def _add(client, headers, authenticator=None, **extra) -> Authenticator:
    authenticator = authenticator or Authenticator()
    started = await _start_adding(client, headers)
    r = await _finish_adding(
        client, headers, started, authenticator.create(started["options"]), **extra
    )
    assert r.status_code == 201, r.text
    return authenticator


async def _start_login(client) -> dict:
    r = await client.post(f"{API}/auth/passkeys/login/options")
    assert r.status_code == 200, r.text
    return r.json()


async def _login(client, authenticator, started=None, **answer):
    started = started or await _start_login(client)
    body = {
        "ceremony": started["ceremony"],
        "credential": authenticator.get(started["options"], **answer),
    }
    return await client.post(f"{API}/auth/passkeys/login", json=body)


async def _me(client, token: str) -> dict:
    r = await client.get(f"{API}/users/me", headers=_headers(token))
    assert r.status_code == 200, r.text
    return r.json()


async def _passkeys(client, headers) -> list[dict]:
    r = await client.get(f"{API}/auth/passkeys", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _count(db_engine) -> int:
    async with db_engine.connect() as conn:
        return (await conn.execute(text("SELECT count(*) FROM passkeys"))).scalar_one()


def _code(r) -> str:
    return r.json()["error"]["code"]


# --- adding and signing in --------------------------------------------------


async def test_a_user_adds_a_passkey_and_signs_in_with_it_without_a_password(client, user):
    authenticator = await _add(client, user["headers"], name="  Work laptop  ")

    r = await _login(client, authenticator)

    assert r.status_code == 200, r.text
    assert (await _me(client, r.json()["access_token"]))["id"] == user["id"]
    [passkey] = await _passkeys(client, user["headers"])
    assert passkey["name"] == "Work laptop"
    assert passkey["last_used_at"] is not None
    assert passkey["backed_up"] is False


async def test_a_passkey_gets_a_name_when_none_is_given(client, user):
    await _add(client, user["headers"], Authenticator(synced=True))

    [passkey] = await _passkeys(client, user["headers"])
    assert passkey["name"] == "Passkey"
    assert passkey["backed_up"] is True


async def test_sign_in_methods_list_the_passkeys(client, user):
    await _add(client, user["headers"])

    r = await client.get(f"{API}/auth/sign-in-methods", headers=user["headers"])

    assert [p["name"] for p in r.json()["passkeys"]] == ["Passkey"]


async def test_the_options_ask_for_a_discoverable_passkey_and_a_verified_user(client, user):
    started = await _start_adding(client, user["headers"])
    options = started["options"]

    assert options["rp"] == {"id": settings.WEBAUTHN_RP_ID, "name": "TaskFlow"}
    assert options["user"]["name"] == user["email"]
    assert options["authenticatorSelection"]["residentKey"] == "required"
    assert options["authenticatorSelection"]["userVerification"] == "required"
    assert options["attestation"] == "none"
    login = (await _start_login(client))["options"]
    assert login["userVerification"] == "required"
    assert login["rpId"] == settings.WEBAUTHN_RP_ID
    assert login.get("allowCredentials", []) == []


async def test_a_second_passkey_has_the_same_user_handle_and_the_first_is_excluded(client, user):
    first = await _add(client, user["headers"])

    started = await _start_adding(client, user["headers"])

    assert unb64(started["options"]["user"]["id"]) == first.user_handle
    assert [c["id"] for c in started["options"]["excludeCredentials"]] == [b64(first.credential_id)]
    assert started["options"]["excludeCredentials"][0]["transports"] == ["hybrid", "internal"]


async def test_two_users_get_different_user_handles(client, user, other_user):
    mine = await _add(client, user["headers"])
    theirs = await _add(client, other_user["headers"])

    assert mine.user_handle != theirs.user_handle
    assert len(mine.user_handle) == 32


async def test_the_owner_with_a_confirmed_email_hears_of_a_new_passkey(
    client, user, sessions, mail_server
):
    async with sessions() as s:
        await s.execute(
            update(User).where(User.id == user["id"]).values(email_verified_at=func.now())
        )
        await s.commit()

    await _add(client, user["headers"])

    async with sessions() as s:
        kinds = list(
            await s.scalars(select(Notification.type).where(Notification.user_id == user["id"]))
        )
    assert MailKind.PASSKEY_ADDED in kinds


async def test_an_unconfirmed_address_gets_no_email(client, user, sessions, mail_server):
    await _add(client, user["headers"])

    async with sessions() as s:
        kinds = list(
            await s.scalars(select(Notification.type).where(Notification.user_id == user["id"]))
        )
    assert MailKind.PASSKEY_ADDED not in kinds


# --- what an answer must be -------------------------------------------------


async def test_a_ceremony_works_once(client, user):
    authenticator = Authenticator()
    started = await _start_adding(client, user["headers"])
    answer = authenticator.create(started["options"])
    assert (await _finish_adding(client, user["headers"], started, answer)).status_code == 201

    again = await _finish_adding(client, user["headers"], started, answer)

    assert again.status_code == 400
    assert _code(again) == "invalid_passkey_ceremony"
    login = await _start_login(client)
    body = {"ceremony": login["ceremony"], "credential": authenticator.get(login["options"])}
    assert (await client.post(f"{API}/auth/passkeys/login", json=body)).status_code == 200
    replay = await client.post(f"{API}/auth/passkeys/login", json=body)
    assert replay.status_code == 400
    assert _code(replay) == "invalid_passkey_ceremony"


async def test_a_refused_answer_uses_the_ceremony_up(client, user):
    authenticator = await _add(client, user["headers"])
    started = await _start_login(client)

    wrong = await _login(client, authenticator, started, origin="https://evil.example")
    right = await _login(client, authenticator, started)

    assert (wrong.status_code, _code(wrong)) == (400, "passkey_refused")
    assert (right.status_code, _code(right)) == (400, "invalid_passkey_ceremony")


async def test_an_answer_made_on_another_site_is_refused(client, user):
    authenticator = Authenticator()
    started = await _start_adding(client, user["headers"])
    r = await _finish_adding(
        client,
        user["headers"],
        started,
        authenticator.create(started["options"], origin="https://evil.example"),
    )
    assert (r.status_code, _code(r)) == (400, "passkey_refused")

    started = await _start_adding(client, user["headers"])
    r = await _finish_adding(
        client,
        user["headers"],
        started,
        authenticator.create(started["options"], rp_id="evil.example"),
    )
    assert (r.status_code, _code(r)) == (400, "passkey_refused")
    assert await _passkeys(client, user["headers"]) == []


async def test_a_sign_in_made_on_another_site_is_refused(client, user):
    authenticator = await _add(client, user["headers"])

    other_rp = await _login(client, authenticator, rp_id="evil.example")
    other_origin = await _login(client, authenticator, origin="https://localhost.evil.example")

    assert (other_rp.status_code, _code(other_rp)) == (400, "passkey_refused")
    assert (other_origin.status_code, _code(other_origin)) == (400, "passkey_refused")


async def test_a_passkey_made_without_verifying_the_user_is_refused(client, user):
    authenticator = Authenticator()
    started = await _start_adding(client, user["headers"])

    r = await _finish_adding(
        client, user["headers"], started, authenticator.create(started["options"], verified=False)
    )

    assert (r.status_code, _code(r)) == (400, "passkey_refused")


async def test_a_sign_in_without_verifying_the_user_is_refused(client, user):
    authenticator = await _add(client, user["headers"])

    r = await _login(client, authenticator, verified=False)

    assert (r.status_code, _code(r)) == (400, "passkey_refused")


async def test_a_sign_in_with_another_challenge_is_refused(client, user):
    authenticator = await _add(client, user["headers"])
    first, second = await _start_login(client), await _start_login(client)
    body = {"ceremony": second["ceremony"], "credential": authenticator.get(first["options"])}

    r = await client.post(f"{API}/auth/passkeys/login", json=body)

    assert (r.status_code, _code(r)) == (400, "passkey_refused")


async def test_a_signature_of_another_key_is_refused(client, user):
    authenticator = await _add(client, user["headers"])
    impostor = Authenticator()
    impostor.credential_id = authenticator.credential_id
    impostor.user_handle = authenticator.user_handle

    r = await _login(client, impostor)

    assert (r.status_code, _code(r)) == (400, "passkey_refused")


async def test_a_counter_that_goes_back_is_refused(client, user):
    authenticator = await _add(client, user["headers"])
    assert (await _login(client, authenticator, counter=5)).status_code == 200

    r = await _login(client, authenticator, counter=5)

    assert (r.status_code, _code(r)) == (400, "passkey_refused")
    assert (await _login(client, authenticator, counter=6)).status_code == 200


async def test_a_synced_passkey_signs_in_again_with_its_counter_at_zero(client, user):
    authenticator = await _add(client, user["headers"], Authenticator(synced=True))

    assert (await _login(client, authenticator)).status_code == 200
    assert (await _login(client, authenticator)).status_code == 200


async def test_another_user_handle_is_refused(client, user):
    authenticator = await _add(client, user["headers"])

    r = await _login(client, authenticator, user_handle=b"someone else")

    assert (r.status_code, _code(r)) == (400, "passkey_refused")


async def test_a_passkey_nobody_added_does_not_sign_in(client):
    stranger = Authenticator()
    stranger.user_handle = b"handle"

    r = await _login(client, stranger)

    assert (r.status_code, _code(r)) == (401, "unknown_passkey")


async def test_an_expired_ceremony_is_refused(client, user, sessions):
    authenticator = await _add(client, user["headers"])
    started = await _start_login(client)
    async with sessions() as s:
        await s.execute(
            update(PasskeyCeremony).values(expires_at=func.now() - text("interval '1 second'"))
        )
        await s.commit()

    r = await _login(client, authenticator, started)

    assert (r.status_code, _code(r)) == (400, "invalid_passkey_ceremony")


async def test_expired_ceremonies_are_deleted_on_the_way(client, sessions):
    await _start_login(client)
    async with sessions() as s:
        await s.execute(
            update(PasskeyCeremony).values(expires_at=func.now() - text("interval '1 second'"))
        )
        await s.commit()

    await _start_login(client)

    async with sessions() as s:
        assert await s.scalar(select(func.count()).select_from(PasskeyCeremony)) == 1


async def test_only_the_user_who_started_can_finish_adding(client, user, other_user):
    started = await _start_adding(client, user["headers"])

    r = await _finish_adding(
        client, other_user["headers"], started, Authenticator().create(started["options"])
    )

    assert (r.status_code, _code(r)) == (400, "invalid_passkey_ceremony")


async def test_a_login_ceremony_does_not_add_a_passkey(client, user):
    started = await _start_login(client)
    options = (await _start_adding(client, user["headers"]))["options"] | {
        "challenge": started["options"]["challenge"]
    }

    r = await _finish_adding(client, user["headers"], started, Authenticator().create(options))

    assert (r.status_code, _code(r)) == (400, "invalid_passkey_ceremony")


async def test_a_malformed_answer_is_refused(client, user):
    started = await _start_adding(client, user["headers"])
    r = await _finish_adding(client, user["headers"], started, {"id": "x", "rawId": "%%%"})
    assert (r.status_code, _code(r)) == (400, "passkey_refused")

    login = await _start_login(client)
    body = {"ceremony": login["ceremony"], "credential": {"id": "x", "rawId": "x", "response": 1}}
    r = await client.post(f"{API}/auth/passkeys/login", json=body)
    assert (r.status_code, _code(r)) == (400, "passkey_refused")


async def test_a_huge_answer_is_refused_before_it_is_read(client, user):
    started = await _start_adding(client, user["headers"])

    r = await _finish_adding(client, user["headers"], started, {"padding": "x" * 40_000})

    assert r.status_code == 422


async def test_the_same_passkey_is_not_added_twice(client, user, other_user):
    authenticator = await _add(client, user["headers"])

    started = await _start_adding(client, other_user["headers"])
    r = await _finish_adding(
        client, other_user["headers"], started, authenticator.create(started["options"])
    )

    assert (r.status_code, _code(r)) == (409, "passkey_taken")


async def test_a_user_has_at_most_max_passkeys(client, user, monkeypatch):
    monkeypatch.setattr(service, "MAX_PASSKEYS", 1)
    await _add(client, user["headers"])

    r = await client.post(f"{API}/auth/passkeys/register/options", headers=user["headers"])

    assert (r.status_code, _code(r)) == (409, "too_many_passkeys")


async def test_a_passkey_is_not_added_after_every_session_ended(client, user):
    started = await _start_adding(client, user["headers"])
    answer = Authenticator().create(started["options"])
    await client.post(f"{API}/auth/logout-all", headers=user["headers"])
    login = await client.post(
        f"{API}/auth/login", json={"email": user["email"], "password": user["password"]}
    )
    fresh = _headers(login.json()["access_token"])

    r = await _finish_adding(client, fresh, started, answer)

    assert r.status_code == 401
    assert await _passkeys(client, fresh) == []


# --- removing, and the last way in ------------------------------------------


async def test_a_user_with_a_password_removes_a_passkey(client, user):
    authenticator = await _add(client, user["headers"])
    [passkey] = await _passkeys(client, user["headers"])

    r = await client.delete(f"{API}/auth/passkeys/{passkey['id']}", headers=user["headers"])

    assert r.status_code == 204
    assert await _passkeys(client, user["headers"]) == []
    assert (await _login(client, authenticator)).status_code == 401


async def test_another_users_passkey_is_not_found(client, user, other_user):
    await _add(client, user["headers"])
    [passkey] = await _passkeys(client, user["headers"])

    r = await client.delete(f"{API}/auth/passkeys/{passkey['id']}", headers=other_user["headers"])

    assert r.status_code == 404
    assert len(await _passkeys(client, user["headers"])) == 1


async def _google_user(client, fake) -> dict:
    """A user who signed up with Google and has no password (#209)."""
    from tests.test_google_login import _google_user

    return await _google_user(client, fake)


async def test_a_google_user_with_a_passkey_removes_google_then_cannot_remove_the_passkey(
    client, fake, db_engine
):
    ann = await _google_user(client, fake)
    authenticator = await _add(client, ann["headers"])

    assert (
        await client.delete(f"{API}/auth/google/link", headers=ann["headers"])
    ).status_code == 204
    [passkey] = await _passkeys(client, ann["headers"])
    r = await client.delete(f"{API}/auth/passkeys/{passkey['id']}", headers=ann["headers"])

    assert (r.status_code, _code(r)) == (409, "last_sign_in_method")
    assert await _count(db_engine) == 1
    assert (await _login(client, authenticator)).status_code == 200


async def test_a_second_passkey_can_be_removed_when_another_is_left(client, fake):
    ann = await _google_user(client, fake)
    await _add(client, ann["headers"])
    await _add(client, ann["headers"])
    await client.delete(f"{API}/auth/google/link", headers=ann["headers"])
    first, _ = await _passkeys(client, ann["headers"])

    r = await client.delete(f"{API}/auth/passkeys/{first['id']}", headers=ann["headers"])

    assert r.status_code == 204
    assert len(await _passkeys(client, ann["headers"])) == 1


async def test_a_google_user_with_a_passkey_removes_the_passkey(client, fake):
    ann = await _google_user(client, fake)
    await _add(client, ann["headers"])
    [passkey] = await _passkeys(client, ann["headers"])

    r = await client.delete(f"{API}/auth/passkeys/{passkey['id']}", headers=ann["headers"])

    assert r.status_code == 204


# --- ending every session ---------------------------------------------------


async def test_logging_out_everywhere_removes_the_passkeys_of_a_user_with_a_password(
    client, user, db_engine
):
    authenticator = await _add(client, user["headers"])

    await client.post(f"{API}/auth/logout-all", headers=user["headers"])

    assert await _count(db_engine) == 0
    assert (await _login(client, authenticator)).status_code == 401


async def test_a_password_change_removes_the_passkeys(client, user, db_engine):
    await _add(client, user["headers"])

    r = await client.post(
        f"{API}/auth/change-password",
        headers=user["headers"],
        json={"current_password": user["password"], "new_password": NEW_PASSWORD},
    )

    assert r.status_code == 200, r.text
    assert await _count(db_engine) == 0


async def test_logging_out_everywhere_removes_the_passkeys_while_google_is_left(
    client, fake, db_engine
):
    """A passkey added with a stolen token must not outlive the logout of a
    user without a password either: Google sign-in still lets them in."""
    ann = await _google_user(client, fake)
    authenticator = await _add(client, ann["headers"])

    await client.post(f"{API}/auth/logout-all", headers=ann["headers"])

    assert await _count(db_engine) == 0
    assert (await _login(client, authenticator)).status_code == 401
    methods = await client.get(f"{API}/auth/sign-in-methods", headers=ann["headers"])
    assert methods.status_code == 401  # the session ended; Google signs in again


async def test_logging_out_everywhere_keeps_the_passkeys_when_they_are_the_only_way_in(
    client, fake, db_engine
):
    ann = await _google_user(client, fake)
    authenticator = await _add(client, ann["headers"])
    await client.delete(f"{API}/auth/google/link", headers=ann["headers"])

    await client.post(f"{API}/auth/logout-all", headers=ann["headers"])

    assert await _count(db_engine) == 1
    assert (await _login(client, authenticator)).status_code == 200


async def test_a_session_from_a_passkey_ends_with_logging_out_everywhere(client, fake):
    ann = await _google_user(client, fake)
    authenticator = await _add(client, ann["headers"])
    token = (await _login(client, authenticator)).json()["access_token"]

    await client.post(f"{API}/auth/logout-all", headers=ann["headers"])

    r = await client.get(f"{API}/users/me", headers=_headers(token))
    assert r.status_code == 401


# --- limits -----------------------------------------------------------------


async def test_starting_a_sign_in_counts_against_its_own_limit(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSKEY_START_PER_IP", 2)

    codes = [
        (await client.post(f"{API}/auth/passkeys/login/options")).status_code for _ in range(3)
    ]

    assert codes == [200, 200, 429]


async def test_finishing_a_sign_in_counts_against_the_login_limit(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_PER_IP", 2)
    body = {"ceremony": "made-up", "credential": {}}

    codes = [
        (await client.post(f"{API}/auth/passkeys/login", json=body)).status_code for _ in range(3)
    ]

    assert codes == [400, 400, 429]


async def test_adding_counts_against_the_users_limit(client, user, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSKEY_REGISTER_PER_USER", 1)
    path = f"{API}/auth/passkeys/register/options"

    codes = [(await client.post(path, headers=user["headers"])).status_code for _ in range(2)]

    assert codes == [200, 429]


async def test_a_passkey_added_after_every_session_ended_keeps_the_user_handle(client, user):
    """A password manager then replaces the passkey the server removed with
    the new one, instead of offering both."""
    first = await _add(client, user["headers"])
    await client.post(f"{API}/auth/logout-all", headers=user["headers"])
    login = await client.post(
        f"{API}/auth/login", json={"email": user["email"], "password": user["password"]}
    )
    fresh = _headers(login.json()["access_token"])

    started = await _start_adding(client, fresh)

    assert unb64(started["options"]["user"]["id"]) == first.user_handle
    assert started["options"]["excludeCredentials"] == []


async def test_at_the_most_passkeys_no_code_is_asked_for_nothing(client, user, monkeypatch):
    """With two-step login on (#395), the limit is said before the password
    or a code is taken: a code used up for a 409 would be lost."""
    from tests.google_fake import KEY
    from tests.test_mfa import _enable, _pending, _verify

    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)
    enabled = await _enable(client, user)
    monkeypatch.setattr(service, "MAX_PASSKEYS", 0)
    url = f"{API}/auth/passkeys/register/options"
    r = await client.post(url, headers=user["headers"], json={"code": enabled["codes"][5]})
    assert r.json()["error"]["code"] == "too_many_passkeys"
    r = await client.post(url, headers=user["headers"])
    assert r.json()["error"]["code"] == "too_many_passkeys"
    assert (await _verify(client, await _pending(client), enabled["codes"][5])).status_code == 200
