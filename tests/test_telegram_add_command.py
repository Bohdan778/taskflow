from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.modules.telegram.add_command import USAGE, AddCommandError, NewTask, parse_add

KYIV = ZoneInfo("Europe/Kyiv")
NOW = datetime(2026, 12, 8, 15, 0, tzinfo=KYIV)


def kyiv(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=KYIV)


def test_title_only() -> None:
    assert parse_add("Buy bread", NOW) == NewTask(title="Buy bread", priority=3, due_at=None)


def test_priority_date_time_any_order() -> None:
    expected = NewTask(title="Report", priority=1, due_at=kyiv(2026, 12, 9, 18, 0))
    assert parse_add("Report !1 tomorrow 18:00", NOW) == expected
    assert parse_add("Report 18:00 !1 tomorrow", NOW) == expected
    assert parse_add("Report tomorrow 18:00 !1", NOW) == expected


def test_due_at_is_aware_in_now_zone() -> None:
    task = parse_add("Report tomorrow 18:00", NOW)
    assert task.due_at is not None
    assert task.due_at.tzinfo is NOW.tzinfo
    assert task.due_at.second == 0
    assert task.due_at.microsecond == 0


def test_date_without_time_is_end_of_day() -> None:
    assert parse_add("Pay 10.12", NOW).due_at == kyiv(2026, 12, 10, 23, 59)


def test_time_without_date_is_today() -> None:
    assert parse_add("Call 9:30", NOW).due_at == kyiv(2026, 12, 8, 9, 30)


def test_today_keyword_and_full_dates() -> None:
    assert parse_add("A today", NOW).due_at == kyiv(2026, 12, 8, 23, 59)
    assert parse_add("A 10.12.2027", NOW).due_at == kyiv(2027, 12, 10, 23, 59)
    assert parse_add("A 2027-03-01 07:05", NOW).due_at == kyiv(2027, 3, 1, 7, 5)


def test_day_month_already_past_goes_to_next_year() -> None:
    assert parse_add("Plan 05.01", NOW).due_at == kyiv(2027, 1, 5, 23, 59)
    assert parse_add("Plan 2026-01-05", NOW).due_at == kyiv(2026, 1, 5, 23, 59)


def test_day_month_today_stays_this_year() -> None:
    assert parse_add("Plan 08.12", NOW).due_at == kyiv(2026, 12, 8, 23, 59)


def test_ukrainian_words() -> None:
    assert parse_add("Звіт завтра", NOW).due_at == kyiv(2026, 12, 9, 23, 59)
    assert parse_add("Звіт СЬОГОДНІ 20:00", NOW).due_at == kyiv(2026, 12, 8, 20, 0)
    assert parse_add("Report Tomorrow", NOW).due_at == kyiv(2026, 12, 9, 23, 59)


def test_only_trailing_tokens() -> None:
    task = parse_add("Meet at 10:00 with Bob", NOW)
    assert task.title == "Meet at 10:00 with Bob"
    assert task.due_at is None


def test_repeated_kind_stays_in_title() -> None:
    task = parse_add("Call 9:30 10:00", NOW)
    assert task.title == "Call 9:30"
    assert task.due_at == kyiv(2026, 12, 8, 10, 0)


def test_whitespace_is_normalised() -> None:
    assert parse_add("  Buy   fresh  bread  ", NOW).title == "Buy fresh bread"


def test_invalid_date_or_time_is_error() -> None:
    with pytest.raises(AddCommandError, match=r'"31\.02"'):
        parse_add("Pay 31.02", NOW)
    with pytest.raises(AddCommandError, match=r'"25:00"'):
        parse_add("Call 25:00", NOW)
    with pytest.raises(AddCommandError, match=r'"2026-13-01"'):
        parse_add("Pay 2026-13-01", NOW)


def test_bad_priority_is_error() -> None:
    for text in ("X !6", "X !0"):
        with pytest.raises(AddCommandError, match="1-5"):
            parse_add(text, NOW)


@pytest.mark.parametrize("text", ["", "   ", "!1 tomorrow"])
def test_empty_title_is_usage(text: str) -> None:
    with pytest.raises(AddCommandError) as exc:
        parse_add(text, NOW)
    assert str(exc.value) == USAGE


def test_title_too_long() -> None:
    assert parse_add("x" * 200, NOW).title == "x" * 200
    with pytest.raises(AddCommandError, match="200"):
        parse_add("x" * 201, NOW)
