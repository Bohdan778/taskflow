from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models import ProjectStatus

NAME_MAX = 100  # projects.name is String(100)
COLOR_MAX = 32  # projects.color is String(32)


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=NAME_MAX)
    description: str | None = None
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
    name: str | None = Field(default=None, min_length=1, max_length=NAME_MAX)
    description: str | None = None
    color: str | None = Field(default=None, max_length=COLOR_MAX)
    status: ProjectStatus | None = None

    @field_validator("name", "status")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v
