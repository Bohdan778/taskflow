export type SessionEnd = "logout" | "expired"

export type SessionState = {
  token: string | null
  /** Why the last session ended; null while logged in or before any session. */
  endedBy: SessionEnd | null
}

export type TokenStore = {
  /** The same object until the state changes, for useSyncExternalStore. */
  getState(): SessionState
  getToken(): string | null
  setToken(token: string): void
  /**
   * A new token for the same session and user, such as the one a password
   * change answers with (#237): saved like setToken, and isRenewal tells it
   * apart from a login.
   */
  renewToken(token: string): void
  /** Whether this is the token renewToken saved last, with no login since. */
  isRenewal(token: string): boolean
  clearToken(reason: SessionEnd): void
  /**
   * Goes over to the session saved under another key, if there is one, and
   * leaves the current key's as it is.
   */
  switchKey(key: string): void
  subscribe(listener: () => void): () => void
}

export const TOKEN_STORAGE_KEY = "taskflow.accessToken"

function readToken(storage: Storage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

/**
 * Holds the access token. It is kept in storage so a reload keeps the user
 * logged in, and in memory so the app still works for the tab's lifetime
 * when storage is unavailable (blocked cookies, a full quota). Login and
 * logout in other tabs reach this one through storage events.
 */
export function createTokenStore(
  storage: Storage | null = defaultStorage(),
  initialKey: string = TOKEN_STORAGE_KEY
): TokenStore {
  let key = initialKey
  let state: SessionState = { token: readToken(storage, key), endedBy: null }
  const listeners = new Set<() => void>()
  let renewed: string | null = null

  function update(next: SessionState) {
    state = next
    listeners.forEach((listener) => listener())
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== key || event.newValue === state.token) return
    // Another tab cannot tell this one it was the same user.
    renewed = null
    update(
      event.newValue === null
        ? { token: null, endedBy: "logout" }
        : { token: event.newValue, endedBy: null }
    )
  }

  function save(token: string) {
    try {
      storage?.setItem(key, token)
    } catch {
      // Memory only: the session ends with the tab.
    }
    update({ token, endedBy: null })
  }

  return {
    getState: () => state,
    getToken: () => state.token,
    setToken(token) {
      renewed = null
      save(token)
    },
    renewToken(token) {
      renewed = token
      save(token)
    },
    isRenewal: (token) => renewed !== null && renewed === token,
    clearToken(reason) {
      renewed = null
      try {
        // An expired token removes only itself: another tab may have saved a
        // newer one whose storage event has not reached this tab yet. A
        // logout is the user's call and clears whatever is saved.
        if (reason === "logout" || storage?.getItem(key) === state.token) {
          storage?.removeItem(key)
        }
      } catch {
        // Nothing was saved, or it cannot be removed: memory is what counts.
      }
      update({ token: null, endedBy: reason })
    },
    switchKey(next) {
      key = next
      renewed = null
      update({ token: readToken(storage, key), endedBy: null })
    },
    subscribe(listener) {
      if (listeners.size === 0) {
        window.addEventListener("storage", onStorage)
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          window.removeEventListener("storage", onStorage)
        }
      }
    },
  }
}

function defaultStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    // Accessing localStorage itself throws when the browser blocks it.
    return null
  }
}

/** The app's session. */
export const tokenStore = createTokenStore()
