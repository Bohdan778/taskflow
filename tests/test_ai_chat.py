"""Asking a model (#422): the settings of the server's own provider, the
calls to Anthropic and Cloudflare, and whose key answers."""

import pytest
from pydantic import ValidationError

from app.core.config import Settings, settings
from app.modules.ai import providers
from app.modules.ai.chat import (
    AssistantMessage,
    ToolCall,
    ToolOutput,
    ToolOutputs,
    Usage,
    UserMessage,
)
from app.modules.ai.providers import (
    AnthropicProvider,
    KeyRejected,
    LimitReached,
    ProviderUnavailable,
)
from app.modules.ai.tools import tool_specs
from tests.anthropic_fake import GOOD_KEY, UNKNOWN_KEY

ACCOUNT_ID = "0123456789abcdef0123456789abcdef"
TOKEN = "cloudflare-test-token-0123456789"
QUESTION = UserMessage("Що в мене сьогодні?")


# --- settings ---------------------------------------------------------------------


def _settings(**values) -> Settings:
    """Settings from these values alone, not from .env."""
    return Settings(
        _env_file=None, DATABASE_URL=settings.DATABASE_URL, SECRET_KEY="x" * 32, **values
    )


@pytest.mark.parametrize("values", [{}, {"CLOUDFLARE_ACCOUNT_ID": "", "CLOUDFLARE_AI_TOKEN": " "}])
def test_cloudflare_is_optional(values):
    built = _settings(**values)
    assert built.CLOUDFLARE_ACCOUNT_ID is None
    assert built.CLOUDFLARE_AI_TOKEN is None
    assert built.CLOUDFLARE_AI_MODEL == "@cf/google/gemma-4-26b-a4b-it"


def test_an_empty_model_is_the_default_one():
    assert _settings(CLOUDFLARE_AI_MODEL="").CLOUDFLARE_AI_MODEL == "@cf/google/gemma-4-26b-a4b-it"


@pytest.mark.parametrize(
    ("given", "missing"),
    [
        ({"CLOUDFLARE_AI_TOKEN": TOKEN}, "CLOUDFLARE_ACCOUNT_ID is missing"),
        ({"CLOUDFLARE_ACCOUNT_ID": ACCOUNT_ID}, "CLOUDFLARE_AI_TOKEN is missing"),
    ],
)
def test_cloudflare_needs_both_values(given, missing):
    with pytest.raises(ValidationError) as caught:
        _settings(**given)
    assert missing in str(caught.value)
    assert TOKEN not in str(caught.value)


def test_cloudflare_account_id_is_32_hex_characters():
    # It goes into the address of every request.
    with pytest.raises(ValidationError, match="CLOUDFLARE_ACCOUNT_ID"):
        _settings(CLOUDFLARE_ACCOUNT_ID="abc/../x", CLOUDFLARE_AI_TOKEN=TOKEN)


# --- Anthropic --------------------------------------------------------------------

TEXT = {"type": "text", "text": "Одна задача."}
THINKING = {"type": "thinking", "thinking": "", "signature": "c2lnbmF0dXJl"}
TASKS_USE = {"type": "tool_use", "id": "toolu_1", "name": "get_tasks", "input": {"limit": 5}}
CALENDAR_USE = {
    "type": "tool_use",
    "id": "toolu_2",
    "name": "get_calendar",
    "input": {"start": "2030-01-14", "end": "2030-01-14"},
}


async def _ask_anthropic(messages=(QUESTION,), key=GOOD_KEY):
    return await AnthropicProvider().chat(
        key, system="Be brief.", messages=messages, tools=tool_specs()
    )


async def test_anthropic_answers_with_text(anthropic_fake):
    anthropic_fake.replies = [([THINKING, TEXT], "end_turn")]
    reply = await _ask_anthropic()

    assert reply.message.text == "Одна задача."
    assert reply.message.tool_calls == ()
    assert reply.usage == Usage(input_tokens=120, output_tokens=30)
    assert reply.stop == "end"
    (body,) = anthropic_fake.bodies
    assert body["model"] == "claude-haiku-5-5"
    assert body["system"] == "Be brief."
    assert body["max_tokens"] == 4096
    assert body["output_config"] == {"effort": "low"}
    assert body["messages"] == [{"role": "user", "content": "Що в мене сьогодні?"}]
    assert "temperature" not in body
    assert body["tools"] == [
        {"name": t.name, "description": t.description, "input_schema": t.input_schema}
        for t in tool_specs()
    ]


async def test_anthropic_calls_tools_and_gets_the_results(anthropic_fake):
    blocks = [THINKING, TASKS_USE, CALENDAR_USE]
    anthropic_fake.replies = [(blocks, "tool_use"), ([TEXT], "end_turn")]
    reply = await _ask_anthropic()

    assert reply.stop == "tools"
    assert reply.message.tool_calls == (
        ToolCall("toolu_1", "get_tasks", {"limit": 5}),
        ToolCall("toolu_2", "get_calendar", {"start": "2030-01-14", "end": "2030-01-14"}),
    )
    outputs = ToolOutputs(
        (
            ToolOutput("toolu_1", {"tasks": [{"title": "Звіт"}]}),
            ToolOutput("toolu_2", {"error": "end: Field required"}, is_error=True),
        )
    )
    await _ask_anthropic((QUESTION, reply.message, outputs))

    _, assistant, results = anthropic_fake.bodies[1]["messages"]
    # The blocks as they came, thinking included: Anthropic checks that.
    assert assistant == {"role": "assistant", "content": blocks}
    assert results["role"] == "user"
    tasks, calendar = results["content"]
    assert (tasks["type"], tasks["tool_use_id"]) == ("tool_result", "toolu_1")
    assert (
        tasks["content"] == '{"tasks": [{"title": "Звіт"}]}'
    )  # not \u0417 and so on: fewer tokens
    assert not tasks.get("is_error")
    assert (calendar["tool_use_id"], calendar["is_error"]) == ("toolu_2", True)


async def test_raw_blocks_of_another_provider_are_not_sent(anthropic_fake):
    anthropic_fake.replies = [([TEXT], "end_turn")]
    other = AssistantMessage(
        "Дивлюся.", (ToolCall("call_1", "get_tasks", {}),), provider="cloudflare", raw={"x": 1}
    )
    await _ask_anthropic((QUESTION, other, ToolOutputs((ToolOutput("call_1", {"total": 0}),))))
    assert anthropic_fake.bodies[0]["messages"][1] == {
        "role": "assistant",
        "content": [
            {"type": "text", "text": "Дивлюся."},
            {"type": "tool_use", "id": "call_1", "name": "get_tasks", "input": {}},
        ],
    }


@pytest.mark.parametrize(
    ("status", "kind", "expected"),
    [
        (401, "authentication_error", KeyRejected),
        (403, "permission_error", KeyRejected),
        (402, "billing_error", LimitReached),
        (429, "rate_limit_error", ProviderUnavailable),
        (500, "api_error", ProviderUnavailable),
        (529, "overloaded_error", ProviderUnavailable),
        (400, "invalid_request_error", ProviderUnavailable),
    ],
)
async def test_anthropic_errors(anthropic_fake, status, kind, expected):
    anthropic_fake.broken, anthropic_fake.error = status, (kind, "Що в мене сьогодні?")
    with pytest.raises(expected) as caught:
        await _ask_anthropic()
    assert "сьогодні" not in str(caught.value)
    assert len(anthropic_fake.bodies) == 1  # not asked again


async def test_anthropic_refuses_an_unknown_key(anthropic_fake):
    with pytest.raises(KeyRejected):
        await _ask_anthropic(key=UNKNOWN_KEY)


async def test_anthropic_too_slow(anthropic_fake, monkeypatch):
    monkeypatch.setattr(providers, "CHAT_TIMEOUT", 0.2)
    anthropic_fake.delay = 2
    with pytest.raises(ProviderUnavailable):
        await _ask_anthropic()


@pytest.mark.parametrize(
    ("stop_reason", "stop"),
    [("max_tokens", "length"), ("model_context_window_exceeded", "length"), ("refusal", "refused")],
)
async def test_anthropic_stops(anthropic_fake, stop_reason, stop):
    # A call cut in the middle must not run.
    anthropic_fake.replies = [([TEXT, TASKS_USE], stop_reason)]
    reply = await _ask_anthropic()
    assert reply.stop == stop
    assert reply.message.tool_calls == ()


async def test_anthropic_answer_that_failed_its_schema_is_no_answer(anthropic_fake):
    anthropic_fake.replies = [([TASKS_USE], "schema_enforcement_failed")]
    with pytest.raises(ProviderUnavailable):
        await _ask_anthropic()
