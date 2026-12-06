"""Free time slots (#24): working windows in the user's timezone minus the
user's events, kept if at least min_duration long."""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.modules.schedule.free_slots import free_intervals, working_windows

URL = "/api/v1/schedule/free-slots"
EVENTS = "/api/v1/schedule"
SETTINGS = "/api/v1/users/me/settings"
NINE, SIX_PM = time(9), time(18)
WEEKDAYS = (1, 2, 3, 4, 5)


def utc(*args) -> datetime:
    return datetime(*args, tzinfo=UTC)


def iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


# --- working windows --------------------------------------------------------------


def test_windows_are_working_days_only():
    # 2030-01-14 is a Monday: Monday..Sunday gives the five weekdays.
    windows = working_windows(
        utc(2030, 1, 14), utc(2030, 1, 21), ZoneInfo("UTC"), NINE, SIX_PM, WEEKDAYS
    )
    assert windows == [(utc(2030, 1, d, 9), utc(2030, 1, d, 18)) for d in range(14, 19)]


def test_windows_are_in_the_users_timezone():
    # Kyiv is UTC+2 in January: 09:00-18:00 local is 07:00-16:00 UTC.
    windows = working_windows(
        utc(2030, 1, 14), utc(2030, 1, 15), ZoneInfo("Europe/Kyiv"), NINE, SIX_PM, WEEKDAYS
    )
    assert windows == [(utc(2030, 1, 14, 7), utc(2030, 1, 14, 16))]


def test_windows_keep_local_hours_across_a_dst_change():
    # New York moves to summer time on Sunday 2030-03-10: 09:00 local is
    # 14:00 UTC on Saturday and 13:00 UTC on Sunday.
    windows = working_windows(
        utc(2030, 3, 9), utc(2030, 3, 11, 5), ZoneInfo("America/New_York"), NINE, SIX_PM, (6, 7)
    )
    assert windows == [
        (utc(2030, 3, 9, 14), utc(2030, 3, 9, 23)),
        (utc(2030, 3, 10, 13), utc(2030, 3, 10, 22)),
    ]


def test_windows_are_clipped_to_the_range():
    windows = working_windows(
        utc(2030, 1, 14, 12), utc(2030, 1, 15, 10, 30), ZoneInfo("UTC"), NINE, SIX_PM, WEEKDAYS
    )
    assert windows == [
        (utc(2030, 1, 14, 12), utc(2030, 1, 14, 18)),
        (utc(2030, 1, 15, 9), utc(2030, 1, 15, 10, 30)),
    ]


def test_a_midnight_end_closes_the_window_at_the_end_of_the_day():
    # #89: 16:00-00:00 is 16:00 to the next midnight, local time (Kyiv is
    # UTC+2 in January, so 14:00-22:00 UTC).
    windows = working_windows(
        utc(2030, 1, 14), utc(2030, 1, 16), ZoneInfo("Europe/Kyiv"), time(16), time(0), (1,)
    )
    assert windows == [(utc(2030, 1, 14, 14), utc(2030, 1, 14, 22))]


def test_a_midnight_end_is_the_local_midnight_on_a_dst_change():
    # Santiago changes clocks at midnight (Saturday to Sunday): the day ends
    # at the next local midnight, not 24 hours after this one began.
    santiago, saturday = ZoneInfo("America/Santiago"), (6,)
    # Falls back from UTC-3 to UTC-4: 16:00-00:00 is 9 hours.
    assert working_windows(
        utc(2030, 4, 6), utc(2030, 4, 8), santiago, time(16), time(0), saturday
    ) == [(utc(2030, 4, 6, 19), utc(2030, 4, 7, 4))]
    # Springs forward from UTC-4 to UTC-3; 00:00 is skipped, so the day ends
    # at 01:00 local, still 04:00 UTC.
    assert working_windows(
        utc(2030, 9, 7), utc(2030, 9, 9), santiago, time(16), time(0), saturday
    ) == [(utc(2030, 9, 7, 20), utc(2030, 9, 8, 4))]


def test_whole_working_days_in_a_row_are_one_window():
    # 00:00-00:00 is the whole day; Monday and Tuesday touch at midnight, so
    # free time across that midnight is not cut in two.
    windows = working_windows(
        utc(2030, 1, 14), utc(2030, 1, 16), ZoneInfo("UTC"), time(0), time(0), WEEKDAYS
    )
    assert windows == [(utc(2030, 1, 14), utc(2030, 1, 16))]


def test_free_time_across_midnight_of_whole_days_is_one_slot():
    windows = working_windows(
        utc(2030, 1, 14), utc(2030, 1, 16), ZoneInfo("UTC"), time(0), time(0), WEEKDAYS
    )
    busy = [
        (utc(2030, 1, 14), utc(2030, 1, 14, 23, 40)),
        (utc(2030, 1, 15, 0, 20), utc(2030, 1, 16)),
    ]
    assert free_intervals(windows, busy, timedelta(minutes=30)) == [
        (utc(2030, 1, 14, 23, 40), utc(2030, 1, 15, 0, 20))
    ]


def test_a_range_outside_working_hours_has_no_windows():
    assert (
        working_windows(
            utc(2030, 1, 14, 18), utc(2030, 1, 15, 9), ZoneInfo("UTC"), NINE, SIX_PM, WEEKDAYS
        )
        == []
    )


# --- subtracting events -----------------------------------------------------------

DAY = [(utc(2030, 1, 14, 9), utc(2030, 1, 14, 18))]
HALF_HOUR = timedelta(minutes=30)


def test_events_split_the_window():
    busy = [
        (utc(2030, 1, 14, 10), utc(2030, 1, 14, 11)),
        (utc(2030, 1, 14, 13), utc(2030, 1, 14, 14)),
    ]
    assert free_intervals(DAY, busy, HALF_HOUR) == [
        (utc(2030, 1, 14, 9), utc(2030, 1, 14, 10)),
        (utc(2030, 1, 14, 11), utc(2030, 1, 14, 13)),
        (utc(2030, 1, 14, 14), utc(2030, 1, 14, 18)),
    ]


def test_events_touching_the_window_edges_leave_no_empty_slots():
    busy = [
        (utc(2030, 1, 14, 8), utc(2030, 1, 14, 9)),
        (utc(2030, 1, 14, 18), utc(2030, 1, 14, 19)),
    ]
    assert free_intervals(DAY, busy, HALF_HOUR) == DAY


def test_adjacent_events_leave_no_gap_between_them():
    busy = [
        (utc(2030, 1, 14, 10), utc(2030, 1, 14, 11)),
        (utc(2030, 1, 14, 11), utc(2030, 1, 14, 12)),
    ]
    assert free_intervals(DAY, busy, HALF_HOUR) == [
        (utc(2030, 1, 14, 9), utc(2030, 1, 14, 10)),
        (utc(2030, 1, 14, 12), utc(2030, 1, 14, 18)),
    ]


@pytest.mark.parametrize(
    "busy",
    [
        [(utc(2030, 1, 14, 9), utc(2030, 1, 14, 18))],
        [(utc(2030, 1, 13, 20), utc(2030, 1, 15, 1))],  # longer than the day
        [(utc(2030, 1, 14, 8), utc(2030, 1, 14, 13)), (utc(2030, 1, 14, 13), utc(2030, 1, 14, 18))],
    ],
)
def test_a_fully_booked_day_has_no_slots(busy):
    assert free_intervals(DAY, busy, HALF_HOUR) == []


def test_min_duration_is_inclusive():
    busy = [(utc(2030, 1, 14, 9, 30), utc(2030, 1, 14, 17, 40))]
    assert free_intervals(DAY, busy, HALF_HOUR) == [(utc(2030, 1, 14, 9), utc(2030, 1, 14, 9, 30))]


def test_an_event_across_two_windows_blocks_both_ends():
    windows = [
        (utc(2030, 1, 14, 9), utc(2030, 1, 14, 18)),
        (utc(2030, 1, 15, 9), utc(2030, 1, 15, 18)),
    ]
    busy = [(utc(2030, 1, 14, 17), utc(2030, 1, 15, 10))]
    assert free_intervals(windows, busy, HALF_HOUR) == [
        (utc(2030, 1, 14, 9), utc(2030, 1, 14, 17)),
        (utc(2030, 1, 15, 10), utc(2030, 1, 15, 18)),
    ]


# --- the endpoint -----------------------------------------------------------------


async def _event(client, headers, start: str, end: str) -> None:
    r = await client.post(
        EVENTS, json={"title": "e", "start_time": start, "end_time": end}, headers=headers
    )
    assert r.status_code == 201, r.text


async def _slots(client, headers, **params) -> list[tuple[datetime, datetime]]:
    r = await client.get(URL, params=params, headers=headers)
    assert r.status_code == 200, r.text
    return [(iso(s["start_time"]), iso(s["end_time"])) for s in r.json()]


async def test_endpoint_uses_settings_and_events(client, auth_headers):
    r = await client.patch(SETTINGS, json={"timezone": "Europe/Kyiv"}, headers=auth_headers)
    assert r.status_code == 200, r.text
    # 10:00-11:00 Kyiv = 08:00-09:00 UTC on Monday 2030-01-14.
    await _event(client, auth_headers, "2030-01-14T08:00:00Z", "2030-01-14T09:00:00Z")

    slots = await _slots(
        client, auth_headers, start="2030-01-14T00:00:00+02:00", end="2030-01-15T00:00:00+02:00"
    )

    assert slots == [
        (utc(2030, 1, 14, 7), utc(2030, 1, 14, 8)),
        (utc(2030, 1, 14, 9), utc(2030, 1, 14, 16)),
    ]


async def test_endpoint_answers_in_utc(client, auth_headers):
    r = await client.get(
        URL,
        params={"start": "2030-01-14T09:00:00Z", "end": "2030-01-14T10:00:00Z"},
        headers=auth_headers,
    )
    assert r.json() == [{"start_time": "2030-01-14T09:00:00Z", "end_time": "2030-01-14T10:00:00Z"}]


async def test_endpoint_skips_a_fully_booked_day(client, auth_headers):
    await _event(client, auth_headers, "2030-01-14T09:00:00Z", "2030-01-14T18:00:00Z")
    slots = await _slots(
        client, auth_headers, start="2030-01-14T00:00:00Z", end="2030-01-16T00:00:00Z"
    )
    assert slots == [(utc(2030, 1, 15, 9), utc(2030, 1, 15, 18))]


async def test_endpoint_follows_the_working_days_setting(client, auth_headers):
    await client.patch(SETTINGS, json={"work_days": [6]}, headers=auth_headers)
    slots = await _slots(
        client, auth_headers, start="2030-01-14T00:00:00Z", end="2030-01-21T00:00:00Z"
    )
    assert slots == [(utc(2030, 1, 19, 9), utc(2030, 1, 19, 18))]  # Saturday only


async def test_endpoint_min_duration(client, auth_headers):
    await _event(client, auth_headers, "2030-01-14T09:20:00Z", "2030-01-14T18:00:00Z")
    params = {"start": "2030-01-14T00:00:00Z", "end": "2030-01-15T00:00:00Z"}
    assert await _slots(client, auth_headers, **params) == []  # default 30 minutes
    assert await _slots(client, auth_headers, **params, min_duration=20) == [
        (utc(2030, 1, 14, 9), utc(2030, 1, 14, 9, 20))
    ]


async def test_endpoint_hours_can_be_overridden_per_request(client, auth_headers):
    slots = await _slots(
        client,
        auth_headers,
        start="2030-01-14T00:00:00Z",
        end="2030-01-15T00:00:00Z",
        work_start="07:00",
        work_end="08:00",
    )
    assert slots == [(utc(2030, 1, 14, 7), utc(2030, 1, 14, 8))]


async def test_endpoint_hours_can_end_at_midnight_per_request(client, auth_headers):
    slots = await _slots(
        client,
        auth_headers,
        start="2030-01-14T00:00:00Z",
        end="2030-01-16T00:00:00Z",
        work_start="22:00",
        work_end="00:00",
    )
    assert slots == [
        (utc(2030, 1, 14, 22), utc(2030, 1, 15)),
        (utc(2030, 1, 15, 22), utc(2030, 1, 16)),
    ]


async def test_endpoint_uses_stored_hours_that_end_at_midnight(client, auth_headers):
    r = await client.patch(
        SETTINGS, json={"work_day_start": "16:00", "work_day_end": "00:00"}, headers=auth_headers
    )
    assert r.status_code == 200, r.text
    await _event(client, auth_headers, "2030-01-14T23:00:00Z", "2030-01-14T23:30:00Z")
    slots = await _slots(
        client, auth_headers, start="2030-01-14T00:00:00Z", end="2030-01-15T00:00:00Z"
    )
    # The last half hour of the day is offered too, up to 24:00.
    assert slots == [
        (utc(2030, 1, 14, 16), utc(2030, 1, 14, 23)),
        (utc(2030, 1, 14, 23, 30), utc(2030, 1, 15)),
    ]


async def test_events_of_other_users_do_not_block(client, auth_headers, other_auth_headers):
    await _event(client, other_auth_headers, "2030-01-14T09:00:00Z", "2030-01-14T18:00:00Z")
    slots = await _slots(
        client, auth_headers, start="2030-01-14T00:00:00Z", end="2030-01-15T00:00:00Z"
    )
    assert slots == [(utc(2030, 1, 14, 9), utc(2030, 1, 14, 18))]


@pytest.mark.parametrize(
    "params",
    [
        {"start": "2030-01-14T00:00:00", "end": "2030-01-15T00:00:00Z"},  # naive
        {"start": "2030-01-15T00:00:00Z", "end": "2030-01-15T00:00:00Z"},  # empty range
        {"start": "2030-01-15T00:00:00Z", "end": "2030-01-14T00:00:00Z"},
        {"start": "2030-01-01T00:00:00Z", "end": "2030-02-01T00:00:01Z"},  # over 31 days
        {"start": "2030-01-14T00:00:00Z", "end": "2030-01-15T00:00:00Z", "min_duration": 0},
        {"start": "2030-01-14T00:00:00Z", "end": "2030-01-15T00:00:00Z", "min_duration": 1441},
        {
            "start": "2030-01-14T00:00:00Z",
            "end": "2030-01-15T00:00:00Z",
            "work_start": "12:00",
            "work_end": "11:00",
        },
        {"start": "2030-01-14T00:00:00Z", "end": "2030-01-15T00:00:00Z", "work_end": "08:00"},
        {  # overnight hours are still not supported (#89 allows only 00:00)
            "start": "2030-01-14T00:00:00Z",
            "end": "2030-01-15T00:00:00Z",
            "work_start": "22:00",
            "work_end": "06:00",
        },
        {"end": "2030-01-15T00:00:00Z"},  # start is required
        # Days next to the ends of the datetime range (local dates overflow).
        {"start": "9999-12-30T00:00:00Z", "end": "9999-12-31T23:00:00Z"},
        {"start": "0001-01-01T01:00:00Z", "end": "0001-01-02T00:00:00Z"},
    ],
)
async def test_bad_query_is_422(client, auth_headers, params):
    r = await client.get(URL, params=params, headers=auth_headers)
    assert r.status_code == 422, r.text
    assert "event_id" not in r.text  # refused by this endpoint, not GET /schedule/{event_id}


async def test_endpoint_requires_login(client):
    r = await client.get(
        URL, params={"start": "2030-01-14T00:00:00Z", "end": "2030-01-15T00:00:00Z"}
    )
    assert r.status_code == 401
