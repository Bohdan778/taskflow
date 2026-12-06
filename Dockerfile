# Backend image. For now it runs the worker and the migrations in
# docker-compose.yml (#29); the API container and production builds come
# with #40.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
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
