import { TelegramCard } from "@/features/settings/telegram-card"
import { TimezoneCard } from "@/features/settings/timezone-card"

/**
 * Settings: the time zone (#183) and the Telegram link (#30); profile, AI
 * and notifications come later.
 */
export function SettingsPage() {
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <TimezoneCard />
      <TelegramCard />
    </main>
  )
}
