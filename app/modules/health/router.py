from fastapi import APIRouter

from app.modules.health.schemas import Liveness

# At the app root, not under /api/v1: probes are not part of the API (#229).
router = APIRouter(tags=["health"])


@router.get("/health", response_model=Liveness)
async def health() -> Liveness:
    """The API process is alive. Checks nothing else, so a database or
    worker outage does not mark it down: for a container health check."""
    return Liveness(status="ok")
