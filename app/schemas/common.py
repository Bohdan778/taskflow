"""Constraints shared by several resources."""

from typing import Annotated

from fastapi import Path
from pydantic import Field

# Primary keys are Postgres INTEGER (32-bit): larger ids can never exist, and
# passing one to a query makes asyncpg fail with a 500 instead of a 404/422.
ID_MAX = 2**31 - 1

# A resource id in the URL path; out-of-range values are a 422.
PathId = Annotated[int, Path(ge=1, le=ID_MAX)]
# The same constraint for an id in a request body.
BodyId = Annotated[int, Field(ge=1, le=ID_MAX)]
