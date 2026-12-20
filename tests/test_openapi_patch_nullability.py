"""PATCH bodies in OpenAPI: a field the server rejects as null (422) must not
be nullable in the schema, or the generated frontend types let `title: null`
through (#86). Fields where null means "clear" must stay nullable."""

import pytest
from pydantic import BaseModel

from app.main import app

# Found below from the code; listed here too so that a broken search, which
# would find nothing and check nothing, fails instead.
KNOWN_NOT_NULLABLE = {
    "TaskUpdate": {"title", "priority", "status", "position"},
    "ProjectUpdate": {"name", "status"},
    "ScheduleEventUpdate": {"title", "start_time", "end_time"},
    "UserSettingsUpdate": {"timezone", "work_day_start", "work_day_end", "work_days"},
    "HabitUpdate": {"name", "frequency_type", "time_of_day"},
    "CanvasUpdate": {"name"},
    "ItemUpdate": {"x", "y", "width", "height", "z", "data"},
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
    "HabitUpdate": ["description", "color", "icon", "frequency_value"],
    "CanvasUpdate": ["description"],
}


def _app_models() -> list[type[BaseModel]]:
    found, todo = [], list(BaseModel.__subclasses__())
    while todo:
        model = todo.pop()
        todo.extend(model.__subclasses__())
        if model.__module__.startswith("app."):
            found.append(model)
    return found


def _not_null_fields() -> dict[str, set[str]]:
    """Every app model's fields whose `not_null` validator rejects null."""
    fields: dict[str, set[str]] = {}
    for model in _app_models():
        validator = model.__pydantic_decorators__.field_validators.get("not_null")
        if validator is not None:
            fields[model.__name__] = set(validator.info.fields)
    return fields


NOT_NULLABLE = _not_null_fields()


def _schemas() -> dict:
    return app.openapi()["components"]["schemas"]


def _allows_null(schema: dict, schemas: dict) -> bool:
    if "$ref" in schema:
        return _allows_null(schemas[schema["$ref"].rsplit("/", 1)[-1]], schemas)
    if schema.get("type") == "null" or "null" in (schema.get("type") or []):
        return True
    return any(_allows_null(s, schemas) for s in schema.get("anyOf", []) + schema.get("oneOf", []))


def _field(model: str, field: str) -> dict:
    return _schemas()[model]["properties"][field]


def test_a_ref_to_a_nullable_schema_allows_null():
    schemas = {
        "Maybe": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "Sure": {"type": "string"},
    }
    assert _allows_null({"$ref": "#/components/schemas/Maybe"}, schemas)
    assert not _allows_null({"$ref": "#/components/schemas/Sure"}, schemas)


def test_the_search_finds_every_known_not_null_field():
    for model, fields in KNOWN_NOT_NULLABLE.items():
        assert fields <= NOT_NULLABLE.get(model, set()), model


@pytest.mark.parametrize(
    "model, field", sorted((m, f) for m, fields in NOT_NULLABLE.items() for f in fields)
)
def test_patch_field_that_rejects_null_is_not_nullable(model, field):
    schema = _field(model, field)
    assert not _allows_null(schema, _schemas()), schema
    assert field not in _schemas()[model].get("required", [])


@pytest.mark.parametrize("model, field", [(m, f) for m, fields in NULLABLE.items() for f in fields])
def test_patch_field_where_null_clears_stays_nullable(model, field):
    assert _allows_null(_field(model, field), _schemas())
