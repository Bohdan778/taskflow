"""The rules for a new password (#207), at registration and at a change.

NIST SP 800-63B: a minimum length and long passphrases allowed, no rules
about which kinds of characters to use, and no password that is common, has
leaked, or holds the user's email. Leaks are looked up in Pwned Passwords by
k-anonymity, and an outage of that service does not stop anyone."""

import hashlib

import pytest
import pytest_asyncio

from tests.pwned_fake import FakePwned

API = "/api/v1"
REGISTER = f"{API}/auth/register"
CHANGE = f"{API}/auth/change-password"
LOGIN = f"{API}/auth/login"
GOOD = "violet tram ladder 42"


@pytest_asyncio.fixture
async def pwned(monkeypatch):
    """The leak check on, answered by tests/pwned_fake.py."""
    from aiohttp.test_utils import TestServer

    from app.core.config import settings
    from app.modules.auth import passwords

    fake = FakePwned()
    async with TestServer(fake.app()) as server:
        monkeypatch.setattr(settings, "PWNED_PASSWORDS_ENABLED", True)
        monkeypatch.setattr(passwords, "PWNED_RANGE_URL", str(server.make_url("/range/")))
        yield fake


async def _register(client, password: str, email: str = "ann@example.com"):
    return await client.post(REGISTER, json={"email": email, "password": password})


def _field_error(r, field: str) -> tuple[str, str]:
    """The code and the type of the one detail about `field`."""
    body = r.json()["error"]
    [detail] = [d for d in body["details"] if d["loc"] == ["body", field]]
    return body["code"], detail["type"]


# --- common passwords -----------------------------------------------------------


@pytest.mark.parametrize(
    "password", ["12345678", "password", "Password", "qwertyuiop", "password123"]
)
async def test_a_common_password_is_refused_at_registration(client, password):
    r = await _register(client, password)

    assert r.status_code == 422, r.text
    assert _field_error(r, "password") == ("weak_password", "password_common")
    # No account was made with it.
    login = await client.post(LOGIN, json={"email": "ann@example.com", "password": password})
    assert login.status_code == 401


async def test_the_refusal_says_what_to_do(client):
    r = await _register(client, "12345678")

    [detail] = r.json()["error"]["details"]
    assert "common" in detail["msg"].lower()


async def test_a_long_passphrase_with_no_digits_or_capitals_is_fine(client):
    r = await _register(client, "the quick brown fox naps under a warm lamp")

    assert r.status_code == 201, r.text


async def test_a_password_of_128_characters_is_fine_and_129_is_not(client):
    phrase = ("correct horse battery staple " * 5)[:128]
    assert (await _register(client, phrase)).status_code == 201
    r = await _register(client, phrase + "x", email="bob@example.com")
    assert r.status_code == 422


async def test_8_characters_is_still_the_minimum(client):
    assert (await _register(client, "zq7!vm2k")).status_code == 201
    assert (await _register(client, "zq7!vm2", email="bob@example.com")).status_code == 422


# --- the user's email -------------------------------------------------------------


@pytest.mark.parametrize(
    "password",
    ["annabelle@example.com", "my-annabelle@example.com!", "annabelle2024!", "ANNABELLE-x9"],
)
async def test_a_password_holding_the_email_is_refused(client, password):
    r = await _register(client, password, email="annabelle@example.com")

    assert r.status_code == 422, r.text
    assert _field_error(r, "password") == ("weak_password", "password_contains_email")


async def test_a_short_name_before_the_at_is_not_held_against_the_password(client):
    """ "jo" is in plenty of words: only names of 4 letters or more count."""
    r = await _register(client, "jovial meadow walk", email="jo@example.com")

    assert r.status_code == 201, r.text


async def test_the_part_before_a_plus_counts_as_the_name(client):
    r = await _register(client, "annabelle-77-sky", email="annabelle+todo@example.com")

    assert r.status_code == 422
    assert _field_error(r, "password")[1] == "password_contains_email"


# --- leaked passwords (Pwned Passwords) ---------------------------------------------


async def test_a_leaked_password_is_refused(client, pwned):
    pwned.leak("sunflower-river-7")

    r = await _register(client, "sunflower-river-7")

    assert r.status_code == 422, r.text
    assert _field_error(r, "password") == ("weak_password", "password_breached")


async def test_only_the_first_five_characters_of_the_hash_are_sent(client, pwned):
    """k-anonymity: neither the password nor its full hash leaves the server,
    and padding hides how many hashes share the prefix."""
    await _register(client, GOOD)

    digest = hashlib.sha1(GOOD.encode()).hexdigest().upper()
    assert pwned.asked == [(digest[:5], True)]


async def test_a_password_not_in_the_leaks_is_fine(client, pwned):
    pwned.leak("something else entirely")

    assert (await _register(client, GOOD)).status_code == 201


async def test_padding_lines_do_not_count_as_leaks(client, pwned, monkeypatch):
    """Padding entries have a count of 0: a match among them is no leak."""
    from app.modules.auth import passwords

    pwned.leak(GOOD, count=0)

    assert await passwords.is_leaked(GOOD) is False


@pytest.mark.parametrize("status", [500, 503, 429])
async def test_registration_goes_on_when_the_leak_service_fails(client, pwned, status):
    pwned.broken = status

    assert (await _register(client, GOOD)).status_code == 201


async def test_registration_goes_on_when_the_leak_service_answers_garbage(client, pwned):
    """Not text in UTF-8: no 500, the password is not held up."""
    pwned.raw = b"\xff\xfe\x00broken"

    assert (await _register(client, GOOD)).status_code == 201


async def test_a_count_that_is_no_number_is_no_leak(client, pwned):
    """ "²" passes str.isdigit() but int() refuses it."""
    suffix = hashlib.sha1(GOOD.encode()).hexdigest().upper()[5:]
    pwned.raw = f"{suffix}:\u00b2".encode()

    assert (await _register(client, GOOD)).status_code == 201


async def test_the_lookup_works_where_sha1_is_barred_for_security(client, pwned, monkeypatch):
    """On a FIPS host hashlib refuses SHA-1 unless it is not for security,
    as here: the hash is only the key of the lookup."""
    from app.modules.auth import passwords

    real = hashlib.sha1

    def fips_sha1(data=b"", *, usedforsecurity=True):
        if usedforsecurity:
            raise ValueError("[digital envelope routines] unsupported")
        return real(data, usedforsecurity=False)

    monkeypatch.setattr(passwords.hashlib, "sha1", fips_sha1)
    pwned.leak("sunflower-river-7")

    r = await _register(client, "sunflower-river-7")
    assert _field_error(r, "password")[1] == "password_breached"


async def test_a_failed_lookup_logs_neither_the_password_nor_its_hash(client, pwned, caplog):
    pwned.broken = 503
    digest = hashlib.sha1(GOOD.encode()).hexdigest()

    with caplog.at_level("DEBUG"):
        assert (await _register(client, GOOD)).status_code == 201

    # The API's own lines; the stand-in's access log shows the prefix it was
    # asked for, which is all that leaves the server anyway.
    logged = " ".join(r.getMessage().lower() for r in caplog.records if r.name.startswith("app."))
    assert "pwned passwords did not answer" in logged
    assert GOOD not in logged
    assert digest[:5] not in logged and digest[5:] not in logged


async def test_a_password_beyond_ascii_is_looked_up_by_its_utf8(client, pwned):
    phrase = "пароль їжак ґанок 7"
    pwned.leak(phrase)

    r = await _register(client, phrase)

    assert _field_error(r, "password")[1] == "password_breached"
    digest = hashlib.sha1(phrase.encode("utf-8")).hexdigest().upper()
    assert pwned.asked == [(digest[:5], True)]


async def test_registration_goes_on_when_the_leak_service_is_slow(client, pwned, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "PWNED_PASSWORDS_TIMEOUT_SECONDS", 0.2)
    pwned.delay = 2

    assert (await _register(client, GOOD)).status_code == 201


async def test_registration_goes_on_when_the_leak_service_is_unreachable(client, monkeypatch):
    from app.core.config import settings
    from app.modules.auth import passwords

    monkeypatch.setattr(settings, "PWNED_PASSWORDS_ENABLED", True)
    monkeypatch.setattr(passwords, "PWNED_RANGE_URL", "http://127.0.0.1:1/range/")

    assert (await _register(client, GOOD)).status_code == 201


async def test_the_leak_check_can_be_switched_off(client, pwned, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "PWNED_PASSWORDS_ENABLED", False)
    pwned.leak(GOOD)

    assert (await _register(client, GOOD)).status_code == 201
    assert pwned.asked == []


async def test_a_common_password_is_refused_without_asking_the_leak_service(client, pwned):
    await _register(client, "12345678")

    assert pwned.asked == []


# --- the same rules at a password change (#237) ---------------------------------------


async def _change(client, user, new: str):
    return await client.post(
        CHANGE,
        json={"current_password": user["password"], "new_password": new},
        headers=user["headers"],
    )


async def test_a_common_new_password_is_refused_at_a_change(client, user):
    r = await _change(client, user, "1234567890")

    assert r.status_code == 422, r.text
    assert _field_error(r, "new_password") == ("weak_password", "password_common")
    # The old password still works.
    login = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})
    assert login.status_code == 200


async def test_a_new_password_holding_the_email_is_refused_at_a_change(client, user):
    # The user fixture's email is user@example.com.
    r = await _change(client, user, "user@example.com-2025")

    assert r.status_code == 422
    assert _field_error(r, "new_password")[1] == "password_contains_email"


async def test_a_leaked_new_password_is_refused_at_a_change(client, user, pwned):
    pwned.leak("sunflower-river-7")

    r = await _change(client, user, "sunflower-river-7")

    assert r.status_code == 422
    assert _field_error(r, "new_password")[1] == "password_breached"


async def test_a_wrong_current_password_is_told_before_the_new_one_is_judged(client, user):
    r = await client.post(
        CHANGE,
        json={"current_password": "not-it-at-all", "new_password": "12345678"},
        headers=user["headers"],
    )

    assert r.status_code == 400
    assert r.json()["error"]["code"] == "wrong_password"


async def test_a_good_new_password_still_changes(client, user):
    assert (await _change(client, user, GOOD)).status_code == 200
