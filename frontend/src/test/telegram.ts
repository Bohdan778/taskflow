/** Telegram's side of a Mini App (#204), for tests. */

/**
 * Makes the page think it is in Telegram's webview. Returns the events the
 * page sends to Telegram, as [type, data], filled as they are sent.
 */
export function addTelegramWebview() {
  const sent: Array<[string, unknown]> = []
  window.TelegramWebviewProxy = {
    postEvent: (type, data) => sent.push([type, JSON.parse(data)]),
  }
  return sent
}

export function removeTelegramWebview() {
  delete window.TelegramWebviewProxy
}

/** initData as Telegram signs it; the server is what checks the hash. */
export function initDataFor(userId = 7) {
  return new URLSearchParams({
    query_id: "AAF",
    user: JSON.stringify({ id: userId, first_name: "Ann + Бо & co" }),
    auth_date: "1766500000",
    hash: "ab12",
  }).toString()
}

/** The fragment Telegram adds to the Mini App's address. */
export function launchHash({
  userId = 7,
  version = "8.0",
  theme,
}: {
  userId?: number
  version?: string
  theme?: Record<string, unknown>
} = {}) {
  const parts = [
    `tgWebAppData=${encodeURIComponent(initDataFor(userId))}`,
    `tgWebAppVersion=${version}`,
    "tgWebAppPlatform=ios",
  ]
  if (theme) {
    parts.push(
      `tgWebAppThemeParams=${encodeURIComponent(JSON.stringify(theme))}`
    )
  }
  return `#${parts.join("&")}`
}
