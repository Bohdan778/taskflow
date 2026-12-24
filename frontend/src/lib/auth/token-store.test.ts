import { afterEach, describe, expect, it, vi } from "vitest"

import { createTokenStore } from "@/lib/auth/token-store"

const KEY = "test.token"

afterEach(() => {
  localStorage.clear()
})

function storageEvent(key: string, newValue: string | null) {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key,
      newValue,
      storageArea: localStorage,
    })
  )
}

describe("createTokenStore", () => {
  it("starts empty when nothing was saved", () => {
    const store = createTokenStore(localStorage, KEY)

    expect(store.getState()).toEqual({ token: null, endedBy: null })
  })

  it("reads a token saved earlier", () => {
    localStorage.setItem(KEY, "saved")

    const store = createTokenStore(localStorage, KEY)

    expect(store.getToken()).toBe("saved")
  })

  it("setToken persists the token and notifies subscribers", () => {
    const store = createTokenStore(localStorage, KEY)
    const listener = vi.fn()
    store.subscribe(listener)

    store.setToken("abc")

    expect(store.getToken()).toBe("abc")
    expect(localStorage.getItem(KEY)).toBe("abc")
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it("clearToken removes the token and records why the session ended", () => {
    const store = createTokenStore(localStorage, KEY)
    store.setToken("abc")

    store.clearToken("expired")

    expect(store.getState()).toEqual({ token: null, endedBy: "expired" })
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it("switchKey goes over to the other key's session and keeps this one", () => {
    localStorage.setItem("test.other", "other")
    const store = createTokenStore(localStorage, KEY)
    store.setToken("abc")
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    store.switchKey("test.other")

    expect(store.getState()).toEqual({ token: "other", endedBy: null })
    expect(listener).toHaveBeenCalledTimes(1)

    store.clearToken("logout")
    expect(localStorage.getItem("test.other")).toBeNull()
    expect(localStorage.getItem(KEY)).toBe("abc")
    unsubscribe()
  })

  it("setToken forgets how the previous session ended", () => {
    const store = createTokenStore(localStorage, KEY)
    store.clearToken("expired")

    store.setToken("new")

    expect(store.getState()).toEqual({ token: "new", endedBy: null })
  })

  it("renewToken saves the new token of the same session and says so", () => {
    const store = createTokenStore(localStorage, KEY)
    store.setToken("old")
    expect(store.isRenewal("old")).toBe(false)

    store.renewToken("new")

    expect(store.getState()).toEqual({ token: "new", endedBy: null })
    expect(localStorage.getItem(KEY)).toBe("new")
    expect(store.isRenewal("new")).toBe(true)
    expect(store.isRenewal("old")).toBe(false)
  })

  it("a later login or logout is no renewal", () => {
    const store = createTokenStore(localStorage, KEY)
    store.renewToken("renewed")

    store.setToken("login")
    expect(store.isRenewal("login")).toBe(false)
    store.renewToken("renewed")
    store.clearToken("logout")
    expect(store.isRenewal("renewed")).toBe(false)
  })

  it("a token from another tab is no renewal", () => {
    const store = createTokenStore(localStorage, KEY)
    store.renewToken("renewed")
    const unsubscribe = store.subscribe(() => {})

    storageEvent(KEY, "elsewhere")

    expect(store.getToken()).toBe("elsewhere")
    expect(store.isRenewal("elsewhere")).toBe(false)
    unsubscribe()
  })

  it("getState returns the same object until the state changes", () => {
    const store = createTokenStore(localStorage, KEY)
    const first = store.getState()

    expect(store.getState()).toBe(first)
    store.setToken("abc")
    expect(store.getState()).not.toBe(first)
  })

  it("stops notifying after unsubscribe", () => {
    const store = createTokenStore(localStorage, KEY)
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    unsubscribe()
    store.setToken("abc")

    expect(listener).not.toHaveBeenCalled()
  })

  it("follows a logout in another tab", () => {
    const store = createTokenStore(localStorage, KEY)
    store.setToken("abc")
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    storageEvent(KEY, null)

    expect(store.getState()).toEqual({ token: null, endedBy: "logout" })
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it("follows a login in another tab", () => {
    const store = createTokenStore(localStorage, KEY)
    const unsubscribe = store.subscribe(() => {})

    storageEvent(KEY, "from-other-tab")

    expect(store.getToken()).toBe("from-other-tab")
    unsubscribe()
  })

  it("an expired token does not remove a newer one another tab just saved", () => {
    const store = createTokenStore(localStorage, KEY)
    store.setToken("t1")
    const unsubscribe = store.subscribe(() => {})
    // Another tab logs in; its storage event has not reached this tab yet.
    localStorage.setItem(KEY, "t2")

    store.clearToken("expired")

    expect(localStorage.getItem(KEY)).toBe("t2")
    // When the event arrives, this tab joins the other tab's session.
    storageEvent(KEY, "t2")
    expect(store.getToken()).toBe("t2")
    unsubscribe()
  })

  it("a logout removes the saved token even if another tab replaced it", () => {
    const store = createTokenStore(localStorage, KEY)
    store.setToken("t1")
    localStorage.setItem(KEY, "t2")

    store.clearToken("logout")

    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it("ignores storage events for other keys", () => {
    const store = createTokenStore(localStorage, KEY)
    store.setToken("abc")
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    storageEvent("theme", "dark")

    expect(store.getToken()).toBe("abc")
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
  })

  it("keeps the session in memory when storage throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("SecurityError")
      },
      setItem: () => {
        throw new Error("QuotaExceededError")
      },
      removeItem: () => {
        throw new Error("SecurityError")
      },
    } as unknown as Storage

    const store = createTokenStore(broken, KEY)
    store.setToken("abc")

    expect(store.getToken()).toBe("abc")
    store.clearToken("logout")
    expect(store.getToken()).toBeNull()
  })

  it("works without storage at all", () => {
    const store = createTokenStore(null, KEY)

    store.setToken("abc")

    expect(store.getToken()).toBe("abc")
  })
})
