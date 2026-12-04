from datetime import datetime
from importlib.resources import files
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, EmailStr, Field, field_validator

# The zone names of the pinned tzdata package: the same list on every OS.
# zoneinfo's own lookup is not enough: on Windows it accepts "europe/kyiv"
# (case-insensitive file system), and it can load non-zones like "localtime".
_IANA_ZONES = frozenset(files("tzdata").joinpath("zones").read_text(encoding="utf-8").split())


def _check_timezone(value: str) -> str:
    if value not in _IANA_ZONES:
        raise ValueError("unknown timezone; use an IANA name such as Europe/Kyiv")
    return value


Timezone = Annotated[str, Field(max_length=64), AfterValidator(_check_timezone)]


class UserCreate(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: EmailStr
    created_at: datetime


class UserSettingsRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    timezone: str = Field(description="IANA timezone name, such as Europe/Kyiv. New users get UTC.")
    updated_at: datetime


class UserSettingsUpdate(BaseModel):
    """Body of PATCH /users/me/settings: only the fields sent are changed."""

    timezone: Timezone | None = None

    @field_validator("timezone")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"
