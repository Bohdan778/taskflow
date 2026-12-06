from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.modules.analytics import service as analytics_service
from app.modules.analytics.schemas import AnalyticsOverview, AnalyticsPeriod, PeriodQuery
from app.modules.users.models import User

router = APIRouter(prefix="/analytics", tags=["analytics"])


@router.get("/overview", response_model=AnalyticsOverview)
async def get_overview(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Current totals; see README, "Analytics", for each figure."""
    return await analytics_service.overview(session, current_user.id)


@router.get("/period", response_model=AnalyticsPeriod)
async def get_period(
    params: Annotated[PeriodQuery, Query()],
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Figures for a week, month or year (the one that contains date, by
    default today) or for start..end, in the user's timezone. Historical
    figures come from the task status history; see README, "Analytics"."""
    return await analytics_service.period_figures(session, current_user.id, params)
