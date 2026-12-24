from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

from app.modules.auth.schemas import GivenPassword

# A code as typed: 6 digits of the app, or a backup code with its dash,
# maybe with spaces. Capped against huge bodies.
Code = Annotated[str, Field(min_length=1, max_length=32)]
# The token of a pending login: 43 characters.
PendingToken = Annotated[str, Field(min_length=1, max_length=256)]


class MfaStatus(BaseModel):
    """Whether the second step is on (#210), and whether this server can
    set it up at all (it needs CREDENTIALS_ENCRYPTION_KEY)."""

    available: bool
    enabled: bool
    enabled_at: datetime | None
    backup_codes_left: int
    # Whether to show the reminder to turn it on (#404): off, can be set up
    # here, the user has a password, and the reminder was not closed within
    # the last 30 days.
    reminder: bool


class MfaSetupStart(BaseModel):
    password: GivenPassword


class MfaSetup(BaseModel):
    """The secret for the app, as text and as the address its QR code holds."""

    secret: str
    otpauth_uri: str


class MfaEnable(BaseModel):
    code: Code


class BackupCodes(BaseModel):
    """Shown once: only their hashes are kept."""

    backup_codes: list[str]


class MfaConfirm(BaseModel):
    """The password, or a code of the app or a backup code: exactly one."""

    password: GivenPassword | None = None
    code: Code | None = None

    @model_validator(mode="after")
    def _one_of(self) -> "MfaConfirm":
        if (self.password is None) == (self.code is None):
            raise ValueError("give either password or code")
        return self


class MfaNewWayIn(BaseModel):
    """Before adding a passkey or a Google account with two-step login on
    (#395): the password, or a code of the app or a backup code. At most
    one; with it off, neither is needed."""

    password: GivenPassword | None = None
    code: Code | None = None

    @model_validator(mode="after")
    def _at_most_one(self) -> "MfaNewWayIn":
        if self.password is not None and self.code is not None:
            raise ValueError("give either password or code, not both")
        return self


class MfaRequired(BaseModel):
    """The password was right; the login finishes with POST /auth/mfa/verify
    and a code, within expires_in seconds, or, where `telegram` says so, with
    POST /auth/mfa/telegram and the owner's answer to the bot (#391)."""

    mfa_required: Literal[True] = True
    mfa_token: str
    expires_in: int
    telegram: bool


class MfaVerify(BaseModel):
    mfa_token: PendingToken
    code: Code


class MfaPendingLogin(BaseModel):
    mfa_token: PendingToken


class MfaTelegramAsked(BaseModel):
    """The bot sent its question: the owner taps this number there, within
    expires_in seconds."""

    number: int
    expires_in: int


class MfaTelegramWaiting(BaseModel):
    """No answer in Telegram yet."""

    status: Literal["waiting"] = "waiting"
