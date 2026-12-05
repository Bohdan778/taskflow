import { useState } from "react"
import { Outlet } from "react-router"

import { AppSidebar } from "@/app/app-sidebar"
import { readSidebarOpen, storeSidebarOpen } from "@/app/sidebar-state"
import { Separator } from "@/components/ui/separator"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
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
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-2 md:px-4">
          <SidebarTrigger />
          <Separator orientation="vertical" className="h-4 md:hidden" />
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
      className="sr-only rounded-md bg-background px-3 py-2 text-sm font-medium shadow-md ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
    >
      Skip to main content
    </a>
  )
}
