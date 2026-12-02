from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import settings
from app.routers import auth, habits, schedule, stats, tasks

app = FastAPI(title="TaskFlow")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(habits.router)
app.include_router(tasks.router)
app.include_router(schedule.router)
app.include_router(stats.router)


@app.get("/")
async def root():
    return {"message": "TaskFlow is alive"}
