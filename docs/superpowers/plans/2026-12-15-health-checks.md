# Health checks /health and /health/ready (#229) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `GET /health` says the API process is alive; `GET /health/ready` says whether the database, Redis and the background worker are usable, with 503 when any is not.

**Architecture:** A new module `app/modules/health/` (service + thin router), mounted at the root, not under `/api/v1`. The worker gets a heartbeat: a beat task `worker.heartbeat` every `HEARTBEAT_INTERVAL` writes a Redis key with a TTL of `HEARTBEAT_TTL`; the key exists only while the worker keeps consuming tasks. Readiness runs three checks concurrently, each bounded by `CHECK_TIMEOUT`: `SELECT 1` through `get_session`, Redis `PING`, and the heartbeat key. Health requests are dropped from the uvicorn access log by a filter.

**Tech Stack:** FastAPI, async SQLAlchemy 2, redis-py 8.2 (`redis.asyncio` in the API, the sync client in the Celery worker), Celery 5.7 beat, pytest, fakeredis (new dev dependency).

**Spec:** issue #229: "Додати `GET /health` (процес живий, без залежностей) і `GET /health/ready` (БД, Redis, свіжий heartbeat worker). Без авторизації, без витоку версій і секретів у відповіді." Acceptance: tests for DB down → 503, Redis down → 503, worker without heartbeat → 503; the endpoints are not logged as noise; OpenAPI and `schema.d.ts` regenerated. Part of #41; blocks #232 and #234.

## Global Constraints

- SQL and checks live in `app/modules/health/service.py`; `router.py` only maps results to HTTP.
- Settings only through `app/core/config.py`: the Redis URL is `settings.REDIS_URL`; no new setting.
- No auth on either endpoint. Responses carry only `status` and the check names with `"ok"` / `"fail"`: no version, host, URL, exception text or timing.
- Paths: exactly `/health` and `/health/ready`, at the app root.
- Values: `CHECK_TIMEOUT = 2` seconds per check; `HEARTBEAT_INTERVAL = timedelta(seconds=30)`; `HEARTBEAT_TTL = 90` seconds (three missed beats); `HEARTBEAT_KEY = "taskflow:worker:heartbeat"`.
- No schema change, no migration. `app/modules/telegram/` and `app/modules/notifications/channels.py` are not touched; `app/worker.py` is (main queue file, not the bot).
- `frontend/openapi.json` and `frontend/src/lib/api/schema.d.ts` regenerated with `python -m scripts.export_openapi frontend/openapi.json` and `npm run gen:api` (CI diffs both).

## Review Focus

1. A hung dependency (DB accepts the TCP connection but never answers) must not hang the probe: readiness answers within about `CHECK_TIMEOUT` with that check `"fail"` (Task 2 test with a never-finishing check).
2. A failed check logs a warning naming the check and the exception class only, never the exception text (it can carry a URL); the response stays without details (Task 2 test asserts both).
3. The access-log filter matches the paths exactly (query string ignored): `/healthy` or `/api/v1/health…` are still logged (Task 4 test).
4. A Redis outage fails both `redis` and `worker` (the heartbeat cannot be read), not a 500 (Task 2 test).
5. Readiness is for monitoring, not for gating API traffic: a worker outage would otherwise take the API out of rotation. The README says container health checks use `/health` (#232, #234 rely on this).

---

### Task 1: `GET /health` liveness

**Files:**
- Create: `app/modules/health/__init__.py`, `app/modules/health/schemas.py`, `app/modules/health/router.py`
- Modify: `app/main.py` (include the router at the root, next to `app.include_router(api_v1)`)
- Test: `tests/test_health.py` (new)

**Interfaces:**
- Produces: `router = APIRouter(tags=["health"])` in `app/modules/health/router.py`; `class Liveness(BaseModel): status: Literal["ok"]` in `schemas.py`.

- [ ] **Step 1: Write the failing test**

```python
async def test_health_is_ok_without_auth_or_details(client):
    r = await client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pytest tests/test_health.py -v`
Expected: FAIL (`404 != 200`).

- [ ] **Step 3: Implement `GET /health` returning `Liveness(status="ok")`, response_model `Liveness`; include the router in `app/main.py`**

- [ ] **Step 4: Run it to verify it passes**

Run: `pytest tests/test_health.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/modules/health app/main.py tests/test_health.py
git commit -m "Health: GET /health says the API process is alive (#229)"
```

### Task 2: `GET /health/ready` with database, Redis and worker checks

**Files:**
- Create: `app/modules/health/service.py`
- Modify: `app/modules/health/schemas.py`, `app/modules/health/router.py`, `requirements-dev.txt` (add `fakeredis==2.41.0`)
- Test: `tests/test_health.py`

**Interfaces:**
- Produces (`service.py`):
  - constants `CHECK_TIMEOUT`, `HEARTBEAT_KEY`, `HEARTBEAT_TTL`, `HEARTBEAT_INTERVAL` (values in Global Constraints);
  - `def redis_client() -> redis.asyncio.Redis` (from `settings.REDIS_URL`, `socket_connect_timeout=CHECK_TIMEOUT`, `socket_timeout=CHECK_TIMEOUT`);
  - `def sync_redis_client() -> redis.Redis` (same, sync; used by Task 3);
  - `async def readiness(session: AsyncSession) -> dict[str, bool]`: keys `"database"`, `"redis"`, `"worker"`, in that order; checks run with `asyncio.gather`, each in `asyncio.wait_for(..., CHECK_TIMEOUT)`; any exception or timeout → `False` and `logger.warning("readiness check %s failed: %s", name, type(e).__name__)`. The client from `redis_client()` is closed (`aclose()`) after the checks. `redis` = `PING` answers; `worker` = `EXISTS HEARTBEAT_KEY` is 1.
- Produces (`schemas.py`): `Check = Literal["ok", "fail"]`; `class Readiness(BaseModel): status: Check; checks: ReadinessChecks` with `class ReadinessChecks(BaseModel): database: Check; redis: Check; worker: Check`.
- Router: `GET /health/ready`, response_model `Readiness`, `responses={503: {"model": Readiness}}`; 200 when all three are true, else 503 with the same body shape and `status: "fail"`.

Tests call service functions through the module (`from app.modules.health import service as health_service`) and patch `health_service.redis_client` with `lambda: fakeredis.FakeAsyncRedis(server=server)` (one `fakeredis.FakeServer()` per test, fixture `fake_redis`).

- [ ] **Step 1: Write the failing tests**

```python
async def test_ready_when_database_redis_and_worker_are_up(client, fake_redis):
    await fake_redis.set(health_service.HEARTBEAT_KEY, 1, ex=health_service.HEARTBEAT_TTL)
    r = await client.get("/health/ready")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "checks": {"database": "ok", "redis": "ok", "worker": "ok"}}


async def test_not_ready_without_worker_heartbeat(client, fake_redis):
    r = await client.get("/health/ready")
    assert r.status_code == 503
    assert r.json() == {
        "status": "fail",
        "checks": {"database": "ok", "redis": "ok", "worker": "fail"},
    }


async def test_not_ready_when_redis_is_down(client, monkeypatch, caplog):
    # A real client on a port nothing listens on: connection refused.
    monkeypatch.setattr(settings, "REDIS_URL", "redis://127.0.0.1:1/0")
    r = await client.get("/health/ready")
    assert r.status_code == 503
    assert r.json()["checks"] == {"database": "ok", "redis": "fail", "worker": "fail"}
    assert "readiness check redis failed: ConnectionError" in caplog.text
    assert "127.0.0.1" not in r.text and "127.0.0.1" not in caplog.text


async def test_not_ready_when_database_is_down(client, fake_redis, db_engine):
    # get_session overridden with a session on a port nothing listens on.
    await fake_redis.set(health_service.HEARTBEAT_KEY, 1, ex=health_service.HEARTBEAT_TTL)
    ...  # override app.dependency_overrides[get_session] with a session of
    #      create_async_engine("postgresql+asyncpg://u:p@127.0.0.1:1/x")
    r = await client.get("/health/ready")
    assert r.status_code == 503
    assert r.json()["checks"] == {"database": "fail", "redis": "ok", "worker": "ok"}
    assert "u:p" not in r.text


async def test_a_hung_check_fails_within_the_timeout(client, fake_redis, monkeypatch):
    monkeypatch.setattr(health_service, "CHECK_TIMEOUT", 0.2)
    # a redis client whose ping never returns
    ...  # patch health_service.redis_client with an object whose async ping() awaits asyncio.Event().wait()
    started = time.monotonic()
    r = await client.get("/health/ready")
    assert r.status_code == 503 and r.json()["checks"]["redis"] == "fail"
    assert time.monotonic() - started < 1.5
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pytest tests/test_health.py -v`
Expected: the five new tests FAIL (`404 != 200` / `404 != 503`, or ImportError for `health_service` until `service.py` exists: create it empty first so the failure is the 404).

- [ ] **Step 3: Implement `service.readiness`, the schemas and `GET /health/ready`; add fakeredis to `requirements-dev.txt` and install it**

- [ ] **Step 4: Run the health tests and mypy**

Run: `pytest tests/test_health.py -v` and `mypy app`
Expected: all pass, no mypy issues.

- [ ] **Step 5: Commit**

```bash
git add app/modules/health requirements-dev.txt tests/test_health.py
git commit -m "Health: GET /health/ready checks the database, Redis and the worker heartbeat (#229)"
```

### Task 3: worker heartbeat

**Files:**
- Modify: `app/worker.py` (new task `worker.heartbeat`, beat entry `"worker-heartbeat"` with `schedule=HEARTBEAT_INTERVAL.total_seconds()` and `options={"expires": HEARTBEAT_INTERVAL.total_seconds()}`; module docstring: the readiness check)
- Modify: `app/modules/health/service.py` (`def record_heartbeat(client: redis.Redis) -> None`: `SET HEARTBEAT_KEY <unix time> EX HEARTBEAT_TTL`)
- Test: `tests/test_health.py`

**Interfaces:**
- Consumes: `HEARTBEAT_KEY`, `HEARTBEAT_TTL`, `HEARTBEAT_INTERVAL`, `sync_redis_client()` from Task 2.
- Produces: `@celery_app.task(name="worker.heartbeat") def heartbeat() -> None` in `app/worker.py`, calling `health_service.record_heartbeat(health_service.sync_redis_client())` and closing the client.

- [ ] **Step 1: Write the failing tests**

```python
async def test_worker_heartbeat_makes_the_worker_ready(client, fake_redis, monkeypatch):
    monkeypatch.setattr(
        health_service, "sync_redis_client", lambda: fakeredis.FakeRedis(server=fake_redis.server)
    )
    worker.heartbeat()
    assert 0 < await fake_redis.ttl(health_service.HEARTBEAT_KEY) <= health_service.HEARTBEAT_TTL
    r = await client.get("/health/ready")
    assert r.json()["checks"]["worker"] == "ok"


def test_heartbeat_runs_more_often_than_it_expires():
    entry = worker.celery_app.conf.beat_schedule["worker-heartbeat"]
    assert entry["task"] == "worker.heartbeat"
    assert entry["schedule"] == health_service.HEARTBEAT_INTERVAL.total_seconds()
    assert 2 * entry["schedule"] < health_service.HEARTBEAT_TTL
```

(Task 2's `fake_redis` fixture yields a `FakeAsyncRedis(server=server)`; Task 3 needs the same `server` for the sync client, so the fixture sets it as `fake_redis.server`.)

- [ ] **Step 2: Run them to verify they fail**

Run: `pytest tests/test_health.py -k heartbeat -v`
Expected: FAIL (`AttributeError: ... no attribute 'heartbeat'`, `KeyError: 'worker-heartbeat'`).

- [ ] **Step 3: Implement `record_heartbeat`, the task and the beat entry**

- [ ] **Step 4: Run the health and worker tests**

Run: `pytest tests/test_health.py tests/test_worker.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add app/worker.py app/modules/health/service.py tests/test_health.py
git commit -m "Worker: heartbeat in Redis every 30 s for /health/ready (#229)"
```

### Task 4: health requests are not in the access log

**Files:**
- Create: `app/modules/health/logging.py` (`class HealthAccessFilter(logging.Filter)`, `HEALTH_PATHS = frozenset({"/health", "/health/ready"})`)
- Modify: `app/main.py` (`logging.getLogger("uvicorn.access").addFilter(HealthAccessFilter())` at import, once: skip if one is already attached)
- Test: `tests/test_health.py`

**Interfaces:**
- Produces: `HealthAccessFilter.filter(record) -> bool`: False when `record.args` is uvicorn's access tuple `(client, method, path, http_version, status)` and the path without its query string is in `HEALTH_PATHS`; True otherwise (including records with other args).

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.parametrize(
    ("path", "logged"),
    [
        ("/health", False),
        ("/health/ready", False),
        ("/health?probe=1", False),
        ("/healthy", True),
        ("/api/v1/tasks", True),
        ("/api/v1/health", True),
    ],
)
def test_access_log_skips_only_health_requests(path, logged):
    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:5000", "GET", path, "1.1", 200),
        None,
    )
    assert HealthAccessFilter().filter(record) is logged


def test_the_filter_is_on_the_uvicorn_access_logger():
    filters = logging.getLogger("uvicorn.access").filters
    assert sum(isinstance(f, HealthAccessFilter) for f in filters) == 1
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pytest tests/test_health.py -k access -v`
Expected: FAIL (ImportError for `app.modules.health.logging` until the file exists: create the class returning True first, so the parametrized cases with `logged=False` and the logger test fail).

- [ ] **Step 3: Implement the filter and attach it in `app/main.py`**

- [ ] **Step 4: Run the health tests**

Run: `pytest tests/test_health.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add app/modules/health/logging.py app/main.py tests/test_health.py
git commit -m "Health: keep /health and /health/ready out of the access log (#229)"
```

### Task 5: OpenAPI, API types and README

**Files:**
- Modify: `frontend/openapi.json`, `frontend/src/lib/api/schema.d.ts` (generated), `README.md` (new section «Health checks» next to the worker section: both paths, the response, 503 meaning, the 30 s / 90 s heartbeat, that container health checks use `/health` and `/health/ready` is for monitoring)

- [ ] **Step 1: Regenerate**

Run: `python -m scripts.export_openapi frontend/openapi.json`, then in `frontend/`: `npm ci` (if `node_modules` is missing) and `npm run gen:api`.
Expected: the diff adds `/health`, `/health/ready`, `Liveness`, `Readiness`, `ReadinessChecks` and nothing else.

- [ ] **Step 2: Write the README section**

- [ ] **Step 3: Run the full checks**

Run: `ruff check .`, `ruff format --check .`, `mypy`, `pytest -q`; in `frontend/`: `npm run typecheck`, `npm run format:check`; the CI openapi diff: `python -m scripts.export_openapi $TMP/openapi.json && diff -u frontend/openapi.json $TMP/openapi.json`.
Expected: all pass, empty diff.

- [ ] **Step 4: Commit**

```bash
git add frontend/openapi.json frontend/src/lib/api/schema.d.ts README.md
git commit -m "Health: OpenAPI, API types and README for /health and /health/ready (#229)"
```
