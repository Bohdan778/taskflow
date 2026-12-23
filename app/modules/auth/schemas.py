from typing import Annotated

from pydantic import AfterValidator, BaseModel, EmailStr, Field

# An email as the user typed it, made one form per mailbox (#251): EmailStr
# strips the spaces around it and lower-cases the domain, this lower-cases
# the rest, so Bob@Example.com and bob@example.com are one account.
Email = Annotated[EmailStr, AfterValidator(str.lower)]


# The rules for a new password, at registration and at a change (#237);
# #207 adds strength and reuse checks.
NewPassword = Annotated[str, Field(min_length=8, max_length=128)]
# A password as typed at login or to confirm a change: capped only against
# huge bodies (#241), well above NewPassword's 128 so no account is cut off.
GivenPassword = Annotated[str, Field(max_length=1024)]


class UserCreate(BaseModel):
    email: Email
    password: NewPassword


class UserLogin(BaseModel):
    email: Email
    password: GivenPassword


class TelegramLogin(BaseModel):
    """The Mini App's Telegram.WebApp.initData, as Telegram gave it (#204);
    capped against huge bodies, well above what Telegram sends."""

    init_data: str = Field(min_length=1, max_length=4096)


class PasswordChange(BaseModel):
    current_password: GivenPassword
    new_password: NewPassword


class PasswordSet(BaseModel):
    """A first password for a user who signs in with Google only (#209)."""

    new_password: NewPassword


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


# The token of an email's link (#208): 43 characters; capped against huge bodies.
LinkToken = Annotated[str, Field(min_length=1, max_length=256)]


class EmailVerification(BaseModel):
    token: LinkToken


class PasswordResetRequest(BaseModel):
    email: Email


class PasswordReset(BaseModel):
    token: LinkToken
    new_password: NewPassword


class MailStatus(BaseModel):
    enabled: bool
