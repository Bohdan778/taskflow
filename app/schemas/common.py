"""Constraints shared by several resources."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import Path
from pydantic import AfterValidator, AwareDatetime, Field

from app.core.database import ID_MAX

# A resource id in the URL path; out-of-range values are a 422.
PathId = Annotated[int, Path(ge=1, le=ID_MAX)]
# The same constraint for an id in a request body.
BodyId = Annotated[int, Field(ge=1, le=ID_MAX)]


def _to_utc(value: datetime) -> datetime:
    try:
        return value.astimezone(UTC)
    except OverflowError:  # e.g. 0001-01-01T00:00+01:00 is before year 1 in UTC
        raise ValueError("datetime is out of range") from None


# Timezone-aware input only (naive values are rejected), normalized to UTC.
UtcDatetime = Annotated[AwareDatetime, AfterValidator(_to_utc)]
