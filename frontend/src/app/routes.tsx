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
import { GoogleCalendarCallbackPage } from "@/features/settings/google-calendar-callback-page"
import { SettingsPage } from "@/features/settings/settings-page"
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
                    // /tasks/:taskId opens the task's details over the board
                    // (spec 4.3.2); the panel names the tab after the task.
                    path: "/tasks/:taskId?",
                    element: <TasksPage />,
                    handle: {
                      title: "Tasks",
                      page: "tasks",
                    } satisfies RouteHandle,
                  },
                  {
                    path: "/projects",
                    element: <ProjectsPage />,
                    handle: { title: "Projects" } satisfies RouteHandle,
                  },
                  {
                    // Until the project loads: then its page names the tab after it.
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
                  {
                    // Google sends the browser back here (GOOGLE_REDIRECT_URI).
                    path: "/settings/google-calendar/callback",
                    element: <GoogleCalendarCallbackPage />,
                    handle: { title: "Google Calendar" } satisfies RouteHandle,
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
