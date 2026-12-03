from fastapi import APIRouter, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import settings
from app.core.errors import register_exception_handlers
from app.routers import auth, habits, projects, schedule, stats, tasks, users

app = FastAPI(title="TaskFlow", version="1.0.0")
register_exception_handlers(app)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Total-Count"],  # list pagination total, read by the frontend
)

api_v1 = APIRouter(prefix="/api/v1")
for _router in (
    auth.router,
    users.router,
    habits.router,
    tasks.router,
    projects.router,
    schedule.router,
    stats.router,
):
    api_v1.include_router(_router)
app.include_router(api_v1)


@app.get("/")
async def root():
    return {"message": "TaskFlow is alive"}
