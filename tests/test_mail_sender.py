"""How app/modules/mail/sender.py talks to a mail server in production
(#208): STARTTLS or SSL, a login, and which failures are retried. smtplib is
replaced by a recorder, since a real TLS server is out of reach here."""

import smtplib
from email.message import EmailMessage

import pytest

from app.core.config import settings
from app.modules.mail import sender
from app.modules.notifications.channels import TransientDeliveryError


class FakeSmtp:
    """Stands in for smtplib.SMTP and SMTP_SSL; `fail` maps a step to the
    exception it raises."""

    made: list["FakeSmtp"] = []
    fail: dict[str, Exception] = {}

    def __init__(self, host, port, timeout, context=None):
        self.args = (host, port, timeout)
        self.ssl = context is not None
        self.steps: list[str] = []
        FakeSmtp.made.append(self)
        self._step("connect")

    def _step(self, name: str) -> None:
        self.steps.append(name)
        if name in FakeSmtp.fail:
            raise FakeSmtp.fail[name]

    def starttls(self, context):
        self._step("starttls")

    def login(self, user, password):
        self.steps.append(f"login {user}")
        self._step("login")

    def send_message(self, message):
        self._step("send")

    def quit(self):
        self._step("quit")

    def close(self):
        self.steps.append("close")


@pytest.fixture
def smtp(monkeypatch):
    FakeSmtp.made, FakeSmtp.fail = [], {}
    monkeypatch.setattr(sender.smtplib, "SMTP", FakeSmtp)
    monkeypatch.setattr(sender.smtplib, "SMTP_SSL", FakeSmtp)
    monkeypatch.setattr(settings, "SMTP_HOST", "smtp.example.com")
    monkeypatch.setattr(settings, "SMTP_PORT", 587)
    monkeypatch.setattr(settings, "SMTP_USERNAME", "taskflow")
    monkeypatch.setattr(settings, "SMTP_PASSWORD", "secret")
    monkeypatch.setattr(settings, "SMTP_SECURITY", "starttls")
    return FakeSmtp


def _message() -> EmailMessage:
    message = EmailMessage()
    message["To"] = "ann@example.com"
    message.set_content("hello")
    return message


async def test_starttls_then_login_then_send(smtp):
    await sender.send(_message())
    [server] = smtp.made
    assert not server.ssl
    assert server.steps == [
        "connect",
        "starttls",
        "login taskflow",
        "login",
        "send",
        "quit",
        "close",
    ]


async def test_ssl_skips_starttls(smtp, monkeypatch):
    monkeypatch.setattr(settings, "SMTP_SECURITY", "ssl")
    await sender.send(_message())
    [server] = smtp.made
    assert server.ssl and "starttls" not in server.steps


async def test_no_login_without_a_username(smtp, monkeypatch):
    monkeypatch.setattr(settings, "SMTP_USERNAME", None)
    await sender.send(_message())
    assert not any(step.startswith("login") for step in smtp.made[0].steps)


@pytest.mark.parametrize(
    ("step", "error", "expected", "text"),
    [
        ("connect", ConnectionRefusedError(), TransientDeliveryError, "connection failed"),
        (
            "starttls",
            smtplib.SMTPResponseException(454, b"TLS not available"),
            TransientDeliveryError,
            "setup refused with 454",
        ),
        (
            "login",
            smtplib.SMTPAuthenticationError(535, b"bad credentials"),
            sender.MailNotSent,
            "login refused with 535",
        ),
        (
            "login",
            smtplib.SMTPResponseException(454, b"try later"),
            TransientDeliveryError,
            "setup refused with 454",
        ),
        ("starttls", smtplib.SMTPNotSupportedError(), sender.MailNotSent, "does not support"),
        ("starttls", smtplib.SMTPServerDisconnected(), TransientDeliveryError, "setup failed"),
        # Broken off while the message was handed over: it may be there.
        ("send", smtplib.SMTPServerDisconnected(), sender.MailNotSent, "send broke off"),
        ("send", TimeoutError(), sender.MailNotSent, "send broke off"),
    ],
)
async def test_each_failure_is_retried_or_final(smtp, step, error, expected, text):
    smtp.fail[step] = error
    with pytest.raises(expected, match=text):
        await sender.send(_message())
    assert smtp.made[-1].steps[-1] == "close" or step == "connect"


async def test_a_failed_goodbye_changes_nothing(smtp):
    """The message was taken already: a refused QUIT is no failure."""
    smtp.fail["quit"] = smtplib.SMTPResponseException(421, b"closing")
    await sender.send(_message())
    assert smtp.made[0].steps[-1] == "close"
