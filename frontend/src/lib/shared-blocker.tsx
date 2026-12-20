/**
 * One navigation blocker shared by several parts of a page (#217, spec 6.9).
 *
 * React Router keeps one blocker at a time: with two useBlocker calls on a
 * page, only the last one counts. The canvas editor needs two guards on one
 * route: unsaved task details block closing them, an unsaved canvas blocks
 * leaving the canvas. So the page owns the one useBlocker
 * (SharedBlockerProvider), and each part registers its guard with
 * useSharedBlocker. A navigation is blocked by the first guard, in the
 * order they were registered, that says so; that part alone sees the
 * blocker as blocked and shows its own question.
 *
 * Where no page provides one, EnsureSharedBlocker makes one, so a part
 * such as the task details works the same on a page that has no other guard.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useBlocker, type Blocker, type BlockerFunction } from "react-router"

type Shared = {
  register(key: string, guard: BlockerFunction): () => void
  blocker: Blocker
  blockedBy: string | null
}

const SharedBlockerContext = createContext<Shared | null>(null)

const unblocked: Blocker = {
  state: "unblocked",
  proceed: undefined,
  reset: undefined,
  location: undefined,
}

export function SharedBlockerProvider({ children }: { children: ReactNode }) {
  const guards = useRef(new Map<string, BlockerFunction>())
  const [blockedBy, setBlockedBy] = useState<string | null>(null)

  const blocker = useBlocker(
    useCallback((args: Parameters<BlockerFunction>[0]) => {
      for (const [key, guard] of guards.current) {
        if (guard(args)) {
          setBlockedBy(key)
          return true
        }
      }
      return false
    }, [])
  )

  const register = useCallback((key: string, guard: BlockerFunction) => {
    guards.current.set(key, guard)
    return () => {
      guards.current.delete(key)
    }
  }, [])

  return (
    <SharedBlockerContext.Provider value={{ register, blocker, blockedBy }}>
      {children}
    </SharedBlockerContext.Provider>
  )
}

/** Provides a shared blocker unless the page already has one. */
export function EnsureSharedBlocker({ children }: { children: ReactNode }) {
  const outer = useContext(SharedBlockerContext)
  return outer ? (
    children
  ) : (
    <SharedBlockerProvider>{children}</SharedBlockerProvider>
  )
}

/**
 * Guards navigation like useBlocker(guard), through the page's shared
 * blocker. Returns the blocker while this guard holds a navigation, else an
 * unblocked one.
 */
export function useSharedBlocker(guard: BlockerFunction): Blocker {
  const shared = useContext(SharedBlockerContext)
  if (!shared) {
    throw new Error("useSharedBlocker needs a SharedBlockerProvider")
  }
  const key = useId()
  const latest = useRef(guard)
  useEffect(() => {
    latest.current = guard
  })
  const { register } = shared
  useEffect(
    () => register(key, (args) => latest.current(args)),
    [register, key]
  )
  return shared.blockedBy === key && shared.blocker.state !== "unblocked"
    ? shared.blocker
    : unblocked
}
