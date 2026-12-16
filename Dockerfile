# Backend image (#232): one image for the API, the worker, the bot and the
# migrations. By default it runs the API on port 8000; docker-compose.yml
# gives the worker, the bot and migrate their own `command`.
#
# uvicorn reads from the environment:
#   WEB_CONCURRENCY      number of API processes (default 1)
#   FORWARDED_ALLOW_IPS  address of the reverse proxy whose X-Forwarded-*
#                        headers are trusted (default 127.0.0.1,::1; Caddy, #235)
#   UVICORN_TIMEOUT_KEEP_ALIVE  seconds an idle connection stays open (125
#                        here, uvicorn's own default is 5): longer than
#                        Caddy keeps idle upstream connections (2 min), or
#                        Caddy may send a request on a connection uvicorn has
#                        just closed and answer a POST with 502 (#235)
#
# Build for the x86 server: docker build --platform linux/amd64 .
FROM python:3.11-slim

# ENV=prod by default, so a container that was not told otherwise runs the
# production checks of #231 and refuses to start without real settings, and
# never logs SQL with its parameters (echo in dev). docker-compose.yml sets
# ENV=dev for the local stack.
ENV ENV=prod \
    UVICORN_TIMEOUT_KEEP_ALIVE=125 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
COPY requirements.txt ./
RUN pip install -r requirements.txt

RUN useradd --create-home --uid 1000 taskflow
COPY alembic.ini ./
COPY migrations ./migrations
COPY app ./app
USER taskflow

EXPOSE 8000

# Liveness only (/health, not /health/ready): a database or worker that is
# down must not take the API out of service. The image has no curl, so the
# standard library makes the request, past any HTTP_PROXY in the environment
# (an empty ProxyHandler); any error or non-2xx exits non-zero.
# Services that run no HTTP server disable this in docker-compose.yml.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
    CMD ["python", "-c", "import urllib.request as u; u.build_opener(u.ProxyHandler({})).open('http://127.0.0.1:8000/health', timeout=3)"]

# Exec form: uvicorn is PID 1 and gets SIGTERM from `docker stop`.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
