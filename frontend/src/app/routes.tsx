import type { RouteObject } from "react-router"

import { NotFoundPage } from "@/components/not-found-page"
import { RouteErrorPage } from "@/components/route-error-page"
import { AssistantPage } from "@/features/ai-assistant/assistant-page"
import { AnalyticsPage } from "@/features/analytics/analytics-page"
import { LoginPage } from "@/features/auth/login-page"
import { RegisterPage } from "@/features/auth/register-page"
import { CalendarPage } from "@/features/calendar/calendar-page"
import { DashboardPage } from "@/features/dashboard/dashboard-page"
import { HabitsPage } from "@/features/habits/habits-page"
import { ProjectDetailsPage } from "@/features/projects/project-details-page"
import { ProjectsPage } from "@/features/projects/projects-page"
import { SettingsPage } from "@/features/settings/settings-page"
import { TaskDetailsPage } from "@/features/tasks/task-details-page"
import { TasksPage } from "@/features/tasks/tasks-page"

/**
 * Frontend routes from spec 8.2. Auth guard and app layout come in #15/#16.
 * The pathless root route catches errors thrown by any page.
 */
export const routes: RouteObject[] = [
  {
    errorElement: <RouteErrorPage />,
    children: [
      { path: "/login", element: <LoginPage /> },
      { path: "/register", element: <RegisterPage /> },
      { path: "/", element: <DashboardPage /> },
      { path: "/tasks", element: <TasksPage /> },
      { path: "/tasks/:taskId", element: <TaskDetailsPage /> },
      { path: "/projects", element: <ProjectsPage /> },
      { path: "/projects/:projectId", element: <ProjectDetailsPage /> },
      { path: "/calendar", element: <CalendarPage /> },
      { path: "/habits", element: <HabitsPage /> },
      { path: "/analytics", element: <AnalyticsPage /> },
      { path: "/assistant", element: <AssistantPage /> },
      { path: "/settings", element: <SettingsPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]
