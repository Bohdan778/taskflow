from datetime import datetime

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
