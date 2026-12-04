"""Constraints shared by several resources."""

from typing import Annotated

from fastapi import Path
from pydantic import Field

from app.core.database import ID_MAX

# A resource id in the URL path; out-of-range values are a 422.
PathId = Annotated[int, Path(ge=1, le=ID_MAX)]
# The same constraint for an id in a request body.
BodyId = Annotated[int, Field(ge=1, le=ID_MAX)]
