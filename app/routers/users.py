from fastapi import APIRouter, Depends

from app.models import User
from app.schemas.user import UserRead
from app.security import get_current_user

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserRead)
async def read_me(current_user: User = Depends(get_current_user)):
    return current_user
