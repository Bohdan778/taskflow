"""Emails of #208: confirming the address and resetting a forgotten
password, from the request through the worker to the mail server
(tests/smtp_fake.py) and back through the link."""

import asyncio
import logging
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import worker
from app.core import rate_limit
from app.core.config import settings
from app.modules.mail import sender
from app.modules.mail.messages import MailKind
from app.modules.mail.models import EmailToken
from app.modules.notifications.channels import TransientDeliveryError
from app.modules.notifications.models import Notification, NotificationStatus
from app.modules.users.models import User

API = "/api/v1"
NEW_PASSWORD = "marble-heron-lantern-58"


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
def deliver(sessions, monkeypatch):
    """Run the worker once: dispatch what is due and deliver each, as Celery
    would. Returns the outcomes."""
    queued: list[int] = []
    monkeypatch.setattr(worker, "enqueue_delivery", queued.append)

    async def run() -> list[str]:
        queued.clear()
        await asyncio.to_thread(worker.dispatch_due_notifications.run)
        return [await asyncio.to_thread(worker.deliver_notification.run, i) for i in queued]

    return run


async def _register(client, email="new@example.com", password="tram-violet-36"):
    r = await client.post(f"{API}/auth/register", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    login = await client.post(f"{API}/auth/login", json={"email": email, "password": password})
    return {
        "id": r.json()["id"],
        "headers": {"Authorization": f"Bearer {login.json()['access_token']}"},
    }


async def _me(client, headers):
    r = await client.get(f"{API}/users/me", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _notifications(sessions) -> list[Notification]:
    async with sessions() as s:
        return list((await s.scalars(select(Notification).order_by(Notification.id))).all())


async def _verify(sessions, user_id: int) -> None:
    async with sessions() as s:
        await s.execute(update(User).where(User.id == user_id).values(email_verified_at=func.now()))
        await s.commit()


# --- confirming the address -------------------------------------------------


async def test_a_new_user_confirms_the_address_by_the_link(client, mail_server, deliver):
    user = await _register(client)
    assert (await _me(client, user["headers"]))["email_verified_at"] is None

    assert await deliver() == ["sent"]
    [message] = mail_server.messages
    assert message["To"] == "new@example.com"
    assert message["From"] == "TaskFlow <noreply@taskflow.test>"
    assert message["Subject"] == "Confirm your email for TaskFlow"
    assert "http://app.test/verify-email#token=" in message.get_content()
    # Not quoted-printable: the link stays one line in the raw email too.
    assert message["Content-Transfer-Encoding"] == "7bit"
    [token] = mail_server.tokens()

    r = await client.post(f"{API}/auth/verify-email", json={"token": token})
    assert r.status_code == 204, r.text
    assert (await _me(client, user["headers"]))["email_verified_at"] is not None

    # The link works once.
    again = await client.post(f"{API}/auth/verify-email", json={"token": token})
    assert again.status_code == 400
    assert again.json()["error"]["code"] == "invalid_token"


async def test_only_the_hash_of_a_token_is_stored_and_none_waits_with_the_email(
    client, mail_server, deliver, sessions
):
    await _register(client)
    [queued] = await _notifications(sessions)
    assert queued.type == MailKind.VERIFY_EMAIL
    # The worker makes the token when it sends: nothing to leak before.
    assert set(queued.payload) == {"expires_at"}
    async with sessions() as s:
        assert await s.scalar(select(func.count()).select_from(EmailToken)) == 0

    await deliver()
    [token] = mail_server.tokens()
    async with sessions() as s:
        [stored] = (await s.scalars(select(EmailToken))).all()
        dump = await s.scalar(text("SELECT string_agg(t::text, ' ') FROM notifications t"))
    assert stored.token_hash != token and len(stored.token_hash) == 64
    assert token not in dump


async def test_no_token_reaches_the_log(client, mail_server, deliver, caplog):
    caplog.set_level(logging.DEBUG)
    await _register(client)
    await deliver()
    [token] = mail_server.tokens()
    await client.post(f"{API}/auth/verify-email", json={"token": token})
    assert token not in caplog.text


async def test_a_newer_email_replaces_the_link_of_the_older(client, mail_server, deliver):
    user = await _register(client)
    await deliver()
    r = await client.post(f"{API}/auth/verify-email/resend", headers=user["headers"])
    assert r.status_code == 202
    await deliver()
    old, new = mail_server.tokens()

    assert (await client.post(f"{API}/auth/verify-email", json={"token": old})).status_code == 400
    assert (await client.post(f"{API}/auth/verify-email", json={"token": new})).status_code == 204


async def test_two_tokens_of_one_kind_made_at_once_leave_one(client, sessions, mail_server):
    """Two emails of the same kind delivered at once: each makes a token,
    the later replaces the earlier, and neither breaks the index."""
    from app.modules.mail import service as mail_service
    from app.modules.mail.models import EmailTokenPurpose

    user = await _register(client)

    async def issue() -> str:
        async with sessions() as s:
            row = await s.get(User, user["id"])
            assert row is not None
            token = await mail_service.issue_token(s, row, EmailTokenPurpose.VERIFY_EMAIL)
            await s.commit()
            return token

    tokens = await asyncio.gather(*(issue() for _ in range(4)))
    async with sessions() as s:
        stored = (await s.scalars(select(EmailToken))).all()
    assert len(stored) == 1 and len(set(tokens)) == 4


async def test_an_expired_link_confirms_nothing(client, mail_server, deliver, sessions):
    user = await _register(client)
    await deliver()
    [token] = mail_server.tokens()
    async with sessions() as s:
        await s.execute(update(EmailToken).values(expires_at=func.now()))
        await s.commit()

    r = await client.post(f"{API}/auth/verify-email", json={"token": token})
    assert r.status_code == 400
    assert (await _me(client, user["headers"]))["email_verified_at"] is None


async def test_a_wrong_token_is_refused(client, mail_server):
    r = await client.post(f"{API}/auth/verify-email", json={"token": "nonsense"})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_token"


async def test_nothing_is_sent_again_for_a_confirmed_address(
    client, mail_server, deliver, sessions
):
    user = await _register(client)
    await _verify(sessions, user["id"])
    # The email queued at registration is no longer true: it fails unsent.
    assert await deliver() == ["failed"]
    r = await client.post(f"{API}/auth/verify-email/resend", headers=user["headers"])
    assert r.status_code == 202
    assert await deliver() == []
    assert mail_server.messages == []


async def test_send_again_is_limited_per_user(client, mail_server, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_VERIFY_RESEND_PER_USER", 2)
    user = await _register(client)
    codes = [
        (await client.post(f"{API}/auth/verify-email/resend", headers=user["headers"])).status_code
        for _ in range(3)
    ]
    assert codes == [202, 202, 429]


async def test_send_again_is_limited_per_day_too(
    client, mail_server, monkeypatch, rate_limit_redis
):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_VERIFY_RESEND_PER_USER", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_VERIFY_RESEND_PER_USER_PER_DAY", 3)
    user = await _register(client)

    async def resend() -> int:
        return (
            await client.post(f"{API}/auth/verify-email/resend", headers=user["headers"])
        ).status_code

    assert [await resend(), await resend()] == [202, 202]
    # The hour is over: its count starts again, the day's goes on.
    for key in await rate_limit_redis.keys(f"{rate_limit.KEY_PREFIX}verify-resend-user:*"):
        await rate_limit_redis.delete(key)
    assert [await resend(), await resend()] == [202, 429]


async def test_send_again_needs_a_login(client, mail_server):
    assert (await client.post(f"{API}/auth/verify-email/resend")).status_code == 401


async def test_without_smtp_nothing_is_queued_and_the_app_is_told(client, sessions):
    assert (await client.get(f"{API}/auth/mail-status")).json() == {"enabled": False}
    user = await _register(client)
    assert await _notifications(sessions) == []
    r = await client.post(f"{API}/auth/verify-email/resend", headers=user["headers"])
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "mail_unavailable"
    r = await client.post(f"{API}/auth/forgot-password", json={"email": "new@example.com"})
    assert r.status_code == 503


async def test_mail_status_with_smtp(client, mail_server):
    assert (await client.get(f"{API}/auth/mail-status")).json() == {"enabled": True}


# --- the mail server ----------------------------------------------------------


async def test_a_mail_server_that_is_down_breaks_no_registration_and_is_tried_again(
    client, mail_server, deliver, sessions
):
    await mail_server.stop()
    await _register(client)  # registration does not wait for the mail server
    assert await deliver() == ["retry"]
    [row] = await _notifications(sessions)
    assert row.status == NotificationStatus.PENDING
    assert "connection failed" in (row.last_error or "")

    await mail_server.start()
    worker.settings.SMTP_PORT = mail_server.port
    async with sessions() as s:
        await s.execute(update(Notification).values(next_attempt_at=func.now()))
        await s.commit()
    assert await deliver() == ["sent"]
    # The first attempt's token never went out; the second one's works.
    [token] = mail_server.tokens()
    assert (await client.post(f"{API}/auth/verify-email", json={"token": token})).status_code == 204


@pytest.mark.parametrize(
    ("command", "reply", "outcome"),
    [
        ("RCPT", "450 mailbox busy", "retry"),
        ("MAIL", "421 try later", "retry"),
        ("RCPT", "550 no such user", "failed"),
        ("DATA", "554 rejected", "failed"),
    ],
)
async def test_a_4xx_refusal_is_retried_and_a_5xx_one_is_final(
    client, mail_server, deliver, command, reply, outcome
):
    mail_server.fail[command] = reply
    await _register(client)
    assert await deliver() == [outcome]
    assert mail_server.messages == []


async def test_errors_name_neither_the_recipient_nor_the_message(mail_server):
    mail_server.fail["RCPT"] = "550 <secret@example.com> unknown"
    message = sender.EmailMessage()
    message["From"] = "a@taskflow.test"
    message["To"] = "secret@example.com"
    message.set_content("http://app.test/verify-email#token=abc")
    with pytest.raises(sender.MailNotSent) as refused:
        await sender.send(message)
    assert str(refused.value) == "SMTP recipient refused with 550"

    await mail_server.stop()
    with pytest.raises(TransientDeliveryError, match="connection failed"):
        await sender.send(message)


# --- forgot password --------------------------------------------------------------


async def _forgot(client, email):
    return await client.post(f"{API}/auth/forgot-password", json={"email": email})


async def test_forgot_password_answers_the_same_whoever_asks(
    client, mail_server, deliver, sessions
):
    unverified = await _register(client, "unverified@example.com")
    verified = await _register(client, "verified@example.com")
    await _verify(sessions, verified["id"])
    await deliver()  # the confirmation emails
    mail_server.messages.clear()

    answers = [
        await _forgot(client, email)
        for email in ("nobody@example.com", "unverified@example.com", "Verified@Example.com")
    ]
    assert {(r.status_code, r.content) for r in answers} == {(202, b"")}
    await deliver()
    # Only the confirmed address gets a link: an unconfirmed one may be a stranger's.
    assert [m["To"] for m in mail_server.messages] == ["verified@example.com"]
    assert mail_server.messages[0]["Subject"] == "Reset your TaskFlow password"
    assert unverified  # registered, and told nothing


async def test_forgot_password_is_limited_per_email_and_per_address(
    client, mail_server, monkeypatch
):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_RESET_PER_EMAIL", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_RESET_PER_IP", 6)
    # A registered email and an unknown one are limited alike.
    assert [(await _forgot(client, "a@example.com")).status_code for _ in range(3)] == [
        202,
        202,
        429,
    ]
    assert [(await _forgot(client, "b@example.com")).status_code for _ in range(3)] == [
        202,
        202,
        429,
    ]
    # Six requests per address, refused ones too: the next email is refused.
    assert (await _forgot(client, "c@example.com")).status_code == 429


async def test_strangers_asking_elsewhere_do_not_lock_the_owner_out(
    client, mail_server, monkeypatch
):
    """The limit per email does not apply where the email logged in before
    (#328): the owner's own address still gets through."""
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_RESET_PER_EMAIL", 2)
    await _register(client)  # logs in from this client's address

    stranger = {"X-Forwarded-For": "203.0.113.9"}
    monkeypatch.setattr(
        rate_limit,
        "client_ip",
        lambda request: request.headers.get("X-Forwarded-For", "127.0.0.1"),
    )
    codes = [
        (
            await client.post(
                f"{API}/auth/forgot-password", json={"email": "new@example.com"}, headers=stranger
            )
        ).status_code
        for _ in range(3)
    ]
    assert codes == [202, 202, 429]
    # The owner, from where they logged in.
    assert (await _forgot(client, "new@example.com")).status_code == 202


async def _reset_link(client, mail_server, deliver, sessions, email="new@example.com"):
    user = await _register(client, email)
    await _verify(sessions, user["id"])
    await deliver()
    mail_server.messages.clear()
    assert (await _forgot(client, email)).status_code == 202
    assert await deliver() == ["sent"]
    [token] = mail_server.tokens()
    mail_server.messages.clear()
    return user, token


async def _reset(client, token, password=NEW_PASSWORD):
    return await client.post(
        f"{API}/auth/reset-password", json={"token": token, "new_password": password}
    )


async def test_a_reset_sets_the_password_ends_every_session_and_says_so(
    client, mail_server, deliver, sessions
):
    user, token = await _reset_link(client, mail_server, deliver, sessions)

    r = await _reset(client, token)
    assert r.status_code == 204, r.text
    # The old session is over, and only the new password logs in.
    assert (await client.get(f"{API}/users/me", headers=user["headers"])).status_code == 401
    old = {"email": "new@example.com", "password": "tram-violet-36"}
    assert (await client.post(f"{API}/auth/login", json=old)).status_code == 401
    new = {"email": "new@example.com", "password": NEW_PASSWORD}
    assert (await client.post(f"{API}/auth/login", json=new)).status_code == 200
    # The link works once.
    assert (await _reset(client, token, "another-heron-lantern-77")).status_code == 400

    assert await deliver() == ["sent"]
    [notice] = mail_server.messages
    assert notice["Subject"] == "Your TaskFlow password was changed"
    assert "#token=" not in notice.get_content()


async def test_a_refused_new_password_leaves_the_link_working(
    client, mail_server, deliver, sessions
):
    _, token = await _reset_link(client, mail_server, deliver, sessions)
    r = await _reset(client, token, "password")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "weak_password"
    assert r.json()["error"]["details"][0]["loc"] == ["body", "new_password"]
    assert (await _reset(client, token)).status_code == 204


async def test_an_expired_or_replaced_reset_link_is_refused(client, mail_server, deliver, sessions):
    _, first = await _reset_link(client, mail_server, deliver, sessions)
    await _forgot(client, "new@example.com")
    await deliver()
    [second] = mail_server.tokens()
    assert (await _reset(client, first)).status_code == 400

    async with sessions() as s:
        await s.execute(update(EmailToken).values(expires_at=func.now()))
        await s.commit()
    assert (await _reset(client, second)).status_code == 400


async def test_a_password_change_mails_only_a_confirmed_address(client, mail_server, sessions):
    user = await _register(client)
    async with sessions() as s:  # the confirmation email of registration
        await s.execute(text("DELETE FROM notifications"))
        await s.commit()
    r = await client.post(
        f"{API}/auth/change-password",
        headers=user["headers"],
        json={"current_password": "tram-violet-36", "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200, r.text
    assert await _notifications(sessions) == []


async def test_an_email_no_longer_true_fails_with_a_line_not_an_error(
    client, mail_server, deliver, sessions, caplog
):
    user = await _register(client)
    await _verify(sessions, user["id"])
    assert await deliver() == ["failed"]
    assert "not sent: MailOutdated" in caplog.text
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


async def test_a_password_change_ends_the_reset_link(client, mail_server, deliver, sessions):
    user, token = await _reset_link(client, mail_server, deliver, sessions)
    r = await client.post(
        f"{API}/auth/change-password",
        headers=user["headers"],
        json={"current_password": "tram-violet-36", "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200, r.text
    assert (await _reset(client, token, "another-heron-lantern-77")).status_code == 400
    # The owner hears of the change too.
    assert await deliver() == ["sent"]
    assert mail_server.messages[0]["Subject"] == "Your TaskFlow password was changed"


async def test_one_reset_link_used_twice_at_once_sets_one_password(
    client, mail_server, deliver, sessions
):
    _, token = await _reset_link(client, mail_server, deliver, sessions)
    first, second = await asyncio.gather(
        _reset(client, token, "first-heron-lantern-11"),
        _reset(client, token, "second-heron-lantern-22"),
    )
    assert sorted([first.status_code, second.status_code]) == [204, 400]


async def test_a_reset_link_for_an_address_the_user_no_longer_has_is_refused(
    client, mail_server, deliver, sessions
):
    user, token = await _reset_link(client, mail_server, deliver, sessions)
    async with sessions() as s:
        await s.execute(update(User).where(User.id == user["id"]).values(email="moved@example.com"))
        await s.commit()
    assert (await _reset(client, token)).status_code == 400


async def test_a_confirmation_email_waits_no_longer_than_a_day(client, mail_server, sessions):
    await _register(client)
    [row] = await _notifications(sessions)
    expires = datetime.fromisoformat(row.payload["expires_at"])
    assert 0 < (expires - datetime.now(UTC)).total_seconds() <= 86400
