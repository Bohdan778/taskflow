import type { RouteObject } from "react-router"

import { ProtectedLayout } from "@/app/protected-layout"
import { NotFoundPage } from "@/components/not-found-page"
import { RouteErrorPage } from "@/components/route-error-page"
import { AssistantPage } from "@/features/ai-assistant/assistant-page"
import { AnalyticsPage } from "@/features/analytics/analytics-page"
import { GuestOnly } from "@/features/auth/guest-only"
import { LoginPage } from "@/features/auth/login-page"
import { RegisterPage } from "@/features/auth/register-page"
import { RequireAuth } from "@/features/auth/require-auth"
import { CalendarPage } from "@/features/calendar/calendar-page"
import { DashboardPage } from "@/features/dashboard/dashboard-page"
import { HabitsPage } from "@/features/habits/habits-page"
import { ProjectDetailsPage } from "@/features/projects/project-details-page"
import { ProjectsPage } from "@/features/projects/projects-page"
import { SettingsPage } from "@/features/settings/settings-page"
import { TaskDetailsPage } from "@/features/tasks/task-details-page"
import { TasksPage } from "@/features/tasks/tasks-page"

/**
 * Frontend routes from spec 8.2. /login and /register are for logged-out
 * users; every other screen needs a login and shows inside the app layout.
 * The pathless root route catches errors thrown outside that layout.
 */
export const routes: RouteObject[] = [
  {
    errorElement: <RouteErrorPage />,
    children: [
      {
        element: <GuestOnly />,
        children: [
          { path: "/login", element: <LoginPage /> },
          { path: "/register", element: <RegisterPage /> },
        ],
      },
      {
        element: <RequireAuth />,
        children: [
          {
            element: <ProtectedLayout />,
            children: [
              {
                // A page that throws shows the error inside the layout, so
                // the navigation stays there as the way out.
                errorElement: <RouteErrorPage />,
                children: [
                  { path: "/", element: <DashboardPage /> },
                  { path: "/tasks", element: <TasksPage /> },
                  { path: "/tasks/:taskId", element: <TaskDetailsPage /> },
                  { path: "/projects", element: <ProjectsPage /> },
                  {
                    path: "/projects/:projectId",
                    element: <ProjectDetailsPage />,
                  },
                  { path: "/calendar", element: <CalendarPage /> },
                  { path: "/habits", element: <HabitsPage /> },
                  { path: "/analytics", element: <AnalyticsPage /> },
                  { path: "/assistant", element: <AssistantPage /> },
                  { path: "/settings", element: <SettingsPage /> },
                ],
              },
            ],
          },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]
