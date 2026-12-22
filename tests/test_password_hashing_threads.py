"""Argon2 runs in a worker thread, so a login or a registration does not stop
the event loop and other requests keep being served meanwhile (#252).

The hasher here holds each hash and verify until the test lets it go, and it
lets it go only after another request has answered. If hashing ran on the
event loop, that request could not run, the hasher would give up waiting and
the test would fail."""

import asyncio
import threading
import time

import pytest

import app.core.security as security

WAIT_SECONDS = 5


class _HeldHasher:
    """Once armed, holds each hash until `release` is set, then delegates to
    the real (cheap) hasher. Unarmed it only delegates, so fixtures that
    register or log in a user (such as `user`) never get held, whatever
    their order."""

    def __init__(self, inner):
        self.inner = inner
        self.armed = threading.Event()
        self.release = threading.Event()
        self.entered = threading.Event()
        self.released_in_time: list[bool] = []

    def arm(self):
        self.armed.set()

    def _hold(self):
        if not self.armed.is_set():
            return
        self.entered.set()
        self.released_in_time.append(self.release.wait(WAIT_SECONDS))

    def hash(self, password):
        self._hold()
        return self.inner.hash(password)

    def verify(self, password_hash, password):
        self._hold()
        return self.inner.verify(password_hash, password)

    def check_needs_rehash(self, password_hash):
        # Reads the hash's header only (#328): nothing to hold.
        return self.inner.check_needs_rehash(password_hash)


@pytest.fixture
def held_hasher(monkeypatch):
    hasher = _HeldHasher(security.ph)
    monkeypatch.setattr(security, "ph", hasher)
    yield hasher
    # Also when the test failed before letting it go: a hash still held
    # would keep a thread of the shared pool from the next tests.
    hasher.release.set()


async def _another_request_answers_while(client, hasher, pending):
    """True when GET / answers while `pending` is still inside the hasher."""
    # Wait off the loop, so the wait itself never blocks it.
    entered = await asyncio.to_thread(hasher.entered.wait, WAIT_SECONDS)
    assert entered, "the request never reached the password hasher"
    try:
        root = await asyncio.wait_for(client.get("/"), WAIT_SECONDS)
        return root.status_code == 200 and not pending.done()
    finally:
        hasher.release.set()


async def test_other_requests_are_served_while_a_login_verifies_the_password(
    client, held_hasher, user
):
    held_hasher.arm()
    login = asyncio.create_task(
        client.post(
            "/api/v1/auth/login", json={"email": user["email"], "password": user["password"]}
        )
    )

    served = await _another_request_answers_while(client, held_hasher, login)

    assert (await login).status_code == 200
    assert held_hasher.released_in_time == [True]
    assert served


async def test_other_requests_are_served_while_a_registration_hashes_the_password(
    client, held_hasher
):
    held_hasher.arm()
    register = asyncio.create_task(
        client.post(
            "/api/v1/auth/register",
            json={"email": "new@example.com", "password": "tram-violet-36"},
        )
    )

    served = await _another_request_answers_while(client, held_hasher, register)

    assert (await register).status_code == 201
    assert held_hasher.released_in_time == [True]
    assert served


async def test_no_more_hashes_at_once_than_the_limit(monkeypatch):
    """Each Argon2 hash takes 64 MiB: a burst of logins must not run them
    all at once, only HASH_WORKERS of them, the rest wait their turn."""
    inner = security.ph
    lock = threading.Lock()
    running = 0
    most = 0

    class Counting:
        def verify(self, password_hash, password):
            nonlocal running, most
            with lock:
                running += 1
                most = max(most, running)
            time.sleep(0.05)
            with lock:
                running -= 1
            return inner.verify(password_hash, password)

    password_hash = await security.hash_password("tram-violet-36")
    monkeypatch.setattr(security, "ph", Counting())

    results = await asyncio.gather(
        *(
            security.verify_password(password_hash, "tram-violet-36")
            for _ in range(security.HASH_WORKERS + 4)
        )
    )

    assert all(results)
    assert 1 <= most <= security.HASH_WORKERS


@pytest.mark.parametrize(
    ("usable", "parallelism", "workers"),
    [({0, 1}, 4, 1), (set(range(8)), 4, 2), (set(range(12)), 4, 3), (set(range(4)), 1, 4)],
)
def test_hash_workers_count_the_cores_the_process_may_use(
    monkeypatch, usable, parallelism, workers
):
    """A container pinned to 2 cores of a 32-core host gets 1 worker, not 8:
    os.cpu_count() counts the host, the affinity mask counts this process."""
    monkeypatch.setattr(security.os, "cpu_count", lambda: 32)
    monkeypatch.setattr(security.os, "sched_getaffinity", lambda pid: usable, raising=False)

    assert security._hash_workers(parallelism) == workers


def test_hash_workers_without_an_affinity_mask_count_all_cores(monkeypatch):
    """Windows and macOS have no sched_getaffinity: all cores, as before."""
    monkeypatch.setattr(security.os, "cpu_count", lambda: 12)
    monkeypatch.delattr(security.os, "sched_getaffinity", raising=False)

    assert security._hash_workers(4) == 3


def test_password_hash_workers_setting_overrides_the_count(monkeypatch):
    """A CPU quota (docker --cpus) is not visible to the process, so
    PASSWORD_HASH_WORKERS sets the pool size by hand (#231); unset, it is
    counted from the cores as above."""
    monkeypatch.setattr(security.os, "cpu_count", lambda: 32)
    monkeypatch.setattr(security.os, "sched_getaffinity", lambda pid: set(range(32)), raising=False)

    assert security._pool_size(2, 4) == 2
    assert security._pool_size(None, 4) == 8


async def test_hashing_functions_run_outside_the_event_loop_thread(monkeypatch):
    loop_thread = threading.get_ident()
    threads: list[int] = []
    inner = security.ph

    class Recording:
        def hash(self, password):
            threads.append(threading.get_ident())
            return inner.hash(password)

        def verify(self, password_hash, password):
            threads.append(threading.get_ident())
            return inner.verify(password_hash, password)

    monkeypatch.setattr(security, "ph", Recording())

    password_hash = await security.hash_password("tram-violet-36")
    assert await security.verify_password(password_hash, "tram-violet-36")
    assert not await security.verify_password(password_hash, "password124")

    assert len(threads) == 3
    assert loop_thread not in threads
