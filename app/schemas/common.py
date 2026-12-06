"""Constraints shared by several resources."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import Path
from pydantic import AfterValidator, AwareDatetime, Field
from pydantic.json_schema import SkipJsonSchema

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


# The None of a PATCH field that may be left out but not sent as null:
# `title: Title | NotSent = None`. None stands for "not sent", and the
# model's validator answers an explicit null with 422. Unlike `| None`,
# it keeps null out of OpenAPI, so the frontend types do not offer it (#86).
NotSent = SkipJsonSchema[None]

# Timezone-aware input only (naive values are rejected), normalized to UTC.
UtcDatetime = Annotated[AwareDatetime, AfterValidator(_to_utc)]
