from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from app.models import ProjectStatus

NAME_MAX = 100  # projects.name is String(100)
DESCRIPTION_MAX = 5000  # projects.description is Text; cap it at the API
# Postgres INTEGER is 32-bit: larger ids can never exist and would crash the query.
PROJECT_ID_MAX = 2**31 - 1
ProjectId = Annotated[int, Field(ge=1, le=PROJECT_ID_MAX)]
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=NAME_MAX)
]
COLOR_MAX = 32  # projects.color is String(32)


class ProjectCreate(BaseModel):
    name: Name
    description: str | None = Field(default=None, max_length=DESCRIPTION_MAX)
    color: str | None = Field(default=None, max_length=COLOR_MAX)


class ProjectRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None
    color: str | None
    status: ProjectStatus
    created_at: datetime
    updated_at: datetime


class ProjectUpdate(BaseModel):
    name: Name | None = None
    description: str | None = Field(default=None, max_length=DESCRIPTION_MAX)
    color: str | None = Field(default=None, max_length=COLOR_MAX)
    status: ProjectStatus | None = None

    @field_validator("name", "status")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v
