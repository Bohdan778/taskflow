from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.modules.dashboard import service as dashboard_service
from app.modules.dashboard.schemas import Dashboard
from app.modules.users.models import User

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


@router.get("", response_model=Dashboard)
async def get_dashboard(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """The start page for the user's today, in the timezone from their
    settings: tasks due today and overdue, the next days' deadlines and
    events, today's events, a board preview and the day's progress. See
    README, "Dashboard"."""
    return await dashboard_service.get_dashboard(session, current_user.id)
