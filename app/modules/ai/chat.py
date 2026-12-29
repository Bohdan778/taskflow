"""What the assistant and a model say to each other (#422), in no provider's
own format: every AIProvider (providers.py) takes and gives these."""

import json
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal


@dataclass(frozen=True)
class ToolSpec:
    """A tool as the model sees it; input_schema is a JSON Schema."""

    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass(frozen=True)
class ToolCall:
    """The model asks to run a tool. arguments is what it sent: normally a
    JSON object, but nothing has checked that yet (tools.run_tool does)."""

    id: str
    name: str
    arguments: Any


@dataclass(frozen=True)
class UserMessage:
    text: str


@dataclass(frozen=True)
class AssistantMessage:
    """The model's turn. raw is the same turn as its provider gave it, for
    that provider only: Anthropic wants its thinking back unchanged together
    with the results of the tools."""

    text: str
    tool_calls: tuple[ToolCall, ...] = ()
    provider: str = ""
    raw: Any = field(default=None, repr=False)


@dataclass(frozen=True)
class ToolOutput:
    """The answer to the ToolCall with this id (tools.ToolResult)."""

    call_id: str
    content: dict[str, Any]
    is_error: bool = False

    def as_json(self) -> str:
        # Cyrillic as it is: escaped, it would cost several times the tokens.
        return json.dumps(self.content, ensure_ascii=False)


@dataclass(frozen=True)
class ToolOutputs:
    """The answers to every ToolCall of the turn before, in one message."""

    outputs: tuple[ToolOutput, ...]


Message = UserMessage | AssistantMessage | ToolOutputs


def is_empty(message: Message) -> bool:
    """A turn of the model with nothing in it: it was cut while thinking, or
    refused without a word. Providers refuse such a turn, so it is not sent."""
    return isinstance(message, AssistantMessage) and not (message.text or message.tool_calls)


Stop = Literal["end", "tools", "length", "refused"]


@dataclass(frozen=True)
class Usage:
    input_tokens: int
    output_tokens: int

    def __add__(self, other: "Usage") -> "Usage":
        return Usage(
            self.input_tokens + other.input_tokens, self.output_tokens + other.output_tokens
        )


CostUnit = Literal["neurons", "usd"]


@dataclass(frozen=True)
class Cost:
    """What tokens cost, estimated at the provider's price (#37)."""

    amount: Decimal
    unit: CostUnit


def cost_per_million(usage: Usage, unit: CostUnit, per_input: str, per_output: str) -> Cost:
    """The cost of usage at prices for a million tokens in and out."""
    million = Decimal(1_000_000)
    amount = (
        usage.input_tokens * Decimal(per_input) + usage.output_tokens * Decimal(per_output)
    ) / million
    return Cost(amount, unit)


@dataclass(frozen=True)
class ChatReply:
    """The model's answer. stop: "end", it is finished; "tools", it waits for
    message.tool_calls; "length", it was cut at the limit; "refused", it
    declined. Only "tools" comes with tool calls: one cut in the middle must
    not run."""

    message: AssistantMessage
    usage: Usage
    stop: Stop
