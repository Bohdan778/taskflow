import { Outlet, type RouteObject } from "react-router"

import { DocumentTitle, type RouteHandle } from "@/app/document-title"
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
 * The pathless root route names the browser tab after the page (each route's
 * handle.title) and catches errors thrown outside that layout.
 */
export const routes: RouteObject[] = [
  {
    element: (
      <>
        <DocumentTitle />
        <Outlet />
      </>
    ),
    errorElement: (
      <>
        <DocumentTitle title="Something went wrong" />
        <RouteErrorPage />
      </>
    ),
    children: [
      {
        element: <GuestOnly />,
        children: [
          {
            path: "/login",
            element: <LoginPage />,
            handle: { title: "Login" } satisfies RouteHandle,
          },
          {
            path: "/register",
            element: <RegisterPage />,
            handle: { title: "Register" } satisfies RouteHandle,
          },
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
                  {
                    path: "/",
                    element: <DashboardPage />,
                    handle: { title: "Dashboard" } satisfies RouteHandle,
                  },
                  {
                    path: "/tasks",
                    element: <TasksPage />,
                    handle: { title: "Tasks" } satisfies RouteHandle,
                  },
                  {
                    // The task's own name comes with the task details (#18).
                    path: "/tasks/:taskId",
                    element: <TaskDetailsPage />,
                    handle: { title: "Task details" } satisfies RouteHandle,
                  },
                  {
                    path: "/projects",
                    element: <ProjectsPage />,
                    handle: { title: "Projects" } satisfies RouteHandle,
                  },
                  {
                    // The project's own name comes with the project page (#19).
                    path: "/projects/:projectId",
                    element: <ProjectDetailsPage />,
                    handle: { title: "Project details" } satisfies RouteHandle,
                  },
                  {
                    path: "/calendar",
                    element: <CalendarPage />,
                    handle: { title: "Calendar" } satisfies RouteHandle,
                  },
                  {
                    path: "/habits",
                    element: <HabitsPage />,
                    handle: { title: "Habits" } satisfies RouteHandle,
                  },
                  {
                    path: "/analytics",
                    element: <AnalyticsPage />,
                    handle: { title: "Analytics" } satisfies RouteHandle,
                  },
                  {
                    path: "/assistant",
                    element: <AssistantPage />,
                    handle: { title: "AI Assistant" } satisfies RouteHandle,
                  },
                  {
                    path: "/settings",
                    element: <SettingsPage />,
                    handle: { title: "Settings" } satisfies RouteHandle,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        path: "*",
        element: <NotFoundPage />,
        handle: { title: "Page not found" } satisfies RouteHandle,
      },
    ],
  },
]
