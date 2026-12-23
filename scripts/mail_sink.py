"""A mail server that delivers nothing (#208): it takes every email over
plain SMTP and writes it to a folder, one .eml file each, for the browser
tests (frontend/e2e/mail.ts reads them). Only on 127.0.0.1, without TLS or
login: for CI and local tests, never for real mail.

    python -m scripts.mail_sink --port 1025 --dir /tmp/taskflow-mail

Mailpit (docker compose --profile mail) does the same with a web page to
read the emails; this one needs nothing but Python."""

import argparse
import asyncio
import itertools
from pathlib import Path

_counter = itertools.count(1)


async def _serve(folder: Path, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    async def say(line: str) -> None:
        writer.write(line.encode() + b"\r\n")
        await writer.drain()

    try:
        await say("220 taskflow mail sink")
        while raw := await reader.readline():
            verb = raw.decode(errors="replace").split(" ", 1)[0].strip().upper()
            if verb in ("EHLO", "HELO"):
                await say("250 mail sink")
            elif verb == "DATA":
                await say("354 go on")
                lines = []
                while (line := await reader.readline()) not in (b".\r\n", b""):
                    lines.append(line[1:] if line.startswith(b"..") else line)
                name = f"{next(_counter):05d}.eml"
                # Written under another name first: a reader never sees half a file.
                part = folder / f".{name}.part"
                part.write_bytes(b"".join(lines))
                part.rename(folder / name)
                await say("250 queued")
            elif verb == "QUIT":
                await say("221 bye")
                return
            else:  # MAIL, RCPT, RSET, NOOP
                await say("250 ok")
    finally:
        writer.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=1025)
    parser.add_argument("--dir", type=Path, required=True)
    args = parser.parse_args()
    folder: Path = args.dir
    folder.mkdir(parents=True, exist_ok=True)
    server = await asyncio.start_server(lambda r, w: _serve(folder, r, w), "127.0.0.1", args.port)
    print(f"mail sink on 127.0.0.1:{args.port}, writing to {folder}", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
