from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.modules.users import service as user_service
from app.modules.users.models import User
from app.modules.users.schemas import UserRead, UserSettingsRead, UserSettingsUpdate

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserRead)
async def read_me(current_user: User = Depends(get_current_user)):
    return current_user


@router.get("/me/settings", response_model=UserSettingsRead)
async def read_my_settings(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    settings = await user_service.get_settings(session, current_user.id)
    await session.commit()  # get_settings may have created the row
    await session.refresh(settings)
    return settings


@router.patch("/me/settings", response_model=UserSettingsRead)
async def update_my_settings(
    data: UserSettingsUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Change only the fields sent. timezone must be an IANA name (case
    matters), such as Europe/Kyiv; new users start with UTC. Working hours
    are local times in that timezone (default 09:00-18:00) and the working
    day must end after it starts; work_days are ISO weekdays (default 1-5)."""
    try:
        settings = await user_service.update_settings(
            session, current_user.id, data.model_dump(exclude_unset=True)
        )
    except user_service.InvalidWorkHours as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    await session.commit()
    await session.refresh(settings)
    return settings
