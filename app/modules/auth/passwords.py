"""The rules for a new password (#207), at registration and at a change
(#237), after NIST SP 800-63B: 8 to 128 characters (the schemas check the
length), any characters, no rules about capitals, digits or symbols, and
none of these:

- one of the most common passwords (two top-10,000 lists in data/, about
  12,400 in all), in any case: "Password" is as easy to guess as
  "password";
- one that holds the user's email, or the name before its "@" (4 letters or
  more, the part before a "+" tag);
- one that has leaked, by Pwned Passwords. Only the first 5 characters of
  the password's SHA-1 go there (k-anonymity), with padding, so the service
  learns neither the password nor how many hashes matched. If it does not
  answer in time, or answers something else, the password is not held up:
  an outage there must not stop anyone registering.

The frontend shows the same rules and a strength meter, but it can be
bypassed: these are the ones that count."""

import hashlib
import logging
from functools import cache
from pathlib import Path
from typing import Literal

import aiohttp

from app.core.config import settings

logger = logging.getLogger(__name__)

PWNED_RANGE_URL = "https://api.pwnedpasswords.com/range/"
_DATA = Path(__file__).with_name("data")
# Two lists of SecLists (data/README.md): an older top 10,000 and Xato's of
# 10 million leaked passwords, which has newer ones such as "password123".
COMMON_PASSWORDS = (
    _DATA / "common-passwords.txt",
    _DATA / "xato-net-10-million-passwords-10000.txt",
)
# A shorter name before the "@" ("jo", "ann") is in too many words to refuse.
EMAIL_NAME_MIN = 4

Reason = Literal["common", "contains_email", "breached"]

MESSAGES: dict[Reason, str] = {
    "common": "This password is too common. Choose one that is harder to guess.",
    "contains_email": "The password must not contain your email.",
    "breached": ("This password has appeared in a data breach. Choose a different one."),
}


class WeakPassword(ValueError):
    """The new password breaks one of the rules; `reason` says which."""

    def __init__(self, reason: Reason):
        super().__init__(reason)
        self.reason: Reason = reason

    @property
    def message(self) -> str:
        return MESSAGES[self.reason]


@cache
def _common() -> frozenset[str]:
    return frozenset(
        line.strip().lower()
        for path in COMMON_PASSWORDS
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    )


def is_common(password: str) -> bool:
    return password.lower() in _common()


def holds_email(password: str, email: str) -> bool:
    password, email = password.lower(), email.lower()
    if email in password:
        return True
    name = email.partition("@")[0].partition("+")[0]
    return len(name) >= EMAIL_NAME_MIN and name in password


async def is_leaked(password: str) -> bool:
    """Whether Pwned Passwords has seen the password. False when the check is
    off or the service fails: then the password is not held up."""
    if not settings.PWNED_PASSWORDS_ENABLED:
        return False
    # Only the key of the lookup, not a use for security: a FIPS host allows it.
    digest = hashlib.sha1(password.encode(), usedforsecurity=False).hexdigest().upper()
    prefix, suffix = digest[:5], digest[5:]
    timeout = aiohttp.ClientTimeout(total=settings.PWNED_PASSWORDS_TIMEOUT_SECONDS)
    try:
        async with (
            aiohttp.ClientSession(timeout=timeout) as http,
            http.get(
                PWNED_RANGE_URL + prefix,
                headers={"Add-Padding": "true", "User-Agent": "taskflow"},
            ) as response,
        ):
            response.raise_for_status()
            body = await response.text()
        return _count_in(body, suffix) > 0
    except Exception as e:
        # Whatever went wrong (no answer, an error, a body that is not what
        # the API sends), registration goes on. Neither the password nor its
        # hash goes into the log.
        logger.warning("Pwned Passwords did not answer, password not checked: %s", type(e).__name__)
        return False


def _count_in(body: str, suffix: str) -> int:
    """How often the range answer has seen `suffix`; 0 for a padding entry
    or none. Raises ValueError on a count that is no plain number."""
    for line in body.splitlines():
        found, _, count = line.strip().partition(":")
        if found.upper() == suffix:
            count = count.strip()
            if not (count.isascii() and count.isdigit()):
                raise ValueError("not a count")
            return int(count)
    return 0


async def check_new(password: str, email: str) -> None:
    """Raises WeakPassword if the password breaks a rule. The cheap local
    checks go first, so a common password never reaches Pwned Passwords."""
    if is_common(password):
        raise WeakPassword("common")
    if holds_email(password, email):
        raise WeakPassword("contains_email")
    if await is_leaked(password):
        raise WeakPassword("breached")
