"""Quick add (#203): a plain or forwarded message becomes a task draft, and
the task is created only once Create is pressed."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.modules.telegram.add_command import AddCommandError
from app.modules.telegram.quick_add import QuickDraft, draft_from_text

KYIV = ZoneInfo("Europe/Kyiv")
NOW = datetime(2026, 12, 14, 10, 0, tzinfo=KYIV)


# --- parsing a message into a draft --------------------------------------------


def test_plain_text_is_the_title():
    assert draft_from_text("Buy milk", NOW, forwarded=False) == QuickDraft(
        "Buy milk", None, 3, None
    )


def test_first_line_is_parsed_like_add():
    draft = draft_from_text("Write report !1 tomorrow 18:00", NOW, forwarded=False)
    assert draft.title == "Write report"
    assert draft.priority == 1
    assert draft.due_at == datetime(2026, 12, 15, 18, 0, tzinfo=KYIV)


def test_other_lines_are_the_description():
    draft = draft_from_text("Call Ann\n\nAbout the contract\nand the dates", NOW, forwarded=False)
    assert draft.title == "Call Ann"
    assert draft.description == "About the contract\nand the dates"


def test_long_first_line_is_cut_and_kept_in_the_description():
    draft = draft_from_text("x" * 250, NOW, forwarded=False)
    assert len(draft.title) == 200
    assert draft.title.endswith("…")
    assert draft.description == "x" * 250


def test_only_a_date_is_the_title():
    draft = draft_from_text("tomorrow 18:00", NOW, forwarded=False)
    assert draft.title == "tomorrow 18:00"
    assert draft.due_at is None
    assert draft.priority == 3


def test_bad_date_in_own_text_is_an_error():
    with pytest.raises(AddCommandError, match="31.02"):
        draft_from_text("Pay rent 31.02", NOW, forwarded=False)


def test_bad_date_in_forwarded_text_is_kept_as_text():
    draft = draft_from_text("Pay rent 31.02", NOW, forwarded=True)
    assert draft.title == "Pay rent 31.02"
    assert draft.due_at is None


def test_forwarded_text_is_parsed_too():
    draft = draft_from_text("Standup tomorrow 10:00\nZoom link", NOW, forwarded=True)
    assert draft.title == "Standup"
    assert draft.due_at == datetime(2026, 12, 15, 10, 0, tzinfo=KYIV)
    assert draft.description == "Zoom link"
