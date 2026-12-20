import {
  BotIcon,
  CalendarDaysIcon,
  ChartColumnIcon,
  FolderKanbanIcon,
  LayoutDashboardIcon,
  ListTodoIcon,
  RepeatIcon,
  SettingsIcon,
  ShapesIcon,
  type LucideIcon,
} from "lucide-react"

export type NavItem = { to: string; label: string; icon: LucideIcon }

/**
 * The app's sections, named and ordered as in spec 8.2, with Canvas after
 * Projects (docs/canvas/spec.md 5.1).
 */
export const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboardIcon },
  { to: "/tasks", label: "Tasks", icon: ListTodoIcon },
  { to: "/projects", label: "Projects", icon: FolderKanbanIcon },
  { to: "/canvas", label: "Canvas", icon: ShapesIcon },
  { to: "/calendar", label: "Calendar", icon: CalendarDaysIcon },
  { to: "/habits", label: "Habits", icon: RepeatIcon },
  { to: "/analytics", label: "Analytics", icon: ChartColumnIcon },
  { to: "/assistant", label: "AI Assistant", icon: BotIcon },
]

/** Last in spec 8.2; shown apart from the rest, at the bottom. */
export const SETTINGS_ITEM: NavItem = {
  to: "/settings",
  label: "Settings",
  icon: SettingsIcon,
}

/**
 * Whether a section is the one the user is in: its own page or one inside it
 * (/tasks/42 is in Tasks). The dashboard at / matches only itself, since no
 * path starts with "//".
 */
export function isNavItemActive(to: string, pathname: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`)
}
