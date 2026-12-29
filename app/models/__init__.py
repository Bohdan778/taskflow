"""Every SQLAlchemy model, imported in one place so that Base.metadata (and
with it Alembic) sees all tables. Models of modules already moved to
app/modules/<name>/models.py are imported from there."""

from app.modules.ai.models import AIProviderConfig, AIUsage
from app.modules.auth.models import RevokedToken
from app.modules.canvases.models import Canvas, CanvasConnector, CanvasItem, CanvasItemKind
from app.modules.google_login.models import GoogleLogin
from app.modules.habits.models import Habit, HabitLog
from app.modules.integrations.models import CalendarSyncJob, Integration, IntegrationStatus
from app.modules.mail.models import EmailToken, EmailTokenPurpose
from app.modules.mfa.models import BackupCode, TwoFactor, TwoFactorLogin
from app.modules.notifications.models import Notification, NotificationStatus
from app.modules.passkeys.models import Passkey, PasskeyCeremony, PasskeyUser
from app.modules.projects.models import Project, ProjectStatus
from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks.models import Task, TaskAttachment, TaskStatus, TaskStatusHistory
from app.modules.telegram.models import TelegramAccount, TelegramLinkToken
from app.modules.users.models import DEFAULT_TIMEZONE, User, UserSettings

__all__ = [
    "AIProviderConfig",
    "AIUsage",
    "BackupCode",
    "Canvas",
    "CanvasConnector",
    "CanvasItem",
    "CanvasItemKind",
    "CalendarSyncJob",
    "DEFAULT_TIMEZONE",
    "EmailToken",
    "EmailTokenPurpose",
    "GoogleLogin",
    "Habit",
    "HabitLog",
    "Integration",
    "IntegrationStatus",
    "Notification",
    "NotificationStatus",
    "Passkey",
    "PasskeyCeremony",
    "PasskeyUser",
    "Project",
    "ProjectStatus",
    "RevokedToken",
    "ScheduleEvent",
    "Task",
    "TaskAttachment",
    "TaskStatus",
    "TaskStatusHistory",
    "TelegramAccount",
    "TelegramLinkToken",
    "TwoFactor",
    "TwoFactorLogin",
    "User",
    "UserSettings",
]
