"""Asking a model (#422): the settings of the server's own provider, the
calls to Anthropic and Cloudflare, and whose key answers."""

import logging
import traceback

import pytest
from aiohttp import web
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import text as sql
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import Settings, settings
from app.modules.ai import cloudflare, providers, service
from app.modules.ai.chat import (
    AssistantMessage,
    ToolCall,
    ToolOutput,
    ToolOutputs,
    Usage,
    UserMessage,
)
from app.modules.ai.cloudflare import CloudflareProvider
from app.modules.ai.providers import (
    AnthropicProvider,
    KeyRejected,
    LimitReached,
    ProviderUnavailable,
)
from app.modules.ai.tools import tool_specs
from scripts import ai_quality
from tests.anthropic_fake import GOOD_KEY, UNKNOWN_KEY
from tests.cloudflare_fake import ACCOUNT_ID, TOKEN, calls, text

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


async def test_anthropic_account_without_money(anthropic_fake):
    # Not only 402: an empty balance has also come as a 400, told apart by its text.
    said = "Your credit balance is too low to access the Anthropic API."
    anthropic_fake.broken, anthropic_fake.error = 400, ("invalid_request_error", said)
    with pytest.raises(LimitReached):
        await _ask_anthropic()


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

    # Nor may it be sent back: Anthropic refuses a tool_use without a result.
    anthropic_fake.replies = [([TEXT], "end_turn")]
    await _ask_anthropic((QUESTION, reply.message, UserMessage("Далі")))
    assert anthropic_fake.bodies[1]["messages"][1] == {"role": "assistant", "content": [TEXT]}


async def test_anthropic_answer_that_failed_its_schema_is_no_answer(anthropic_fake):
    anthropic_fake.replies = [([TASKS_USE], "schema_enforcement_failed")]
    with pytest.raises(ProviderUnavailable):
        await _ask_anthropic()


@pytest.mark.parametrize(
    ("answer", "content_type"),
    [
        ("<html>Hello</html>", "text/html"),
        ("<html>Hello</html>", "application/json"),
        ("[]", "application/json"),
        ("{}", "application/json"),
        ('{"stop_reason": "end_turn", "content": null}', "application/json"),
        ('{"stop_reason": "end_turn", "content": [{"type": "text", "text": "x"}]}', "text/json"),
        ('{"stop_reason": ["x"], "content": []}', "application/json"),
        (
            '{"stop_reason": "end_turn", "content": [], '
            '"usage": {"input_tokens": 1, "output_tokens": 1}}',
            "application/json",
        ),
    ],
)
async def test_anthropic_answers_nonsense(anthropic_fake, answer, content_type):
    anthropic_fake.replies = [web.Response(text=answer, content_type=content_type)]
    with pytest.raises(ProviderUnavailable):
        await _ask_anthropic()


# --- Cloudflare -------------------------------------------------------------------


async def _ask_cloudflare(messages=(QUESTION,)):
    return await CloudflareProvider().chat(
        TOKEN, system="Be brief.", messages=messages, tools=tool_specs()
    )


async def test_cloudflare_answers_with_text(cloudflare_fake):
    cloudflare_fake.replies = [text("Одна задача.")]
    reply = await _ask_cloudflare()

    assert reply.message.text == "Одна задача."
    assert reply.message.tool_calls == ()
    assert reply.usage == Usage(input_tokens=200, output_tokens=40)
    assert reply.stop == "end"
    assert cloudflare_fake.seen == [f"Bearer {TOKEN}"]
    (body,) = cloudflare_fake.bodies
    assert body["model"] == "@cf/google/gemma-4-26b-a4b-it"
    assert body["max_completion_tokens"] == 4096
    assert body["messages"] == [
        {"role": "system", "content": "Be brief."},
        {"role": "user", "content": "Що в мене сьогодні?"},
    ]
    assert body["tools"] == [
        {
            "type": "function",
            "function": {
                "name": t.name,
                "description": t.description,
                "parameters": t.input_schema,
            },
        }
        for t in tool_specs()
    ]


async def test_cloudflare_without_tools_sends_none(cloudflare_fake):
    cloudflare_fake.replies = [text("Так.")]
    await CloudflareProvider().chat(TOKEN, system="Be brief.", messages=(QUESTION,), tools=())
    assert "tools" not in cloudflare_fake.bodies[0]


async def test_cloudflare_calls_tools_and_gets_the_results(cloudflare_fake):
    asked = calls(("c1", "get_tasks", {"limit": 5}), ("c2", "get_projects", {}))
    cloudflare_fake.replies = [asked, text("Готово.")]
    reply = await _ask_cloudflare()

    assert reply.stop == "tools"
    assert reply.message.text == ""
    assert reply.message.tool_calls == (
        ToolCall("c1", "get_tasks", {"limit": 5}),
        ToolCall("c2", "get_projects", {}),
    )
    outputs = ToolOutputs(
        (
            ToolOutput("c1", {"tasks": [{"title": "Звіт"}]}),
            ToolOutput("c2", {"error": "no"}, is_error=True),
        )
    )
    await _ask_cloudflare((QUESTION, reply.message, outputs))

    _, _, assistant, first, second = cloudflare_fake.bodies[1]["messages"]
    assert assistant["role"] == "assistant"
    assert assistant["tool_calls"] == asked["message"]["tool_calls"]
    assert first == {
        "role": "tool",
        "tool_call_id": "c1",
        "content": '{"tasks": [{"title": "Звіт"}]}',
    }
    assert second == {"role": "tool", "tool_call_id": "c2", "content": '{"error": "no"}'}


async def test_cloudflare_calls_count_whatever_the_finish_reason_says(cloudflare_fake):
    cloudflare_fake.replies = [calls(("c1", "get_projects", {})) | {"finish_reason": "stop"}]
    reply = await _ask_cloudflare()
    assert reply.stop == "tools"
    assert len(reply.message.tool_calls) == 1


@pytest.mark.parametrize("arguments", ["", None])
async def test_cloudflare_no_arguments_are_an_empty_object(cloudflare_fake, arguments):
    call = {"id": "c1", "type": "function", "function": {"name": "get_projects"}}
    if arguments is not None:
        call["function"]["arguments"] = arguments
    message = {"content": None, "tool_calls": [call]}
    cloudflare_fake.replies = [{"message": message, "finish_reason": "tool_calls"}]
    assert (await _ask_cloudflare()).message.tool_calls == (ToolCall("c1", "get_projects", {}),)


async def test_cloudflare_broken_arguments_reach_the_tool(cloudflare_fake):
    # run_tool answers "must be a JSON object", and the model tries again.
    broken = '{"limit": '
    cloudflare_fake.replies = [calls(("c1", "get_tasks", broken)), text("Готово.")]
    reply = await _ask_cloudflare()
    assert reply.message.tool_calls == (ToolCall("c1", "get_tasks", broken),)

    output = ToolOutput("c1", {"error": "The arguments must be a JSON object"}, is_error=True)
    await _ask_cloudflare((QUESTION, reply.message, ToolOutputs((output,))))
    # A server may refuse a conversation with arguments that are not JSON.
    sent = cloudflare_fake.bodies[1]["messages"][2]["tool_calls"][0]["function"]["arguments"]
    assert sent == "{}"


async def test_broken_arguments_of_another_provider_reach_anthropic_as_none(anthropic_fake):
    # A user saves a key of their own in the middle of a conversation:
    # Anthropic refuses an input that is not an object.
    anthropic_fake.replies = [([TEXT], "end_turn")]
    turn = AssistantMessage("", (ToolCall("c1", "get_tasks", '{"limit": '),), provider="cloudflare")
    output = ToolOutput("c1", {"error": "no"}, is_error=True)
    await AnthropicProvider().chat(
        GOOD_KEY, system="Be brief.", messages=(QUESTION, turn, ToolOutputs((output,))), tools=()
    )
    assert anthropic_fake.bodies[0]["messages"][1]["content"][0]["input"] == {}


async def test_a_turn_with_nothing_in_it_is_not_sent(anthropic_fake, cloudflare_fake):
    # Cut while the model was still thinking; providers refuse empty turns.
    turns = (QUESTION, AssistantMessage("", provider="cloudflare"), UserMessage("Далі"))
    anthropic_fake.replies = [([TEXT], "end_turn")]
    await _ask_anthropic(turns)
    assert [m["role"] for m in anthropic_fake.bodies[0]["messages"]] == ["user", "user"]
    cloudflare_fake.replies = [text("Так.")]
    await _ask_cloudflare(turns)
    roles = [m["role"] for m in cloudflare_fake.bodies[0]["messages"]]
    assert roles == ["system", "user", "user"]


async def test_call_ids_of_another_provider_fit_anthropic(anthropic_fake):
    # Anthropic takes only letters, digits, _ and - in them.
    call = ToolCall("functions.get:0", "get_tasks", {})
    output = ToolOutput("functions.get:0", {"total": 0})
    anthropic_fake.replies = [([TEXT], "end_turn")]
    await _ask_anthropic(
        (QUESTION, AssistantMessage("", (call,), provider="cloudflare"), ToolOutputs((output,)))
    )
    _, assistant, results = anthropic_fake.bodies[0]["messages"]
    assert assistant["content"][0]["id"] == "functions_get_0"
    assert results["content"][0]["tool_use_id"] == "functions_get_0"


@pytest.mark.parametrize(
    ("finish_reason", "stop"), [("length", "length"), ("content_filter", "refused")]
)
async def test_cloudflare_stops(cloudflare_fake, finish_reason, stop):
    cut = calls(("c1", "get_tasks", '{"limit": '))
    cloudflare_fake.replies = [cut | {"finish_reason": finish_reason}]
    reply = await _ask_cloudflare()
    assert reply.stop == stop
    assert reply.message.tool_calls == ()


@pytest.mark.parametrize(
    ("status", "body", "expected"),
    [
        (429, {"errors": [{"code": 3036, "message": "x"}]}, LimitReached),
        (429, {"error": {"code": 3036, "message": "x"}}, LimitReached),
        (429, {"error": {"code": "3036", "message": "x"}}, LimitReached),
        (429, {"errors": [{"code": 4006, "message": "x"}]}, LimitReached),
        (429, {"errors": [{"code": 3040, "message": "x"}]}, ProviderUnavailable),
        (429, {}, ProviderUnavailable),
        (400, {"errors": [{"code": 5004, "message": "x"}]}, ProviderUnavailable),
        (500, "Internal error", ProviderUnavailable),
        (401, {"errors": [{"code": 10000, "message": "x"}]}, KeyRejected),
        (403, {"errors": "odd"}, KeyRejected),
    ],
)
async def test_cloudflare_errors(cloudflare_fake, status, body, expected):
    cloudflare_fake.broken = (status, body)
    with pytest.raises(expected):
        await _ask_cloudflare()
    assert len(cloudflare_fake.bodies) == 1  # not asked again


@pytest.mark.parametrize(
    "answer",
    [
        "<html>Hello</html>",
        "[]",
        "{}",
        '{"choices": []}',
        '{"choices": [{"message": null}]}',
        '{"choices": [{"message": {"content": null}, "finish_reason": "stop"}]}',
        '{"choices": [{"message": {"content": 5}, "finish_reason": "stop"}]}',
        '{"choices": [{"message": {"content": null, "tool_calls": [{"id": "c1"}]}}]}',
        b"\xff\xfe",
    ],
)
async def test_cloudflare_answers_nonsense(cloudflare_fake, answer):
    body = answer if isinstance(answer, bytes) else answer.encode()
    cloudflare_fake.replies = [web.Response(body=body, content_type="application/json")]
    with pytest.raises(ProviderUnavailable):
        await _ask_cloudflare()


async def test_cloudflare_answer_without_usage_counts_as_zero(cloudflare_fake):
    answer = {"choices": [{"message": {"content": "Так."}, "finish_reason": "stop"}]}
    cloudflare_fake.replies = [web.json_response(answer)]
    reply = await _ask_cloudflare()
    assert (reply.message.text, reply.usage) == ("Так.", Usage(0, 0))


async def test_cloudflare_odd_usage_does_not_lose_the_answer(cloudflare_fake):
    answer = {
        "choices": [{"message": {"content": "Так."}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": "many", "completion_tokens": 7},
    }
    cloudflare_fake.replies = [web.json_response(answer)]
    assert (await _ask_cloudflare()).usage == Usage(0, 7)


async def test_cloudflare_too_slow_or_down(cloudflare_fake, monkeypatch):
    monkeypatch.setattr(providers, "CHAT_TIMEOUT", 0.2)
    cloudflare_fake.delay = 2
    with pytest.raises(ProviderUnavailable):
        await _ask_cloudflare()
    monkeypatch.setattr(cloudflare, "CLOUDFLARE_BASE_URL", "http://127.0.0.1:9")
    with pytest.raises(ProviderUnavailable):
        await _ask_cloudflare()


async def test_nothing_private_is_logged(cloudflare_fake, caplog):
    said = f"token {TOKEN} account {ACCOUNT_ID}: Що в мене сьогодні?"
    cloudflare_fake.broken = (400, {"errors": [{"code": 5004, "message": said}]})
    with caplog.at_level(logging.DEBUG), pytest.raises(ProviderUnavailable) as caught:
        await _ask_cloudflare()
    shown = "".join(traceback.format_exception(caught.value))
    for private in (TOKEN, ACCOUNT_ID, "сьогодні"):
        ours = [r.getMessage() for r in caplog.records if r.name.startswith("app.")]
        assert private not in "".join(ours)
        assert private not in str(caught.value)
        assert caught.value.__cause__ is None
    assert "400" in str(caught.value) and "5004" in str(caught.value)
    assert TOKEN not in shown


# --- Whose key answers ------------------------------------------------------------


@pytest.fixture
async def db_session(db_engine):
    async with async_sessionmaker(db_engine, expire_on_commit=False)() as session:
        yield session


async def _save_own_key(client, user) -> None:
    r = await client.put(
        "/api/v1/ai/providers/anthropic", headers=user["headers"], json={"api_key": GOOD_KEY}
    )
    assert r.status_code == 200, r.text


async def test_own_key_wins(client, user, anthropic_fake, cloudflare_fake, db_session):
    await _save_own_key(client, user)
    chosen = await service.choose_model(db_session, user["id"])

    assert chosen.provider.name == "anthropic"
    assert chosen.api_key == GOOD_KEY
    assert chosen.own_key is True


async def test_without_own_key_the_server_answers(
    client, user, other_user, anthropic_fake, cloudflare_fake, db_session
):
    await _save_own_key(client, other_user)
    chosen = await service.choose_model(db_session, user["id"])

    assert chosen.provider.name == "cloudflare"
    assert chosen.api_key == TOKEN
    assert chosen.own_key is False


async def test_no_key_at_all(user, db_session):
    with pytest.raises(service.NoModelAvailable):
        await service.choose_model(db_session, user["id"])


async def test_unreadable_own_key_is_not_replaced(
    client, user, anthropic_fake, cloudflare_fake, db_session, monkeypatch
):
    # The user chose who answers: their data must not go elsewhere silently.
    await _save_own_key(client, user)
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", Fernet.generate_key().decode())
    with pytest.raises(service.KeyUnreadable):
        await service.choose_model(db_session, user["id"])


async def test_the_key_is_not_in_repr(user, cloudflare_fake, db_session):
    chosen = await service.choose_model(db_session, user["id"])
    assert TOKEN not in repr(chosen)


async def test_settings_list_has_no_cloudflare(client, user, cloudflare_fake):
    r = await client.get("/api/v1/ai/providers", headers=user["headers"])
    assert [p["provider"] for p in r.json()] == ["anthropic"]


# --- The script that asks the real model (scripts/ai_quality.py) ------------------


async def test_quality_run_asks_tools_until_it_has_an_answer(user, cloudflare_fake, db_session):
    cloudflare_fake.replies = [calls(("c1", "get_projects", {})), text("Проєктів немає.")]
    answer = await ai_quality.ask(
        CloudflareProvider(), TOKEN, db_session, user["id"], "Які в мене проєкти?"
    )

    assert answer.text == "Проєктів немає."
    assert answer.calls == (ToolCall("c1", "get_projects", {}),)
    assert answer.usage == Usage(400, 80)
    result = cloudflare_fake.bodies[1]["messages"][-1]
    assert result["tool_call_id"] == "c1"
    assert '"projects": []' in result["content"]


async def test_quality_run_gives_up_on_a_model_that_only_calls_tools(
    user, cloudflare_fake, db_session
):
    cloudflare_fake.replies = [calls((f"c{n}", "get_projects", {})) for n in range(10)]
    answer = await ai_quality.ask(CloudflareProvider(), TOKEN, db_session, user["id"], "Що?")
    assert len(cloudflare_fake.bodies) == 6
    assert answer.text == ""
    assert answer.stop == "tools"


async def test_quality_run_counts_what_a_failed_question_spent(
    cloudflare_fake, db_engine, tmp_path
):
    cut = text("Пів відпов") | {"finish_reason": "length"}
    out = tmp_path / "answers.md"
    cloudflare_fake.replies = [calls(("c1", "get_tasks", {})), web.Response(status=500)]
    await ai_quality.run(db_engine, out, only=1)
    row = next(line for line in out.read_text(encoding="utf-8").splitlines() if "| 1 |" in line)
    assert "ProviderUnavailable" in row
    assert "get_tasks" in row
    assert row.endswith("| 3 |")  # 200 tokens in and 40 out

    cloudflare_fake.replies = [cut]
    await ai_quality.run(db_engine, out, only=1)
    assert "Пів відпов (length)" in out.read_text(encoding="utf-8")


async def test_quality_run_writes_a_table(cloudflare_fake, db_engine, tmp_path):
    cloudflare_fake.replies = [calls(("c1", "get_tasks", {})), text("Одна | дві\nтри.")]
    out = tmp_path / "answers.md"
    await ai_quality.run(db_engine, out, only=1)

    written = out.read_text(encoding="utf-8")
    assert ai_quality.QUESTIONS[0].text in written
    assert "Одна \\| дві<br>три." in written  # does not break the table
    assert "Здати звіт за квартал" in written  # the data to judge the answer by
    assert "get_tasks" in written
    assert TOKEN not in written and ACCOUNT_ID not in written
    assert "Здати звіт за квартал" in cloudflare_fake.bodies[1]["messages"][-1]["content"]
    async with db_engine.connect() as conn:  # leaves nothing behind
        assert await conn.scalar(sql("SELECT count(*) FROM users")) == 0


async def test_quality_run_stops_at_the_daily_limit(cloudflare_fake, db_engine, tmp_path):
    cloudflare_fake.broken = (429, {"errors": [{"code": 3036, "message": "x"}]})
    out = tmp_path / "answers.md"
    await ai_quality.run(db_engine, out)
    assert len(cloudflare_fake.bodies) <= ai_quality.AT_ONCE
    assert "LimitReached" in out.read_text(encoding="utf-8")


def test_quality_run_only_touches_a_test_database():
    ai_quality.check_database("postgresql+asyncpg://u:p@localhost/taskflow_test")
    for url in (
        "postgresql+asyncpg://u:secret@db.example.com/taskflow",
        "postgresql+asyncpg://u:secret@db.example.com/main?x=_test",
    ):
        with pytest.raises(SystemExit) as caught:
            ai_quality.check_database(url)
        assert "secret" not in str(caught.value)


def test_quality_run_has_24_questions():
    assert len(ai_quality.QUESTIONS) == 24
    names = {spec.name for spec in tool_specs()}
    assert all(set(question.tools) <= names for question in ai_quality.QUESTIONS)
