from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from app.core.database import ID_MAX
from app.modules.projects.models import ProjectStatus
from app.schemas.common import NotSent

NAME_MAX = 100  # projects.name is String(100)
DESCRIPTION_MAX = 5000  # projects.description is Text; cap it at the API
ProjectId = Annotated[int, Field(ge=1, le=ID_MAX)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=NAME_MAX)]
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
    name: Name | NotSent = None
    description: str | None = Field(default=None, max_length=DESCRIPTION_MAX)
    color: str | None = Field(default=None, max_length=COLOR_MAX)
    status: ProjectStatus | NotSent = None

    @field_validator("name", "status")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v
