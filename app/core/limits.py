"""Limits on user text shared by several modules (#253)."""

from typing import Annotated

from pydantic import StringConstraints

# Characters (code points) of a task, habit, event or project description:
# the API refuses a longer one, and a CHECK on each table holds the same
# limit for writes that skip the API.
DESCRIPTION_MAX = 5000
Description = Annotated[str, StringConstraints(max_length=DESCRIPTION_MAX)]
