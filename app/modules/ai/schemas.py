from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, SecretStr

from app.modules.ai.providers import AIProviderName

# Anthropic's keys are about 108 characters; room for longer ones of other
# providers, but not for a pasted page.
API_KEY_MAX = 512


class AIProviderStatus(BaseModel):
    """A provider the assistant can use, and the user's key for it. The key
    itself is never in an answer: only its last characters."""

    provider: AIProviderName
    name: str  # for people: "Anthropic (Claude)"
    available: bool  # whether this server can keep keys (CREDENTIALS_ENCRYPTION_KEY)
    connected: bool  # whether the user saved a key
    key_hint: str | None  # the key's last characters, if saved
    updated_at: datetime | None  # when the key was saved or last replaced


class AIKeyIn(BaseModel):
    # SecretStr: printed or logged by mistake, it shows as **********.
    api_key: SecretStr = Field(min_length=1, max_length=API_KEY_MAX)


class AIUsageToday(BaseModel):
    """The user's questions to the assistant today (#37), for its page
    (#423). The day is the UTC day, as the free limit counts it."""

    # Whose key answers: the user's own, the server's free one, or none.
    source: Literal["own_key", "server", "none"]
    asked_today: int  # questions today, with any key
    # The server's free key only; None with an own key or no model.
    free_questions_per_day: int | None
    free_questions_left: int | None
    # The whole site spent its free budget for today: nobody gets an answer
    # from the server's key until resets_at.
    site_limit_reached: bool
    # The server sends mail and the user has not confirmed their address yet:
    # the free key answers only after that.
    email_confirmation_required: bool
    resets_at: datetime  # the next 00:00 UTC
