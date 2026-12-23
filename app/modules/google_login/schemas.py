from datetime import datetime

from pydantic import BaseModel, Field

from app.modules.passkeys.schemas import PasskeyRead


class GoogleLoginStatus(BaseModel):
    enabled: bool  # whether this server can sign in with Google


class GoogleStart(BaseModel):
    url: str  # Google's page, to open in this tab
    # A secret for this browser to keep (sessionStorage) and bring back with
    # the code: a callback link made in another browser does not sign in.
    binding: str


class GoogleSignInCallback(BaseModel):
    """What Google added to the address it sent the browser back to, and
    the binding this browser kept."""

    code: str = Field(min_length=1, max_length=2048)
    state: str = Field(min_length=1, max_length=2048)
    binding: str = Field(min_length=1, max_length=256)


class GoogleAccountRead(BaseModel):
    email: str | None  # the address Google gave at the last sign-in
    linked_at: datetime


class SignInMethods(BaseModel):
    """How the user can sign in (Settings → Sign-in methods)."""

    password: bool
    google: GoogleAccountRead | None
    google_available: bool  # whether this server can link a Google account
    passkeys: list[PasskeyRead]  # oldest first (#211)
