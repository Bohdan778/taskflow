"""The emails of #208, as plain text: what each says and where its link
leads. The token goes after "#" in the link: a browser never sends that part
to a server, so it stays out of access logs and Referer headers, and the
page reads it and posts it to the API."""

import enum
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr

from app.core.config import settings


class MailKind(enum.StrEnum):
    """The notification type of each email (notifications.type)."""

    VERIFY_EMAIL = "email.verify_email"
    RESET_PASSWORD = "email.reset_password"
    PASSWORD_CHANGED = "email.password_changed"
    # Signing in with Google (#209): a Google account now signs in to the
    # account, and an account that had no password got one.
    GOOGLE_LINKED = "email.google_linked"
    PASSWORD_SET = "email.password_set"
    # A passkey now signs in to the account (#211).
    PASSKEY_ADDED = "email.passkey_added"
    # A Telegram account now signs in to the account (#401).
    TELEGRAM_LINKED = "email.telegram_linked"
    # The second step of the login (#210): turned on, turned off, and a
    # backup code used to sign in.
    TWO_FACTOR_ENABLED = "email.two_factor_enabled"
    TWO_FACTOR_DISABLED = "email.two_factor_disabled"
    BACKUP_CODE_USED = "email.backup_code_used"


VERIFY_PATH = "/verify-email"
RESET_PATH = "/reset-password"


def link(path: str, token: str) -> str:
    return f"{settings.APP_URL}{path}#token={token}"


def _hours(hours: int) -> str:
    return f"{hours} hour{'s' if hours != 1 else ''}"


def _minutes(minutes: int) -> str:
    return f"{minutes} minutes"


def _body(kind: MailKind, token: str | None) -> tuple[str, str]:
    """The subject and the text."""
    if kind is MailKind.VERIFY_EMAIL:
        assert token is not None
        return (
            "Confirm your email for TaskFlow",
            "Hi,\n\n"
            "Open this link to confirm that this address belongs to your TaskFlow account:\n\n"
            f"{link(VERIFY_PATH, token)}\n\n"
            f"The link works once, for {_hours(settings.EMAIL_VERIFY_TOKEN_TTL_HOURS)}."
            " If you did not create a TaskFlow account, ignore this email:"
            " nothing happens without the link.\n",
        )
    if kind is MailKind.RESET_PASSWORD:
        assert token is not None
        return (
            "Reset your TaskFlow password",
            "Hi,\n\n"
            "Someone asked to reset the password of the TaskFlow account with this address."
            " To choose a new password, open this link:\n\n"
            f"{link(RESET_PATH, token)}\n\n"
            f"The link works once, for {_minutes(settings.PASSWORD_RESET_TOKEN_TTL_MINUTES)}."
            " Setting a new password logs you out on every device.\n\n"
            "If it was not you, ignore this email: your password stays as it is.\n",
        )
    if kind is MailKind.GOOGLE_LINKED:
        return (
            "Google sign-in was added to your TaskFlow account",
            "Hi,\n\n"
            "A Google account can now sign in to your TaskFlow account."
            " You can see which one in Settings, under Sign-in methods.\n\n"
            "If it was you, there is nothing to do. If not, set a new password at once"
            f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n"
            "Setting it logs out every device and removes the Google sign-in.\n",
        )
    if kind is MailKind.PASSKEY_ADDED:
        return (
            "A passkey was added to your TaskFlow account",
            "Hi,\n\n"
            "A passkey can now sign in to your TaskFlow account, without the password."
            " You can see your passkeys in Settings, under Sign-in methods.\n\n"
            "If it was you, there is nothing to do. If not, set a new password at once"
            f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n"
            "Setting it logs out every device and removes every passkey.\n",
        )
    if kind is MailKind.TELEGRAM_LINKED:
        # Its username is left out: whoever linked it chose that text.
        return (
            "Telegram was connected to your TaskFlow account",
            "Hi,\n\n"
            "A Telegram account can now sign in to your TaskFlow account, without the"
            " password, and use it through the TaskFlow bot. You can see which one in"
            " Settings, under Telegram.\n\n"
            "If it was you, there is nothing to do. If not, set a new password at once"
            f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n"
            "Setting it logs out every device and disconnects Telegram.\n",
        )
    if kind is MailKind.TWO_FACTOR_ENABLED:
        return (
            "Two-step login was turned on for your TaskFlow account",
            "Hi,\n\n"
            "Logging in to your TaskFlow account with the password now also asks for a"
            " code from your authenticator app. Keep the backup codes you saw in a safe"
            " place: each signs in once if you lose your phone.\n\n"
            "If it was you, there is nothing to do. If not, set a new password at once"
            f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n"
            "Then turn two-step login off in Settings, under Security, with that password.\n",
        )
    if kind is MailKind.TWO_FACTOR_DISABLED:
        return (
            "Two-step login was turned off for your TaskFlow account",
            "Hi,\n\n"
            "Logging in to your TaskFlow account no longer asks for a code from your"
            " authenticator app: the password alone logs in. You can turn it on again"
            " in Settings, under Security.\n\n"
            "If it was you, there is nothing to do. If not, set a new password at once"
            f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n",
        )
    if kind is MailKind.BACKUP_CODE_USED:
        return (
            "A backup code signed in to your TaskFlow account",
            "Hi,\n\n"
            "Someone logged in to your TaskFlow account with the password and one of"
            " your backup codes. That code no longer works. You can see how many are"
            " left, and make new ones, in Settings, under Security.\n\n"
            "If it was you, there is nothing to do. If not, set a new password at once"
            f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n",
        )
    if kind is MailKind.PASSWORD_SET:
        return (
            "A password was set for your TaskFlow account",
            "Hi,\n\n"
            "Your TaskFlow account, which signed in with Google only, now has a password"
            " too: you can log in with your email and it.\n\n"
            "If it was you, there is nothing to do. If not, set a new password at once"
            f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n",
        )
    return (
        "Your TaskFlow password was changed",
        "Hi,\n\n"
        "The password of your TaskFlow account was just changed. Every device"
        " that was logged in was logged out, and Telegram, Google Calendar,"
        " Google sign-in and passkeys were disconnected.\n\n"
        "If it was you, there is nothing to do. If not, set a new password at once"
        f" with Forgot password on the login page: {settings.APP_URL}/forgot-password\n",
    )


def build(kind: MailKind, to: str, token: str | None = None) -> EmailMessage:
    """The email of this kind to the address `to`; `token` for the kinds
    with a link."""
    subject, text = _body(kind, token)
    message = EmailMessage()
    message["From"] = settings.MAIL_FROM
    message["To"] = to
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=False)
    domain = parseaddr(settings.MAIL_FROM)[1].rpartition("@")[2]
    message["Message-ID"] = make_msgid(domain=domain)
    # Not a mail to answer, and not one auto-replies should answer either.
    message["Auto-Submitted"] = "auto-generated"
    # 7bit, not quoted-printable: the link stays one line, as typed (#208).
    message.set_content(text, cte="7bit")
    return message
