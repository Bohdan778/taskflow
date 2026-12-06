"""PATCH bodies in OpenAPI: a field the server rejects as null (422) must not
be nullable in the schema, or the generated frontend types let `title: null`
through (#86). Fields where null means "clear" must stay nullable."""

import pytest

from app.main import app

NOT_NULLABLE = {
    "TaskUpdate": ["title", "priority", "status", "position"],
    "ProjectUpdate": ["name", "status"],
    "ScheduleEventUpdate": ["title", "start_time", "end_time"],
    "UserSettingsUpdate": ["timezone", "work_day_start", "work_day_end", "work_days"],
}

NULLABLE = {
    "TaskUpdate": [
        "description",
        "start_at",
        "due_at",
        "estimated_duration",
        "category",
        "project_id",
    ],
    "ProjectUpdate": ["description", "color"],
    "ScheduleEventUpdate": ["description", "task_id"],
}


def _allows_null(schema: dict) -> bool:
    if schema.get("type") == "null" or "null" in (schema.get("type") or []):
        return True
    return any(_allows_null(s) for s in schema.get("anyOf", []) + schema.get("oneOf", []))


def _field(model: str, field: str) -> dict:
    schemas = app.openapi()["components"]["schemas"]
    return schemas[model]["properties"][field]


@pytest.mark.parametrize(
    "model, field", [(m, f) for m, fields in NOT_NULLABLE.items() for f in fields]
)
def test_patch_field_that_rejects_null_is_not_nullable(model, field):
    schema = _field(model, field)
    assert not _allows_null(schema), schema
    assert field not in app.openapi()["components"]["schemas"][model].get("required", [])


@pytest.mark.parametrize("model, field", [(m, f) for m, fields in NULLABLE.items() for f in fields])
def test_patch_field_where_null_clears_stays_nullable(model, field):
    assert _allows_null(_field(model, field))
