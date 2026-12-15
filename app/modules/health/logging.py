"""Keeps the health probes out of the access log (#229): a probe every few
seconds would bury the requests worth reading."""

import logging

HEALTH_PATHS = frozenset({"/health", "/health/ready"})


class HealthAccessFilter(logging.Filter):
    """Drops uvicorn's access records of the health paths, query string or
    not. The path is the third of the record's args: (client, method, path,
    http version, status)."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if not isinstance(args, tuple) or len(args) < 3 or not isinstance(args[2], str):
            return True
        return args[2].split("?", 1)[0] not in HEALTH_PATHS


def install() -> None:
    """Attach the filter to uvicorn's access logger, once."""
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, HealthAccessFilter) for f in access.filters):
        access.addFilter(HealthAccessFilter())
