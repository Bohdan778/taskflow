/** A guard against a server that never says the list has ended. */
const MAX_PAGES = 100

/**
 * Every item of a paged list (GET /tasks, GET /schedule, #329), read page
 * by page: until a page comes back short or the items read reach
 * X-Total-Count. An item that moves between pages while they load is kept
 * once; the next reload (every write makes one) picks up any it missed.
 */
export async function readAllPages<T extends { id: number }>(
  pageSize: number,
  fetchPage: (
    limit: number,
    offset: number
  ) => Promise<{ data?: T[]; response: Response }>
): Promise<T[]> {
  const seen = new Set<number>()
  const all: T[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, response } = await fetchPage(pageSize, page * pageSize)
    const items = data ?? []
    for (const item of items) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        all.push(item)
      }
    }
    const total = Number(response.headers.get("X-Total-Count") ?? NaN)
    if (items.length < pageSize || all.length >= total) break
  }
  return all
}
