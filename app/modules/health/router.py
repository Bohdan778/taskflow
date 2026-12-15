from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.modules.health import service as health_service
from app.modules.health.schemas import Liveness, Readiness, ReadinessChecks

# At the app root, not under /api/v1: probes are not part of the API (#229).
router = APIRouter(tags=["health"])


@router.get("/health", response_model=Liveness)
async def health() -> Liveness:
    """The API process is alive. Checks nothing else, so a database or
    worker outage does not mark it down: for a container health check."""
    return Liveness(status="ok")


@router.get(
    "/health/ready",
    response_model=Readiness,
    responses={503: {"model": Readiness, "description": "A check failed"}},
)
async def ready(session: AsyncSession = Depends(get_session)) -> JSONResponse:
    """Whether the database, Redis and the background worker are usable: 200
    when all are, 503 when any is not, with each check as "ok" or "fail".
    For monitoring, not for a container health check: a worker outage
    should not take the API out of service."""
    results = await health_service.readiness(session)
    body = Readiness(
        status="ok" if all(results.values()) else "fail",
        checks=ReadinessChecks(**{k: "ok" if v else "fail" for k, v in results.items()}),
    )
    return JSONResponse(body.model_dump(), status_code=200 if body.status == "ok" else 503)
