"""users.service.midnight: where a user's local day starts, as a UTC instant.
The dashboard and the Telegram bot cut their days with it."""

from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.modules.users.service import midnight

KYIV = ZoneInfo("Europe/Kyiv")


@pytest.mark.parametrize(
    ("day", "starts", "hours"),
    [
        # Clocks go forward at 03:00: the day is an hour short.
        (date(2026, 3, 29), datetime(2026, 3, 28, 22, tzinfo=UTC), 23),
        # Clocks go back at 04:00: the day is an hour long.
        (date(2026, 10, 25), datetime(2026, 10, 24, 21, tzinfo=UTC), 25),
        (date(2026, 12, 8), datetime(2026, 12, 7, 22, tzinfo=UTC), 24),
    ],
)
def test_midnight_on_summer_time_changes(day, starts, hours):
    assert midnight(day, KYIV) == starts
    assert midnight(day + timedelta(days=1), KYIV) - starts == timedelta(hours=hours)
