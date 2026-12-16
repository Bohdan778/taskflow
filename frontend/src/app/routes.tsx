import type { ComponentType } from "react"
import { Outlet, type RouteObject } from "react-router"

import { DocumentTitle, type RouteHandle } from "@/app/document-title"
import { ProtectedLayout } from "@/app/protected-layout"
import { NotFoundPage } from "@/components/not-found-page"
import { RouteErrorPage } from "@/components/route-error-page"
import { LoadingState } from "@/components/states"
import { GuestOnly } from "@/features/auth/guest-only"
import { RequireAuth } from "@/features/auth/require-auth"

/**
 * Each page is a chunk of its own (#148), loaded the first time its route
 * matches, so a heavy library such as Recharts on /analytics no longer comes
 * with every page. A route takes its page as `lazy: page(pages.x)`.
 */
const pages = {
  login: () => import("@/features/auth/login-page").then((m) => m.LoginPage),
  register: () =>
    import("@/features/auth/register-page").then((m) => m.RegisterPage),
  dashboard: () =>
    import("@/features/dashboard/dashboard-page").then((m) => m.DashboardPage),
  tasks: () => import("@/features/tasks/tasks-page").then((m) => m.TasksPage),
  projects: () =>
    import("@/features/projects/projects-page").then((m) => m.ProjectsPage),
  projectDetails: () =>
    import("@/features/projects/project-details-page").then(
      (m) => m.ProjectDetailsPage
    ),
  calendar: () =>
    import("@/features/calendar/calendar-page").then((m) => m.CalendarPage),
  habits: () =>
    import("@/features/habits/habits-page").then((m) => m.HabitsPage),
  analytics: () =>
    import("@/features/analytics/analytics-page").then((m) => m.AnalyticsPage),
  assistant: () =>
    import("@/features/ai-assistant/assistant-page").then(
      (m) => m.AssistantPage
    ),
  settings: () =>
    import("@/features/settings/settings-page").then((m) => m.SettingsPage),
  googleCalendarCallback: () =>
    import("@/features/settings/google-calendar-callback-page").then(
      (m) => m.GoogleCalendarCallbackPage
    ),
} satisfies Record<string, () => Promise<ComponentType>>

/**
 * A route's `lazy` for a page. It must be the function form: react-router
 * clears the object form (`lazy: { Component }`) in the route definition
 * itself once loaded, so every later router built from `routes`, such as
 * each renderApp in tests, would get a blank page.
 */
function page(load: () => Promise<ComponentType>) {
  return async () => ({ Component: await load() })
}

/**
 * Loads every page chunk. Tests call it before they render (see
 * src/test/render-app.tsx): a page then loads from the module cache, and a
 * findBy* limit no longer has to cover the import (#145, #148).
 */
export function preloadPages() {
  return Promise.all(Object.values(pages).map((load) => load()))
}

/**
 * Shown on the first load, until the page's chunk arrives. Later navigation
 * keeps the old page on screen until the new one is ready.
 */
function PageLoading() {
  return <LoadingState label="Loading page…" />
}

/** The same before the layout (/login, /register): centred on the screen. */
function ScreenLoading() {
  return <LoadingState label="Loading page…" className="min-h-svh" />
}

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
    HydrateFallback: ScreenLoading,
    children: [
      {
        element: <GuestOnly />,
        children: [
          {
            path: "/login",
            lazy: page(pages.login),
            handle: { title: "Login" } satisfies RouteHandle,
          },
          {
            path: "/register",
            lazy: page(pages.register),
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
                // The first load of a page shows inside the layout too.
                HydrateFallback: PageLoading,
                children: [
                  {
                    path: "/",
                    lazy: page(pages.dashboard),
                    handle: { title: "Dashboard" } satisfies RouteHandle,
                  },
                  {
                    // /tasks/:taskId opens the task's details over the board
                    // (spec 4.3.2); the panel names the tab after the task.
                    path: "/tasks/:taskId?",
                    lazy: page(pages.tasks),
                    handle: {
                      title: "Tasks",
                      page: "tasks",
                    } satisfies RouteHandle,
                  },
                  {
                    path: "/projects",
                    lazy: page(pages.projects),
                    handle: { title: "Projects" } satisfies RouteHandle,
                  },
                  {
                    // Until the project loads: then its page names the tab after it.
                    path: "/projects/:projectId",
                    lazy: page(pages.projectDetails),
                    handle: { title: "Project details" } satisfies RouteHandle,
                  },
                  {
                    path: "/calendar",
                    lazy: page(pages.calendar),
                    handle: { title: "Calendar" } satisfies RouteHandle,
                  },
                  {
                    path: "/habits",
                    lazy: page(pages.habits),
                    handle: { title: "Habits" } satisfies RouteHandle,
                  },
                  {
                    path: "/analytics",
                    lazy: page(pages.analytics),
                    handle: { title: "Analytics" } satisfies RouteHandle,
                  },
                  {
                    path: "/assistant",
                    lazy: page(pages.assistant),
                    handle: { title: "AI Assistant" } satisfies RouteHandle,
                  },
                  {
                    path: "/settings",
                    lazy: page(pages.settings),
                    handle: { title: "Settings" } satisfies RouteHandle,
                  },
                  {
                    // Google sends the browser back here (GOOGLE_REDIRECT_URI).
                    path: "/settings/google-calendar/callback",
                    lazy: page(pages.googleCalendarCallback),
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
