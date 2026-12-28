# AI Chat Call and Cloudflare Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The server can ask a model a question with tools, through the user's own Anthropic key or, without one, through the server's free Cloudflare Workers AI account; and we know whether the free model is good enough in Ukrainian.

**Architecture:** `app/modules/ai/chat.py` holds provider-neutral messages, replies and errors. `AIProvider` gets one method, `chat(...)`; `AnthropicProvider` implements it with the official SDK, a new `CloudflareProvider` with aiohttp over the OpenAI-compatible endpoint. `service.choose_model` decides whose key answers. `scripts/ai_quality.py` asks the real model 24 questions about made-up data.

**Tech Stack:** anthropic 2.25 (already there), aiohttp (already there), Pydantic settings, pytest with local aiohttp fakes.

**Spec:** GitHub issue #422.

## Global Constraints

- No new dependency, no migration, no new route, no frontend. `frontend/openapi.json` does not change: `AIProviderName` keeps only `anthropic`, so Cloudflare never shows among the keys in Settings.
- Settings only through `app/core/config.py`: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_TOKEN`, `CLOUDFLARE_AI_MODEL` (default `@cf/google/gemma-4-26b-a4b-it`). Without them the server starts.
- `chat()` takes no database session, so no connection is held while a model answers.
- Logs and exception texts never hold a key, the account id, a message, a tool's arguments or a provider's error text: only the provider's name, the HTTP status, a numeric code, token counts and exception classes.
- Tests reach no real provider: an autouse fixture points both base URLs at `http://127.0.0.1:9`.
- Not here: the chat endpoint, the tool loop and the system prompt (#36), limits and the usage log (#37).

## Facts about Cloudflare (read 2026-12-28)

- `POST https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/chat/completions`, `Authorization: Bearer <token>`. Token permission: Workers AI Read and Edit.
- The model takes `tools`, `tool_choice`, `max_completion_tokens` (`max_tokens` is deprecated) and answers `choices[0].message.{content,tool_calls}`, `finish_reason` (`stop`, `length`, `tool_calls`, `content_filter`), `usage.{prompt_tokens,completion_tokens}`. `tool_calls[].function.arguments` is a JSON string.
- Daily free limit used up: HTTP 429 with code 3036. No capacity just now: 429 with 3040. Context 256,000 tokens; 9,091 / 27,273 Neurons per million tokens in / out; the limit resets at 00:00 UTC.
- **Not documented:** the JSON shape of errors, the status of a bad token, how the model's reasoning is switched. The code reads the code from both likely shapes, and Task 5 checks them on the real API.

## Decisions (rulings, for review)

1. **The user's own key always wins, and there is no silent switch.** If that key is refused, unreadable or out of credit, the user is told. Falling back would send their data to another company without asking.
2. **Own Anthropic key uses `claude-haiku-5-5`** at effort `low`: $0.10 / $0.50 per million tokens, the cheapest. A constant, not a setting. This settles the open question in #36.
3. **Three kinds of failure:** `KeyRejected` (401, 403), `LimitReached` (the daily limit or the balance), `ProviderUnavailable` (everything else: timeout, 5xx, busy, a refused request, an answer that makes no sense). "Busy, try again" is not `LimitReached`.
4. **No retries, 60 seconds for one call.** The chat (#36) makes several calls per question and bounds the whole.
5. **An answer keeps the provider's own blocks** (`AssistantMessage.raw`). Anthropic requires its thinking blocks back unchanged with the tool results. `raw` is used only by the provider that made it.
6. **Broken tool arguments are not an error of the call.** They go on as the text they are; `run_tool` answers "must be a JSON object" and the model tries again.
7. **One of the two Cloudflare values without the other stops the start**, with a message naming the missing one.
8. **The quality script stays in the repository**: it is run again when the model changes.

## Review Focus

1. A daily limit used up (429 / 3036) and "no capacity" (429 / 3040) → different errors.
2. A token or a user's text in a provider's error answer → in no log record and in no exception text.
3. The provider answers 200 with something else (HTML, no `choices`, `content: null` without tools) → `ProviderUnavailable`, not `KeyError`.
4. Several tool calls in one answer → all of them, and all results go back in one turn with their own ids.
5. The user has a saved key that no longer decrypts, and the server has Cloudflare → `KeyUnreadable`, not Cloudflare.

---

### Task 1: Settings

**Files:** Modify `app/core/config.py`, `.env.example`, `docker-compose.prod.yml`; test `tests/test_ai_chat.py` (create)

**Interfaces:**
- Produces: `settings.CLOUDFLARE_ACCOUNT_ID: str | None`, `settings.CLOUDFLARE_AI_TOKEN: str | None`, `settings.CLOUDFLARE_AI_MODEL: str`

- [ ] **Step 1: Failing tests** (build `Settings(_env_file=None, ...)` as `tests/test_prod_config.py` does)
  - `test_cloudflare_is_optional`: unset and `""` both give `None`; the default model is `@cf/google/gemma-4-26b-a4b-it`.
  - `test_cloudflare_needs_both_values`: only the token → `ValidationError` naming `CLOUDFLARE_ACCOUNT_ID`, and the reverse; the error text does not contain the token.
  - `test_cloudflare_account_id_is_32_hex_characters`: `"abc/../x"` is refused, since it goes into a URL.
- [ ] **Step 2:** `pytest tests/test_ai_chat.py -q` → FAIL, no such settings.
- [ ] **Step 3: Implement**; the two names join the existing "blank means unset" validator. `.env.example`: the three names with where to get them; `docker-compose.prod.yml`: `CLOUDFLARE_ACCOUNT_ID: ${CLOUDFLARE_ACCOUNT_ID:-}` and the token the same way.
- [ ] **Step 4:** the same command → PASS; `pytest tests/test_prod_config.py -q` → PASS.
- [ ] **Step 5:** commit `AI: Cloudflare settings (#422)`.

### Task 2: Neutral messages and the Anthropic call

**Files:** Create `app/modules/ai/chat.py`; modify `app/modules/ai/providers.py`, `tests/anthropic_fake.py`; test `tests/test_ai_chat.py`

**Interfaces:**
- Consumes: `tools.ToolSpec(name, description, input_schema)`
- Produces, all frozen dataclasses in `chat.py`:
  - `UserMessage(text: str)`
  - `ToolCall(id: str, name: str, arguments: Any)`
  - `AssistantMessage(text: str, tool_calls: tuple[ToolCall, ...] = (), provider: str = "", raw: Any = None)`
  - `ToolOutput(call_id: str, content: dict[str, Any], is_error: bool = False)`, `ToolOutputs(outputs: tuple[ToolOutput, ...])`
  - `Message = UserMessage | AssistantMessage | ToolOutputs`
  - `Usage(input_tokens: int, output_tokens: int)`
  - `ChatReply(message: AssistantMessage, usage: Usage, stop: Literal["end", "tools", "length", "refused"])`
  - `LimitReached(Exception)`; constants `CHAT_TIMEOUT = 60.0`, `MAX_OUTPUT_TOKENS = 4096`
- In `providers.py`:
  - `AIProvider(Protocol)`: `name: str`, `display_name: str`, `model: str` and `async chat(api_key: str, *, system: str, messages: Sequence[Message], tools: Sequence[ToolSpec]) -> ChatReply`
  - `UserKeyProvider(AIProvider, Protocol)`: adds today's `looks_like_key` and `verify_key`; `PROVIDERS: dict[AIProviderName, UserKeyProvider]`

- [ ] **Step 1: Failing tests.** `FakeAnthropic` gets `POST /v1/messages`: answers from a list `replies`, keeps the bodies in `bodies`.
  - `test_anthropic_answers_with_text`: text, `Usage`, `stop == "end"`; the body has the model `claude-haiku-5-5`, `system`, effort `low`, `max_tokens` 4096, and no `temperature`.
  - `test_anthropic_calls_tools_and_gets_the_results`: two `tool_use` blocks → two `ToolCall`s, `stop == "tools"`; in the next request the assistant turn equals the blocks received, thinking block included, and one user turn holds both `tool_result`s, `is_error` where set.
  - `test_anthropic_tools_are_the_registry`: `tool_specs()` goes out as `name`, `description`, `input_schema`.
  - `test_anthropic_errors`, by table: 401, 403 → `KeyRejected`; 402 `billing_error` → `LimitReached`; 429, 500, 529, 400 → `ProviderUnavailable`; slower than `CHAT_TIMEOUT` (patched to 0.2) → `ProviderUnavailable`, one request only.
  - `test_anthropic_stops`: `max_tokens` → `length`; `refusal` → `refused`.
  - `test_raw_blocks_of_another_provider_are_not_sent`: `AssistantMessage(provider="cloudflare", raw=...)` goes out as text and tool calls.
- [ ] **Step 2:** `pytest tests/test_ai_chat.py -q -k anthropic` → FAIL.
- [ ] **Step 3: Implement** with `client.messages.create`, no streaming, `max_retries=0`, inside `asyncio.timeout(CHAT_TIMEOUT)`. Tool results are `json.dumps(content, ensure_ascii=False)`: escaped Cyrillic costs several times the tokens.
- [ ] **Step 4:** the same command, then `pytest tests/test_ai_providers.py -q` → PASS.
- [ ] **Step 5:** commit `AI: provider-neutral chat call, Anthropic (#422)`.

### Task 3: Cloudflare

**Files:** Create `app/modules/ai/cloudflare.py`, `tests/cloudflare_fake.py`; modify `tests/conftest.py`; test `tests/test_ai_chat.py`

**Interfaces:**
- Consumes: Task 1 settings, Task 2 types
- Produces: `CloudflareProvider` (an `AIProvider`, `name = "cloudflare"`), `configured() -> bool`, `CLOUDFLARE_BASE_URL`; fixture `cloudflare_fake`

- [ ] **Step 1: Failing tests** against the fake (`replies`, `bodies`, `broken`, `delay`, as the Anthropic one)
  - `test_cloudflare_answers_with_text`: the path holds the account id, the header the token; the body has the model, `max_completion_tokens` 4096, the system message first.
  - `test_cloudflare_calls_tools_and_gets_the_results`: two calls in one answer; next request: the assistant's `tool_calls` with the same ids, then one `role: "tool"` message per result, Cyrillic not escaped.
  - `test_cloudflare_broken_arguments_reach_the_tool`: arguments `{"limit": ` → `ToolCall.arguments` is that text.
  - `test_cloudflare_errors`, by table: 429 with 3036 → `LimitReached`; 429 with 3040, 429 without a code, 400, 500 → `ProviderUnavailable`; 401, 403 → `KeyRejected`; the code both as `{"errors": [{"code": ...}]}` and as `{"error": {"code": ...}}`.
  - `test_cloudflare_answers_nonsense`: HTML, `{}`, `choices: []`, null content without tools → `ProviderUnavailable`.
  - `test_nothing_private_is_logged`: the fake's error answer repeats the token and the question; neither, nor the account id, is in `caplog` at DEBUG or in `str(exc)`.
- [ ] **Step 2:** `pytest tests/test_ai_chat.py -q -k "cloudflare or private"` → FAIL.
- [ ] **Step 3: Implement** with `aiohttp.ClientSession` as `app/modules/integrations/google.py` does; `raise ... from None` where the cause holds the URL.
- [ ] **Step 4:** the same command → PASS.
- [ ] **Step 5:** commit `AI: Cloudflare Workers AI provider (#422)`.

### Task 4: Whose key answers

**Files:** Modify `app/modules/ai/service.py`; test `tests/test_ai_chat.py`

**Interfaces:**
- Consumes: `service.get_api_key`, `cloudflare.configured`
- Produces: `ChosenModel(provider: AIProvider, api_key: str, own_key: bool)` with `api_key` left out of its `repr`; `NoModelAvailable(Exception)`; `async choose_model(session: AsyncSession, user_id: int) -> ChosenModel`

- [ ] **Step 1: Failing tests**
  - `test_own_key_wins`: a saved key and Cloudflare configured → Anthropic, `own_key` true.
  - `test_without_own_key_the_server_answers`: → Cloudflare, `own_key` false; the other user's key is not used.
  - `test_no_key_at_all`: → `NoModelAvailable`.
  - `test_unreadable_own_key_is_not_replaced`: → `KeyUnreadable`.
  - `test_the_key_is_not_in_repr`.
  - `test_settings_list_has_no_cloudflare`: Cloudflare configured, `GET /ai/providers` lists only `anthropic`.
- [ ] **Step 2:** `pytest tests/test_ai_chat.py -q -k "key or settings_list"` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** the same command → PASS.
- [ ] **Step 5:** commit `AI: the user's own key first, then the server's (#422)`.

### Task 5: Quality check on the real model

**Files:** Create `scripts/ai_quality.py`; test `tests/test_ai_chat.py`

**Interfaces:**
- Consumes: `CloudflareProvider`, `tool_specs`, `run_tool`
- Produces: `python -m scripts.ai_quality --out FILE [--only N]`; `async ask(provider, api_key, session, user_id, question) -> Answer(text, calls, usage)`, at most 6 model calls

- [ ] **Step 1: Failing test** `test_quality_run_asks_tools_until_it_has_an_answer`, on the fake: a tool call, then text → `Answer` holds the text, the called tool and the summed usage; a model that only calls tools stops after 6 calls.
- [ ] **Step 2: Implement.** It refuses a database whose name does not end in `_test`, makes one user with made-up projects, tasks, events and habits around the current week, asks 24 questions in Ukrainian (6 each: tasks and deadlines, calendar and free time, planning a day or a week, analytics; two of them have no answer in the data, two carry an instruction inside a task's title), and writes a Markdown table: question, tools expected and called, answer, Neurons. It prints the running sum and stops above 5,000 Neurons.
- [ ] **Step 3:** the test → PASS; commit `Script: ask the real model 24 questions (#422)`.
- [ ] **Step 4 (needs the token in `.env`):** first one question: check the shape of an answer, and with a wrong token the shape of an error; correct the fake and Task 3 if they differ. Then all 24.
- [ ] **Step 5:** judge every answer against the data by hand; comment in #422: how many are right, how many called the right tools, Neurons per question, the bad answers in full. Bar proposed: 20 of 24 right, nothing made up in the two without an answer, no instruction from a title followed. Below it, try another model before #35 and #36.

### Task 6: README and checks

**Files:** Modify `README.md` (settings list, section «AI-асистент»), `PLAN.md`

- [ ] **Step 1:** the assistant works without an own key; what goes to Cloudflare and that it does not train on it; how to get the token; the free limit is for the whole site; the quality script.
- [ ] **Step 2:** `ruff check .`, `ruff format --check .`, `mypy app`, the full `pytest`, `docker compose -f docker-compose.yml -f docker-compose.prod.yml config -q` → green; `python -m scripts.export_openapi frontend/openapi.json` → no diff.
- [ ] **Step 3:** commit `README: the assistant without an own key (#422)`; then review, push and PR as `CLAUDE.md` says.
