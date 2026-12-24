import { AiKeysCard } from "@/features/settings/ai-keys-card"
import { GoogleCalendarCard } from "@/features/settings/google-calendar-card"
import { RemindersCard } from "@/features/settings/reminders-card"
import { SecurityCard } from "@/features/settings/security-card"
import { SignInMethodsCard } from "@/features/settings/sign-in-methods-card"
import { TelegramCard } from "@/features/settings/telegram-card"
import { TimezoneCard } from "@/features/settings/timezone-card"
import { TwoFactorCard } from "@/features/settings/two-factor-card"
import { WorkingHoursCard } from "@/features/settings/working-hours-card"

/**
 * Settings: the time zone (#183), the Telegram link (#30), the working
 * hours (#367) and the reminders that follow them (#169), the Google
 * account (#38), the AI assistant's keys (#33), the ways to sign in (#209),
 * and the password and sessions (#237); profile comes later.
 */
export function SettingsPage() {
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <TimezoneCard />
      <TelegramCard />
      <WorkingHoursCard />
      <RemindersCard />
      <GoogleCalendarCard />
      <AiKeysCard />
      <SignInMethodsCard />
      <SecurityCard />
      <TwoFactorCard />
    </main>
  )
}
