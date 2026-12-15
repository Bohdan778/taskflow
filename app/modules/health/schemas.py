from typing import Literal

from pydantic import BaseModel


class Liveness(BaseModel):
    status: Literal["ok"]


Check = Literal["ok", "fail"]


class ReadinessChecks(BaseModel):
    database: Check
    redis: Check
    worker: Check


class Readiness(BaseModel):
    status: Check
    checks: ReadinessChecks
