/**
 * A window of a given width for media queries (jsdom has no layout, and
 * setup.ts answers every query with "no"). `(max-width: Npx)` and
 * `(min-width: Npx)` match by the width; any other query does not. set()
 * changes the width and tells the listeners whose query changed, as a
 * resize or a turned phone would. Returns restore() to put the old
 * matchMedia back.
 */
export function stubWindowWidth(initial: number) {
  let width = initial
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>()
  const matches = (query: string) => {
    const max = query.match(/\(max-width:\s*(\d+)px\)/)
    if (max) return width <= Number(max[1])
    const min = query.match(/\(min-width:\s*(\d+)px\)/)
    if (min) return width >= Number(min[1])
    return false
  }
  const original = window.matchMedia
  window.matchMedia = (query: string) => {
    const set = listeners.get(query) ?? new Set()
    listeners.set(query, set)
    return {
      get matches() {
        return matches(query)
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) =>
        set.add(fn),
      removeEventListener: (
        _: string,
        fn: (event: MediaQueryListEvent) => void
      ) => set.delete(fn),
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList
  }
  return {
    set(next: number) {
      const before = new Map([...listeners.keys()].map((q) => [q, matches(q)]))
      width = next
      for (const [query, fns] of listeners) {
        if (before.get(query) === matches(query)) continue
        for (const fn of [...fns]) {
          fn({ matches: matches(query), media: query } as MediaQueryListEvent)
        }
      }
    },
    restore() {
      window.matchMedia = original
    },
  }
}
