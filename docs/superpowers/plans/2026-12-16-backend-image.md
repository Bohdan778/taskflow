# Production backend image Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One backend image that runs the API by default, with a health check on `/health`, and that the worker, bot and migrations keep using with their own commands (#232).

**Architecture:** The existing `Dockerfile` (python:3.11-slim, user `taskflow` uid 1000) gets a default `CMD` running uvicorn on `0.0.0.0:8000`, `EXPOSE 8000`, and a `HEALTHCHECK` that requests `http://127.0.0.1:8000/health` with the Python standard library (slim has no curl). The services in `docker-compose.yml` that use the same image but run no HTTP server (`migrate`, `bot`) disable that health check; `worker` already has its own. The API service itself is added to compose in #234.

**Tech Stack:** Docker, python:3.11-slim, uvicorn 0.55 (+ httptools), docker compose.

**Spec:** issue #232; #40 sections B1 and B3.

## Global Constraints

- Non-root: the container runs as `taskflow` (uid 1000), not root.
- Platform: `linux/amd64` (the Hetzner server is x86).
- The health check uses `/health` (liveness), never `/health/ready`: a failing database or worker must not take the API out of service (README, "Health checks").
- `.env` and secrets never enter the image: `.dockerignore` stays a whitelist.
- One image for API, worker and bot.

## Review Focus

1. Worker and bot containers built from this image must not report `unhealthy` because of an HTTP check that does not apply to them.
2. `docker stop` must stop the API quickly: uvicorn must be PID 1 (exec-form `CMD`) and receive SIGTERM.
3. The API in a container must listen on `0.0.0.0`, otherwise the health check passes inside but nothing outside can reach it, or the reverse.
4. No `.env`, `.git`, `tests`, `frontend` or `__pycache__` inside the image.
5. The `/health` access-log filter (#229) still works with the CLI entry point, so the health check does not fill the log every 30 s.

---

### Task 1: The API runs by default and reports healthy

**Files:**
- Modify: `Dockerfile`
- Modify: `.dockerignore` (add `**/*.pyc` next to `**/__pycache__`)
- Modify: `docker-compose.yml` (`migrate` and `bot`: `healthcheck: {disable: true}`; header comment)
- Modify: `README.md` (Docker section: the image runs the API, the health check, `WEB_CONCURRENCY`, `FORWARDED_ALLOW_IPS`)

The image is configuration, so the RED/GREEN cycle is the container's own behaviour, checked with docker commands rather than pytest (ruling: TDD's configuration exception).

- [ ] **Step 1: RED, the current image runs nothing and has no health check**

Run: `docker build --platform linux/amd64 -t taskflow-backend:base .` on the base commit, then `docker image inspect taskflow-backend:base --format '{{json .Config.Cmd}} {{json .Config.Healthcheck}}'`
Expected: `Cmd` is the base image's `["python3"]` and `Healthcheck` is `null`.

- [ ] **Step 2: Dockerfile changes**

- `EXPOSE 8000`.
- `HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["python", "-c", "<urlopen http://127.0.0.1:8000/health, timeout 3>"]`: exits non-zero on any error or non-2xx.
- `CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]`, exec form.
- Header comment: what the image runs by default; worker, bot and migrate override `command`; uvicorn reads `WEB_CONCURRENCY` (number of processes) and `FORWARDED_ALLOW_IPS` (the proxy's address, #235) from the environment.

- [ ] **Step 3: GREEN, build and run**

Run:
```bash
docker build --platform linux/amd64 -t taskflow-backend:232 .
docker run -d --name tf232 -p 127.0.0.1:18000:8000 \
  -e SECRET_KEY=local-check-not-for-production \
  -e DATABASE_URL=postgresql+asyncpg://x:x@127.0.0.1:1/x \
  taskflow-backend:232
```
Then, after up to 30 s: `docker inspect tf232 --format '{{.State.Health.Status}}'` and `curl -s http://127.0.0.1:18000/health`.
Expected: `healthy`; `{"status":"ok"}` (no database is needed for liveness).

- [ ] **Step 4: Image properties**

Run: `docker image inspect taskflow-backend:232 --format '{{.Architecture}} {{.Os}} {{.Size}}'`, `docker exec tf232 id`, `docker exec tf232 sh -c 'ls -a /app; test ! -e /app/.env'`, `docker logs tf232`.
Expected: `amd64 linux`, size recorded in the PR; `uid=1000(taskflow)`; `/app` holds only `alembic.ini app migrations requirements.txt`; the log has no `GET /health` lines.

- [ ] **Step 5: Stop is fast**

Run: `time docker stop tf232`
Expected: well under Docker's 10 s timeout (uvicorn got SIGTERM as PID 1).

- [ ] **Step 6: Compose services still work**

Run: `docker compose up -d --build` then `docker compose ps`.
Expected: `postgres`, `redis` and `worker` are `healthy`, `migrate` exited 0. Then `docker compose --profile telegram run --rm bot` without a token exits with its usual message, and `docker compose config` shows `disable: true` for `migrate` and `bot`.

- [ ] **Step 7: Commit**

```bash
git add Dockerfile .dockerignore docker-compose.yml README.md
git commit -m "Docker: the backend image runs the API with a /health check (#232)"
```
