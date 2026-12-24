import { afterEach, describe, expect, it, vi } from "vitest"

import { tokenStore } from "@/lib/auth/token-store"
import {
  getMiniApp,
  openInBrowser,
  resetMiniAppForTests,
  startMiniApp,
  telegramTheme,
} from "@/lib/telegram/mini-app"
import {
  addTelegramWebview,
  initDataFor,
  launchHash,
  removeTelegramWebview,
} from "@/test/telegram"

const DARK = { bg_color: "#17212B", text_color: "#f5f5f5" }

function open(path: string) {
  window.history.replaceState({ key: "kept" }, "", path)
  startMiniApp()
}

function address() {
  const { pathname, search, hash } = window.location
  return pathname + search + hash
}

afterEach(() => {
  vi.restoreAllMocks()
  resetMiniAppForTests()
  removeTelegramWebview()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/")
})

describe("the launch", () => {
  it("reads the launch and cleans the address", () => {
    addTelegramWebview()

    open(`/tasks?x=1${launchHash()}`)

    expect(getMiniApp()).toEqual({
      initData: initDataFor(),
      userId: 7,
      version: "8.0",
    })
    expect(address()).toBe("/tasks?x=1")
    expect(window.history.state).toEqual({ key: "kept" })
  })

  it.each([
    ["#token=abc", "&", "/verify-email#token=abc"],
    ["#section", "?", "/verify-email#section"],
  ])("keeps the fragment %s next to Telegram's", (own, separator, left) => {
    addTelegramWebview()

    open(`/verify-email${own}${separator}${launchHash().slice(1)}`)

    expect(getMiniApp()?.userId).toBe(7)
    expect(address()).toBe(left)
  })

  it("keeps another fragment", () => {
    addTelegramWebview()

    open("/verify-email#token=abc")

    expect(getMiniApp()).toBeNull()
    expect(address()).toBe("/verify-email#token=abc")
  })

  it("is not a Mini App outside Telegram's webview", () => {
    tokenStore.setToken("mine")

    open(`/${launchHash({ theme: DARK })}`)

    expect(getMiniApp()).toBeNull()
    expect(telegramTheme.get()).toBeNull()
    expect(tokenStore.getToken()).toBe("mine")
    expect(sessionStorage).toHaveLength(0)
    expect(address()).toBe("/")
  })

  it("survives a reload", () => {
    addTelegramWebview()
    open(`/${launchHash({ theme: DARK })}`)
    const launch = getMiniApp()
    resetMiniAppForTests()

    open("/tasks")

    expect(launch).not.toBeNull()
    expect(getMiniApp()).toEqual(launch)
    expect(telegramTheme.get()).toEqual({
      bg_color: "#17212b",
      text_color: "#f5f5f5",
    })
  })

  it("survives a reload where URLSearchParams has no size (iOS 16)", () => {
    addTelegramWebview()
    open(`/${launchHash()}`)
    resetMiniAppForTests()
    const size = Object.getOwnPropertyDescriptor(
      URLSearchParams.prototype,
      "size"
    )!
    Reflect.deleteProperty(URLSearchParams.prototype, "size")
    try {
      open("/tasks")
    } finally {
      Object.defineProperty(URLSearchParams.prototype, "size", size)
    }

    expect(getMiniApp()?.userId).toBe(7)
  })

  it("works with blocked storage", () => {
    addTelegramWebview()
    const blocked = () => {
      throw new DOMException("The operation is insecure.", "SecurityError")
    }
    vi.spyOn(window, "localStorage", "get").mockImplementation(blocked)
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(blocked)

    open(`/${launchHash()}`)

    expect(getMiniApp()?.initData).toBe(initDataFor())
  })

  it.each([
    ["no user", "tgWebAppData=auth_date%3D1%26hash%3Dab"],
    ["a user that is not JSON", "tgWebAppData=user%3D%257Bid"],
    [
      "a user without a numeric id",
      "tgWebAppData=user%3D%257B%2522id%2522%253A%2522x%2522%257D",
    ],
    ["broken escapes", "tgWebAppData=%E0%A4%A&tgWebAppVersion=%"],
    ["empty data", "tgWebAppData=&tgWebAppVersion=8.0"],
  ])("opens the ordinary site with malformed data: %s", (_, hash) => {
    addTelegramWebview()
    tokenStore.setToken("mine")

    open(`/#${hash}`)

    expect(getMiniApp()).toBeNull()
    expect(tokenStore.getToken()).toBe("mine")
    expect(address()).toBe("/")
  })

  it("ignores a theme that is not JSON", () => {
    addTelegramWebview()

    open(`/${launchHash()}&tgWebAppThemeParams=%7Bbg`)

    expect(getMiniApp()?.userId).toBe(7)
    expect(telegramTheme.get()).toEqual({})
  })

  it("ignores a saved launch that is broken", () => {
    addTelegramWebview()
    sessionStorage.setItem("taskflow.telegramLaunch", '{"initData":5}')

    open("/")

    expect(getMiniApp()).toBeNull()
  })
})

describe("the session", () => {
  const SITE = "taskflow.accessToken"
  const keyOf = (userId: number) => `${SITE}.telegram.${userId}`

  function openAs(userId: number) {
    addTelegramWebview()
    open(`/${launchHash({ userId })}`)
  }

  /** Another window with the same storage saves or drops its token. */
  function elsewhere(key: string, token: string | null) {
    if (token === null) localStorage.removeItem(key)
    else localStorage.setItem(key, token)
    window.dispatchEvent(
      new StorageEvent("storage", {
        key,
        newValue: token,
        storageArea: localStorage,
      })
    )
  }

  it("is kept for the same Telegram account", () => {
    openAs(1)
    tokenStore.setToken("of-1")

    openAs(1)

    expect(tokenStore.getState()).toEqual({ token: "of-1", endedBy: null })
  })

  it("is not another Telegram account's, nor the ordinary site's", () => {
    tokenStore.setToken("of-the-site")
    openAs(1)
    expect(tokenStore.getState()).toEqual({ token: null, endedBy: null })
    tokenStore.setToken("of-1")

    openAs(2)

    expect(tokenStore.getState()).toEqual({ token: null, endedBy: null })
    // Theirs stay where they were: nobody was logged out.
    expect(localStorage.getItem(SITE)).toBe("of-the-site")
    expect(localStorage.getItem(keyOf(1))).toBe("of-1")
  })

  it("is not taken over by another account's window", () => {
    openAs(1)
    const unsubscribe = tokenStore.subscribe(() => {})
    tokenStore.setToken("of-1")

    elsewhere(keyOf(2), "of-2")
    elsewhere(SITE, "of-the-site")
    expect(tokenStore.getToken()).toBe("of-1")

    elsewhere(SITE, null)
    expect(tokenStore.getToken()).toBe("of-1")

    // The same account's other window still counts.
    elsewhere(keyOf(1), null)
    expect(tokenStore.getState()).toEqual({ token: null, endedBy: "logout" })
    unsubscribe()
  })
})

describe("talking to Telegram", () => {
  it("tells Telegram it is ready", () => {
    const sent = addTelegramWebview()

    open(`/${launchHash({ version: "7.10" })}`)

    expect(sent).toEqual([
      ["web_app_ready", ""],
      ["web_app_expand", ""],
      ["web_app_setup_swipe_behavior", { allow_vertical_swipe: false }],
    ])
  })

  it("does not send the swipe setting to a Telegram older than 7.7", () => {
    const sent = addTelegramWebview()

    open(`/${launchHash({ version: "7.6" })}`)

    expect(sent.map(([type]) => type)).toEqual([
      "web_app_ready",
      "web_app_expand",
    ])
  })

  it("opens a link in the browser", () => {
    const sent = addTelegramWebview()

    openInBrowser("https://taskflow.example/settings")

    expect(sent).toEqual([
      ["web_app_open_link", { url: "https://taskflow.example/settings" }],
    ])
  })

  it("talks through window.external where there is no proxy", () => {
    const notify = vi.fn()
    vi.stubGlobal("external", { notify })

    open(`/${launchHash({ version: "6.0" })}`)

    expect(getMiniApp()?.userId).toBe(7)
    expect(notify.mock.calls.map(([event]) => JSON.parse(event))).toEqual([
      { eventType: "web_app_ready", eventData: "" },
      { eventType: "web_app_expand", eventData: "" },
    ])
  })
})

describe("Telegram's theme", () => {
  type Receive = (type: string, data: unknown) => void

  it.each<[string, () => Receive]>([
    ["Telegram.WebView", () => window.Telegram!.WebView!.receiveEvent],
    ["TelegramGameProxy", () => window.TelegramGameProxy!.receiveEvent],
    [
      "TelegramGameProxy_receiveEvent",
      () => window.TelegramGameProxy_receiveEvent!,
    ],
  ])("follows theme_changed through %s", (_, receiver) => {
    addTelegramWebview()
    open(`/${launchHash({ theme: { bg_color: "#ffffff" } })}`)
    const listener = vi.fn()
    const unsubscribe = telegramTheme.subscribe(listener)

    receiver()("theme_changed", { theme_params: DARK })

    expect(telegramTheme.get()?.bg_color).toBe("#17212b")
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    receiver()("theme_changed", { theme_params: { bg_color: "#ffffff" } })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it("remembers the changed theme for a reload", () => {
    addTelegramWebview()
    open(`/${launchHash({ theme: { bg_color: "#ffffff" } })}`)
    window.TelegramGameProxy_receiveEvent!("theme_changed", {
      theme_params: DARK,
    })
    resetMiniAppForTests()

    open("/")

    expect(telegramTheme.get()?.bg_color).toBe("#17212b")
  })

  it("keeps only hex colours", () => {
    addTelegramWebview()

    open(
      `/${launchHash({ theme: { bg_color: "url(https://x)", text_color: "#ABCDEF", a: 1 } })}`
    )

    expect(telegramTheme.get()).toEqual({ text_color: "#abcdef" })
  })

  it.each([undefined, null, "x", { theme_params: null }])(
    "ignores theme_changed with %j",
    (data) => {
      addTelegramWebview()
      open(`/${launchHash({ theme: DARK })}`)

      window.TelegramGameProxy_receiveEvent!("theme_changed", data)

      expect(telegramTheme.get()?.bg_color).toBe("#17212b")
    }
  )
})
