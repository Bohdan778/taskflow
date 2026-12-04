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
  clearToken(reason: SessionEnd): void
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
  key: string = TOKEN_STORAGE_KEY
): TokenStore {
  let state: SessionState = { token: readToken(storage, key), endedBy: null }
  const listeners = new Set<() => void>()

  function update(next: SessionState) {
    state = next
    listeners.forEach((listener) => listener())
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== key || event.newValue === state.token) return
    update(
      event.newValue === null
        ? { token: null, endedBy: "logout" }
        : { token: event.newValue, endedBy: null }
    )
  }

  return {
    getState: () => state,
    getToken: () => state.token,
    setToken(token) {
      try {
        storage?.setItem(key, token)
      } catch {
        // Memory only: the session ends with the tab.
      }
      update({ token, endedBy: null })
    },
    clearToken(reason) {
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
