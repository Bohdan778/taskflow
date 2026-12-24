import { tokenStore } from "@/lib/auth/token-store"

/*
 * The site inside Telegram, as a Mini App (#204).
 *
 * Telegram opens the site in its webview and passes the launch in the URL
 * fragment. This module reads it and talks to the webview itself, without
 * Telegram's own telegram-web-app.js: that script would need telegram.org in
 * the Content-Security-Policy and could read the access token. The protocol
 * here is the one that script speaks.
 *
 * The Mini App in web.telegram.org runs in a frame, which the site forbids
 * (frame-ancestors in caddy/Caddyfile), so there is no code for it.
 */

/** Telegram's colours by name (bg_color and so on), each as #rrggbb. */
export type ThemeParams = Record<string, string>

export type MiniApp = {
  /** Signed by Telegram: the server signs the user in with it. */
  initData: string
  /** The Telegram user, as initData says; nothing has checked it here. */
  userId: number
  version: string
}

type Launch = { initData: string; version: string; theme: ThemeParams }

type ReceiveEvent = (type: string, data: unknown) => void

declare global {
  interface Window {
    TelegramWebviewProxy?: { postEvent(type: string, data: string): void }
    Telegram?: { WebView?: { receiveEvent: ReceiveEvent } }
    TelegramGameProxy?: { receiveEvent: ReceiveEvent }
    TelegramGameProxy_receiveEvent?: ReceiveEvent
  }
}

/** Read by public/theme-init.js too: keep the name and the shape in sync. */
const LAUNCH_KEY = "taskflow.telegramLaunch"
const USER_KEY = "taskflow.telegramUser"

let miniApp: MiniApp | null = null
let theme: ThemeParams | null = null
const themeListeners = new Set<() => void>()

// Reaching for the storage itself throws when the browser blocks it.
function readItem(storage: "localStorage" | "sessionStorage", key: string) {
  try {
    return window[storage].getItem(key)
  } catch {
    return null
  }
}

function saveItem(
  storage: "localStorage" | "sessionStorage",
  key: string,
  value: string
) {
  try {
    window[storage].setItem(key, value)
  } catch {
    // Blocked or full: a reload starts from Telegram's fragment again.
  }
}

function parseJson(text: string | null): unknown {
  try {
    return text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** Only #rrggbb values: they go into the page's styles. */
function parseTheme(value: unknown): ThemeParams {
  if (!isObject(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, color]) =>
      typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
        ? [[name, color.toLowerCase()]]
        : []
    )
  )
}

function userIdFrom(initData: string): number | null {
  const user = parseJson(new URLSearchParams(initData).get("user"))
  return isObject(user) && Number.isSafeInteger(user.id)
    ? (user.id as number)
    : null
}

/** The external bridge of older clients; `external` itself is in browsers. */
function externalNotify(): ((event: string) => void) | null {
  const external = window.external as { notify?: unknown } | undefined
  if (typeof external?.notify !== "function") return null
  return (event) => (external as { notify(event: string): void }).notify(event)
}

function inTelegram() {
  return window.TelegramWebviewProxy !== undefined || externalNotify() !== null
}

function postEvent(type: string, data: unknown = "") {
  if (window.TelegramWebviewProxy) {
    window.TelegramWebviewProxy.postEvent(type, JSON.stringify(data))
    return
  }
  externalNotify()?.(JSON.stringify({ eventType: type, eventData: data }))
}

/**
 * Takes Telegram's parameters out of the address, so that the sign-in data
 * is not in it, and returns them; null when there are none. Telegram adds
 * them to a fragment the address already had with "&" or "?".
 */
function takeLaunchParams(): URLSearchParams | null {
  const { hash, pathname, search } = window.location
  const ours = new URLSearchParams()
  let rest = ""
  for (const [, separator, part] of hash
    .slice(1)
    .matchAll(/(^|[&?])([^&?]*)/g)) {
    if (part.startsWith("tgWebApp")) {
      new URLSearchParams(part).forEach((value, name) => ours.set(name, value))
    } else {
      rest += rest ? separator + part : part
    }
  }
  if (ours.size === 0) return null
  window.history.replaceState(
    window.history.state,
    "",
    pathname + search + (rest && `#${rest}`)
  )
  return ours
}

function launchFrom(params: URLSearchParams): Launch {
  return {
    initData: params.get("tgWebAppData") ?? "",
    version: params.get("tgWebAppVersion") ?? "",
    theme: parseTheme(parseJson(params.get("tgWebAppThemeParams"))),
  }
}

function savedLaunch(): Launch | null {
  const saved = parseJson(readItem("sessionStorage", LAUNCH_KEY))
  if (!isObject(saved) || typeof saved.initData !== "string") return null
  return {
    initData: saved.initData,
    version: typeof saved.version === "string" ? saved.version : "",
    theme: parseTheme(saved.theme),
  }
}

function saveLaunch(launch: Launch) {
  saveItem("sessionStorage", LAUNCH_KEY, JSON.stringify(launch))
}

function versionAtLeast(version: string, major: number, minor: number) {
  const [ours = 0, oursMinor = 0] = version.split(".").map(Number)
  return ours > major || (ours === major && oursMinor >= minor)
}

const receiveEvent: ReceiveEvent = (type, data) => {
  if (type !== "theme_changed" || miniApp === null) return
  if (!isObject(data) || !isObject(data.theme_params)) return
  theme = parseTheme(data.theme_params)
  const { initData, version } = miniApp
  saveLaunch({ initData, version, theme })
  themeListeners.forEach((listener) => listener())
}

/**
 * Reads Telegram's launch, once, before the app loads and its router reads
 * the address. Outside Telegram's webview the data counts for nothing:
 * otherwise a link with a stranger's own data would log a visitor of the
 * ordinary site into the stranger's account.
 */
export function startMiniApp() {
  const params = takeLaunchParams()
  if (!inTelegram()) return
  const launch = params ? launchFrom(params) : savedLaunch()
  const userId = launch && userIdFrom(launch.initData)
  if (launch === null || userId === null) return

  miniApp = { initData: launch.initData, userId, version: launch.version }
  theme = launch.theme
  saveLaunch(launch)

  // Telegram accounts on one phone can share the storage, so a saved session
  // is this user's only if this Telegram account started it.
  if (readItem("localStorage", USER_KEY) !== String(userId)) {
    tokenStore.forget()
  }

  // Each Telegram client calls the one it knows.
  window.Telegram = { ...window.Telegram, WebView: { receiveEvent } }
  window.TelegramGameProxy = { receiveEvent }
  window.TelegramGameProxy_receiveEvent = receiveEvent

  postEvent("web_app_ready")
  postEvent("web_app_expand")
  if (versionAtLeast(launch.version, 7, 7)) {
    // Dragging a task down must not close the app.
    postEvent("web_app_setup_swipe_behavior", { allow_vertical_swipe: false })
  }
}

/** The launch, or null when the site is not open as a Mini App. */
export function getMiniApp(): MiniApp | null {
  return miniApp
}

/** The session that starts now is this Telegram account's: see startMiniApp. */
export function rememberMiniAppUser() {
  if (miniApp) saveItem("localStorage", USER_KEY, String(miniApp.userId))
}

export function openInBrowser(url: string) {
  postEvent("web_app_open_link", { url })
}

/** Telegram's theme, which changes while the app is open; null outside it. */
export const telegramTheme = {
  subscribe(listener: () => void) {
    themeListeners.add(listener)
    return () => {
      themeListeners.delete(listener)
    }
  },
  /** The same object until the theme changes, for useSyncExternalStore. */
  get: () => theme,
}

export function resetMiniAppForTests() {
  miniApp = null
  theme = null
  themeListeners.clear()
  delete window.Telegram
  delete window.TelegramGameProxy
  delete window.TelegramGameProxy_receiveEvent
}
