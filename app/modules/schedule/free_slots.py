"""Free time slots (#24): pure interval arithmetic, no database.

Intervals are half-open [start, end) pairs of aware datetimes, like events:
one that ends at 10:00 and one that starts at 10:00 do not overlap."""

from collections.abc import Collection, Sequence
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

Interval = tuple[datetime, datetime]

# A working day that ends at 00:00 ends at the next midnight (#89); the same
# rule as users.service.MIDNIGHT / ends_after_start, kept here so this pure
# module needs no users import.
MIDNIGHT = time(0)


def _instant(day: date, at: time, tz: ZoneInfo) -> datetime:
    """The UTC instant of a local wall time. A wall time that a DST change
    skips is read with the offset before the change (02:30 on a
    spring-forward night becomes 03:30); one that repeats (fall back) is its
    first occurrence."""
    return datetime.combine(day, at, tzinfo=tz).astimezone(UTC)


def working_windows(
    start: datetime,
    end: datetime,
    tz: ZoneInfo,
    work_start: time,
    work_end: time,
    work_days: Collection[int],
) -> list[Interval]:
    """The working hours of every working day (ISO weekdays) touched by
    [start, end), taken as local times in tz, clipped to the range, in UTC,
    ordered. work_start must be before work_end (no overnight hours), except
    that a work_end of 00:00 is the midnight that ends the day (#89). Days
    whose hours touch (00:00-00:00) are merged into one window."""
    # The day after `last` must exist: the schemas keep the range a day away
    # from the end of the datetime range (FREE_SLOTS_LATEST).
    end_offset = timedelta(days=1) if work_end == MIDNIGHT else timedelta(0)
    windows: list[Interval] = []
    day, last = start.astimezone(tz).date(), end.astimezone(tz).date()
    while day <= last:
        if day.isoweekday() in work_days:
            begin = max(_instant(day, work_start, tz), start)
            finish = min(_instant(day + end_offset, work_end, tz), end)
            if windows and windows[-1][1] == begin:
                # Whole days (00:00-00:00) in a row touch at midnight: one
                # window, so free time across midnight is one slot.
                windows[-1] = (windows[-1][0], finish)
            elif begin < finish:
                windows.append((begin, finish))
        day += timedelta(days=1)
    return windows


def free_intervals(
    windows: Sequence[Interval], busy: Sequence[Interval], min_duration: timedelta
) -> list[Interval]:
    """The parts of the windows that no busy interval covers, at least
    min_duration long, ordered. windows and busy are ordered by start; busy
    intervals may extend beyond the windows."""
    free = []
    for window_start, window_end in windows:
        cursor = window_start
        for busy_start, busy_end in busy:
            if busy_end <= cursor:
                continue
            if busy_start >= window_end:
                break
            if busy_start - cursor >= min_duration:
                free.append((cursor, busy_start))
            cursor = max(cursor, busy_end)
            if cursor >= window_end:
                break
        if window_end - cursor >= min_duration:
            free.append((cursor, window_end))
    return free
