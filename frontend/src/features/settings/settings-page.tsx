import { RemindersCard } from "@/features/settings/reminders-card"
import { TelegramCard } from "@/features/settings/telegram-card"
import { TimezoneCard } from "@/features/settings/timezone-card"

/**
 * Settings: the time zone (#183), the Telegram link (#30) and the reminders
 * it brings (#169); profile and AI come later.
 */
export function SettingsPage() {
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <TimezoneCard />
      <TelegramCard />
      <RemindersCard />
    </main>
  )
}
