import { existsSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

import { expect } from "@playwright/test"

import { api } from "./helpers.ts"

/**
 * The folder scripts/mail_sink.py writes every email to (#208), in CI. Unset
 * (a local run without it): the server sends no emails, and the scenarios
 * that need one are skipped.
 */
export const MAIL_DIR = process.env.E2E_MAIL_DIR

export type Mail = { file: string; to: string; subject: string; text: string }

function readMails(): Mail[] {
  if (!MAIL_DIR || !existsSync(MAIL_DIR)) return []
  return readdirSync(MAIL_DIR)
    .filter((name) => name.endsWith(".eml"))
    .sort()
    .map((file) => {
      const raw = readFileSync(resolve(MAIL_DIR, file), "utf8")
      const [head = "", ...rest] = raw.split(/\r?\n\r?\n/)
      const header = (name: string) =>
        head.match(new RegExp(`^${name}: (.*)$`, "im"))?.[1]?.trim() ?? ""
      // Plain text, maybe quoted-printable: soft line breaks and =XX.
      let text = rest.join("\n\n")
      if (/quoted-printable/i.test(header("Content-Transfer-Encoding"))) {
        text = text
          .replace(/=\r?\n/g, "")
          .replace(/=([0-9A-F]{2})/g, (_, hex: string) =>
            String.fromCharCode(parseInt(hex, 16))
          )
      }
      return { file, to: header("To"), subject: header("Subject"), text }
    })
}

/** The files there now: waitForMail then looks only at newer ones. */
export function mailsSoFar(): Set<string> {
  return new Set(readMails().map((mail) => mail.file))
}

/**
 * The first email to `to` with this subject that was not among `seen`. The
 * worker sends within its dispatch interval (15 s), so this waits up to a
 * minute.
 */
export async function waitForMail(
  to: string,
  subject: string,
  seen: Set<string> = new Set()
): Promise<Mail> {
  let found: Mail | undefined
  await expect
    .poll(
      () => {
        found = readMails().find(
          (mail) =>
            !seen.has(mail.file) && mail.to === to && mail.subject === subject
        )
        return found !== undefined
      },
      { timeout: 60_000, intervals: [500, 1000, 2000] }
    )
    .toBe(true)
  return found!
}

/** The link of an email and the token after its "#token=". */
export function linkIn(mail: Mail): { url: string; token: string } {
  const match = mail.text.match(/(\S+#token=([A-Za-z0-9_-]+))/)
  if (!match) throw new Error(`no link in ${mail.file}`)
  return { url: match[1]!, token: match[2]! }
}

/**
 * Confirms a new user's address through the API with the link of the
 * confirmation email, when emails are on: scenarios that are not about it
 * then see no banner asking for it.
 */
export async function confirmEmail(email: string) {
  if (!MAIL_DIR) return
  const mail = await waitForMail(email, "Confirm your email for TaskFlow")
  await api("/auth/verify-email", { body: { token: linkIn(mail).token } })
}
