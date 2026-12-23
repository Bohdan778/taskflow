import json
from datetime import datetime
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from app.modules.passkeys.models import NAME_MAX

# An answer of the browser is a few hundred bytes to a few kilobytes; one
# with attestation certificates a little more. Far bigger is no passkey's.
_CREDENTIAL_MAX_BYTES = 32_768

PasskeyName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=NAME_MAX)
]


class PasskeyRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    created_at: datetime
    last_used_at: datetime | None
    # Synced between the user's devices by a password manager, or kept on
    # one device or security key.
    backed_up: bool


class PasskeyStart(BaseModel):
    # For the browser to bring back with its answer.
    ceremony: str
    # PublicKeyCredentialCreationOptionsJSON (adding) or
    # PublicKeyCredentialRequestOptionsJSON (signing in), binary values in
    # base64url, as navigator.credentials' parse*FromJSON take them.
    options: dict[str, Any]


def _small(credential: dict[str, Any]) -> dict[str, Any]:
    if len(json.dumps(credential)) > _CREDENTIAL_MAX_BYTES:
        raise ValueError("is too long")
    return credential


class PasskeyRegistration(BaseModel):
    ceremony: str = Field(min_length=1, max_length=256)
    # The PublicKeyCredential the browser made, as its toJSON() gives it.
    credential: dict[str, Any]
    # Unset: "Passkey".
    name: PasskeyName | None = None

    _credential = field_validator("credential")(_small)


class PasskeyLogin(BaseModel):
    ceremony: str = Field(min_length=1, max_length=256)
    credential: dict[str, Any]

    _credential = field_validator("credential")(_small)
