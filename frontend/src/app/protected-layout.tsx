import { useEffect, useState } from "react"
import { Outlet, useLocation } from "react-router"

import { AppSidebar } from "@/app/app-sidebar"
import { readSidebarOpen, storeSidebarOpen } from "@/app/sidebar-state"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"

/**
 * The frame of every logged-in page: navigation for the sections of spec 8.2
 * and a topbar. Pages render their own <main> inside #main-content.
 */
export function ProtectedLayout() {
  const [open, setOpen] = useState(readSidebarOpen)

  return (
    <SidebarProvider
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        storeSidebarOpen(next)
      }}
    >
      <SkipLink />
      <CloseNavigationOnNavigate />
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-2 md:px-4">
          {/* 44 px on phones: a comfortable touch target. */}
          <SidebarTrigger className="max-md:size-11" />
          <span className="font-semibold tracking-tight md:hidden">
            TaskFlow
          </span>
        </header>
        <div
          id="main-content"
          tabIndex={-1}
          className="flex flex-1 flex-col outline-none"
        >
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

/**
 * On a phone the navigation sheet covers the page, so every navigation closes
 * it: a link in the sheet, the TaskFlow link, the browser's Back button. The
 * location key changes even when a link leads to the page already open.
 */
function CloseNavigationOnNavigate() {
  const { key } = useLocation()
  const { setOpenMobile } = useSidebar()
  useEffect(() => {
    setOpenMobile(false)
  }, [key, setOpenMobile])
  return null
}

/**
 * The first stop for keyboard users: past the navigation to the page.
 * It moves focus itself instead of following #main-content, so the URL and
 * the router's location stay as they were.
 */
function SkipLink() {
  return (
    <a
      href="#main-content"
      onClick={(event) => {
        event.preventDefault()
        document.getElementById("main-content")?.focus()
      }}
      className="sr-only rounded-md bg-background text-sm font-medium shadow-md ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2"
    >
      Skip to main content
    </a>
  )
}
