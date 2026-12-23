"""The HTTP side of confirming a step with the password or a code of
two-step login (#210, #395): the errors and the limits, shared by the
routes of two-step login itself and by those that add a way in that skips
the code (passkeys, Google)."""

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.errors import ApiError
from app.modules.mfa import service
from app.modules.mfa.schemas import MfaNewWayIn
from app.modules.users.models import User

WRONG_PASSWORD: dict[int | str, dict[str, Any]] = {
    400: {"description": "The password is wrong (code wrong_password) or the code (wrong_code)"}
}
UNAVAILABLE: dict[int | str, dict[str, Any]] = {
    503: {
        "description": (
            "The server cannot read the app's secret: CREDENTIALS_ENCRYPTION_KEY is missing"
            " or changed (code mfa_unavailable). Nothing is counted."
        )
    }
}
NEW_WAY_IN: dict[int | str, dict[str, Any]] = {
    **WRONG_PASSWORD,
    403: {
        "description": (
            "Two-step login is on: send the password or a code of the app, or a backup"
            " code (code mfa_confirmation_required)"
        )
    },
    **UNAVAILABLE,
    **rate_limit.TOO_MANY_REQUESTS,
}


def wrong_password() -> ApiError:
    return ApiError(400, "The password is incorrect", code="wrong_password")


def wrong_code(attempts_left: int | None = None) -> ApiError:
    details = None if attempts_left is None else {"attempts_left": attempts_left}
    return ApiError(400, "The code is incorrect or was already used", details, code="wrong_code")


def unavailable() -> ApiError:
    return ApiError(
        503,
        "Codes of the authenticator app cannot be checked on this server right now."
        " Use a backup code, a passkey or Google.",
        code="mfa_unavailable",
    )


def limits(user: User, password: str | None) -> tuple[rate_limit.Rule, str]:
    """A password counts as a guess at it, as a password change does
    (#236); a code against the user's own limit of codes."""
    rule = (
        rate_limit.password_change_per_user()
        if password is not None
        else rate_limit.mfa_code_per_user()
    )
    return rule, str(user.id)


async def confirm_new_way_in(session: AsyncSession, user: User, data: MfaNewWayIn | None) -> None:
    """Before a passkey or a Google account is added (#395): with two-step
    login on, the password or a code, counted as in POST /auth/mfa/disable.
    A wrong code is committed here, so that it counts. The row of two-step
    login stays locked until the caller commits. With it off, what was sent
    is neither checked nor counted: clearing a limit for a password nobody
    checked would let a token holder guess the password without end."""
    password = data.password if data else None
    code = data.code if data else None
    limit = None
    if (password is not None or code is not None) and await service.is_enabled(session, user.id):
        limit = limits(user, password)
        await rate_limit.hit(limit)
    try:
        checked = await service.confirm_new_way_in(session, user, password=password, code=code)
    except service.ConfirmationRequired as e:
        raise ApiError(
            403,
            "Two-step login is on: confirm with your password or a code first",
            code="mfa_confirmation_required",
        ) from e
    except service.WrongPassword as e:
        raise wrong_password() from e
    except service.WrongCode as e:
        await session.commit()  # the wrong code counts (#210)
        raise wrong_code() from e
    except service.TooManyFailures as e:
        raise rate_limit.RateLimited(e.retry_after) from e
    except service.Unavailable as e:
        raise unavailable() from e
    if limit is not None and checked:
        await rate_limit.clear(limit)
