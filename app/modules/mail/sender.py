"""Sending an email over SMTP (#208), with the standard library's smtplib
in a thread, so the worker's event loop is not blocked.

As in app/modules/notifications/channels.py, TransientDeliveryError means
that the email surely did not go out: the connection, STARTTLS or login
failed, or the server refused it with a 4xx answer, which asks to try again
later. Then the worker tries again. Anything that breaks off while the
message is being handed over may come after the server took it, so that
email fails and is not repeated (MailNotSent), as does a 5xx refusal.

No error names the recipient or holds the message: smtplib puts the refused
addresses in its exceptions, and the message carries the link with its
token. They name the SMTP step and the server's code only."""

import asyncio
import smtplib
import ssl
from email.message import EmailMessage

from app.core.config import settings
from app.modules.notifications.channels import TransientDeliveryError


class MailNotSent(Exception):
    """The server refused the email for good, or it may have gone out:
    trying again would not help, or could send it twice."""


def _code(e: smtplib.SMTPResponseException) -> int:
    return e.smtp_code


def _refused(step: str, code: int) -> Exception:
    """A server's refusal: 4xx asks to try later, 5xx is final."""
    text = f"SMTP {step} refused with {code}"
    return TransientDeliveryError(text) if 400 <= code < 500 else MailNotSent(text)


def _send_now(message: EmailMessage) -> None:
    assert settings.SMTP_HOST is not None
    timeout = settings.SMTP_TIMEOUT_SECONDS
    context = ssl.create_default_context()
    try:
        if settings.SMTP_SECURITY == "ssl":
            smtp: smtplib.SMTP = smtplib.SMTP_SSL(
                settings.SMTP_HOST, settings.SMTP_PORT, timeout=timeout, context=context
            )
        else:
            smtp = smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT, timeout=timeout)
    except smtplib.SMTPResponseException as e:  # the server's greeting refused us
        raise _refused("connection", _code(e)) from None
    except (OSError, smtplib.SMTPException) as e:
        raise TransientDeliveryError(f"SMTP connection failed: {type(e).__name__}") from None
    try:
        # Nothing of the message has left yet: any failure here is safe to retry.
        try:
            if settings.SMTP_SECURITY == "starttls":
                smtp.starttls(context=context)
            if settings.SMTP_USERNAME:
                smtp.login(settings.SMTP_USERNAME, settings.SMTP_PASSWORD or "")
        except smtplib.SMTPResponseException as e:
            raise _refused(
                "login" if e.smtp_code in (530, 534, 535) else "setup", _code(e)
            ) from None
        except smtplib.SMTPNotSupportedError:
            raise MailNotSent("SMTP server does not support STARTTLS or login") from None
        except (OSError, smtplib.SMTPException) as e:
            raise TransientDeliveryError(f"SMTP setup failed: {type(e).__name__}") from None
        try:
            smtp.send_message(message)
        except smtplib.SMTPRecipientsRefused as e:
            codes = sorted({code for code, _ in e.recipients.values()})
            # The one recipient's code: 4xx (mailbox busy) is worth a retry.
            raise _refused("recipient", codes[0] if codes else 550) from None
        except (smtplib.SMTPSenderRefused, smtplib.SMTPDataError) as e:
            raise _refused(
                "sender" if isinstance(e, smtplib.SMTPSenderRefused) else "data", _code(e)
            ) from None
        except (OSError, smtplib.SMTPException) as e:
            # Broken off while the message was handed over: it may be there.
            raise MailNotSent(f"SMTP send broke off: {type(e).__name__}") from None
    finally:
        _close(smtp)


def _close(smtp: smtplib.SMTP) -> None:
    """Say goodbye and close. A refused or failed QUIT changes nothing: the
    message, if any, was taken already (smtplib's own `with` would raise)."""
    try:
        smtp.quit()
    except (OSError, smtplib.SMTPException):
        pass
    finally:
        smtp.close()


async def send(message: EmailMessage) -> None:
    """Send the email; raises TransientDeliveryError or MailNotSent."""
    await asyncio.to_thread(_send_now, message)
