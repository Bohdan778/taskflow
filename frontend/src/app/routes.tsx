import type { ComponentType } from "react"
import { Outlet, type RouteObject } from "react-router"

import { DocumentTitle, type RouteHandle } from "@/app/document-title"
import { ProtectedLayout } from "@/app/protected-layout"
import { NotFoundPage } from "@/components/not-found-page"
import { RouteErrorPage } from "@/components/route-error-page"
import { LoadingState } from "@/components/states"
import { GuestOnly } from "@/features/auth/guest-only"
import { ForgotPasswordPage } from "@/features/auth/forgot-password-page"
import { GoogleSignInCallbackPage } from "@/features/auth/google-sign-in-callback-page"
import { LoginPage } from "@/features/auth/login-page"
import { RegisterPage } from "@/features/auth/register-page"
import { RequireAuth } from "@/features/auth/require-auth"
import { ResetPasswordPage } from "@/features/auth/reset-password-page"
import { VerifyEmailPage } from "@/features/auth/verify-email-page"

/**
 * Each page after login is a chunk of its own (#148), loaded the first time
 * its route matches, so a heavy library such as Recharts on /analytics no
 * longer comes with every page. A route takes its page as
 * `lazy: page(pages.x)`. The pages before login stay in the main chunk: they
 * are small, and the first screen of a logged-out visitor shows at once.
 */
const pages = {
  dashboard: () =>
    import("@/features/dashboard/dashboard-page").then((m) => m.DashboardPage),
  tasks: () => import("@/features/tasks/tasks-page").then((m) => m.TasksPage),
  projects: () =>
    import("@/features/projects/projects-page").then((m) => m.ProjectsPage),
  projectDetails: () =>
    import("@/features/projects/project-details-page").then(
      (m) => m.ProjectDetailsPage
    ),
  canvas: () =>
    import("@/features/canvas/canvases-page").then((m) => m.CanvasesPage),
  canvasEditor: () =>
    import("@/features/canvas/canvas-editor-page").then(
      (m) => m.CanvasEditorPage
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

/**
 * Frontend routes from spec 8.2. /login, /register and /forgot-password are
 * for logged-out users, the pages that emails link to for anyone; every
 * other screen needs a login and shows inside the app layout.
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
          {
            path: "/forgot-password",
            element: <ForgotPasswordPage />,
            handle: { title: "Forgot password" } satisfies RouteHandle,
          },
        ],
      },
      // The links of emails (#208): they work logged in or not, in any
      // browser, so neither GuestOnly nor RequireAuth wraps them.
      {
        path: "/verify-email",
        element: <VerifyEmailPage />,
        handle: { title: "Confirm email" } satisfies RouteHandle,
      },
      {
        path: "/reset-password",
        element: <ResetPasswordPage />,
        handle: { title: "Set a new password" } satisfies RouteHandle,
      },
      // Where Google returns after a sign-in (#209): from the login page
      // logged out, from Settings logged in, so neither wrapper.
      {
        path: "/login/google/callback",
        element: <GoogleSignInCallbackPage />,
        handle: { title: "Sign in with Google" } satisfies RouteHandle,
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
                // The first load of a page shows inside the layout.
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
                    // The list of canvases (#216).
                    path: "/canvas",
                    lazy: page(pages.canvas),
                    handle: { title: "Canvas" } satisfies RouteHandle,
                  },
                  {
                    // The editor (#217); the page names the tab after the
                    // canvas. tasks/:taskId opens a task's details over it:
                    // a child without an element, so the editor stays
                    // mounted (its view, selection and unsaved changes) and
                    // reads :taskId itself.
                    path: "/canvas/:canvasId",
                    lazy: page(pages.canvasEditor),
                    handle: {
                      title: "Canvas",
                      page: "canvas-editor",
                    } satisfies RouteHandle,
                    children: [
                      {
                        path: "tasks/:taskId",
                        handle: {
                          title: "Canvas",
                          page: "canvas-editor",
                        } satisfies RouteHandle,
                      },
                    ],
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
