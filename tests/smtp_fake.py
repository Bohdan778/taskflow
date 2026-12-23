"""A mail server for the tests of #208: just enough SMTP for smtplib (EHLO,
MAIL, RCPT, DATA, RSET, NOOP, QUIT), on 127.0.0.1 in the test's event loop.
It keeps every message it took, and answers a command with another reply
when told to: `fail["RCPT"] = "450 mailbox busy"` makes RCPT fail until
the entry is removed."""

import asyncio
import email
import email.policy
import re
from email.message import EmailMessage

TOKEN_IN_LINK = re.compile(r"#token=([A-Za-z0-9_-]+)")


class FakeSmtp:
    def __init__(self) -> None:
        self.messages: list[EmailMessage] = []
        self.envelopes: list[tuple[str, list[str]]] = []
        self.fail: dict[str, str] = {}
        self.server: asyncio.Server | None = None
        self.port = 0

    async def start(self) -> None:
        self.server = await asyncio.start_server(self._serve, "127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1]

    async def stop(self) -> None:
        assert self.server is not None
        self.server.close()
        await self.server.wait_closed()

    def tokens(self) -> list[str]:
        """The token in each message's link, in the order they came."""
        found = []
        for message in self.messages:
            match = TOKEN_IN_LINK.search(message.get_content())
            if match:
                found.append(match[1])
        return found

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        async def say(line: str) -> None:
            writer.write(line.encode() + b"\r\n")
            await writer.drain()

        sender, recipients = "", []
        try:
            await say(self.fail.get("CONNECT", "220 fake ESMTP"))
            while True:
                raw = await reader.readline()
                if not raw:
                    return
                line = raw.decode().rstrip("\r\n")
                verb = line.split(" ", 1)[0].upper()
                if verb in self.fail:
                    await say(self.fail[verb])
                    continue
                if verb in ("EHLO", "HELO"):
                    await say("250 fake")
                elif verb == "MAIL":
                    sender, recipients = line.split(":", 1)[1].strip(" <>"), []
                    await say("250 ok")
                elif verb == "RCPT":
                    recipients.append(line.split(":", 1)[1].strip(" <>"))
                    await say("250 ok")
                elif verb == "DATA":
                    await say("354 go on")
                    data = []
                    while (chunk := await reader.readline()) not in (b".\r\n", b""):
                        data.append(chunk[1:] if chunk.startswith(b"..") else chunk)
                    message = email.message_from_bytes(b"".join(data), policy=email.policy.default)
                    assert isinstance(message, EmailMessage)
                    self.messages.append(message)
                    self.envelopes.append((sender, recipients))
                    await say("250 queued")
                elif verb == "QUIT":
                    await say("221 bye")
                    return
                else:  # RSET, NOOP
                    await say("250 ok")
        finally:
            writer.close()
