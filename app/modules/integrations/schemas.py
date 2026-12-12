from datetime import datetime

from pydantic import BaseModel, Field

from app.modules.integrations.models import IntegrationStatus


class GoogleCalendarStatus(BaseModel):
    available: bool  # whether this server can connect Google accounts
    status: IntegrationStatus | None  # None: not connected
    email: str | None  # the connected Google account, if Google named it
    connected_at: datetime | None
    # When an event last went to Google (#39), and what went wrong since,
    # if anything.
    last_synced_at: datetime | None
    last_error: str | None


class GoogleAuthorization(BaseModel):
    url: str  # Google's consent page, to open in this tab


class GoogleCallback(BaseModel):
    """What Google added to the address it sent the browser back to."""

    code: str = Field(min_length=1, max_length=2048)
    state: str = Field(min_length=1, max_length=2048)
