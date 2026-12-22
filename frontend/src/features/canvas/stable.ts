/**
 * The same node and edge objects from one draw of the editor to the next
 * (#228). The editor builds its nodes again on every pointer move of a drag;
 * React Flow takes a node object it has not seen as a changed node and
 * draws its wrapper again, so with new objects for all of them a drag over
 * 500 items redrew 500 wrappers on each move (19 fps at 4x CPU). With the
 * earlier object kept for every node that did not change, only the moved
 * ones are drawn again.
 */

type Fields = Record<string, unknown>

/** The same values, each compared with Object.is. */
function shallowSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false
  }
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every(
    (k) => Object.hasOwn(b, k) && Object.is((a as Fields)[k], (b as Fields)[k])
  )
}

/**
 * A node (or edge) the same as another: the same fields, `position`,
 * `measured`, `style` and `data` compared one level down, all else by
 * reference.
 */
export function sameNode(a: object, b: object): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => {
    if (!Object.hasOwn(b, k)) return false
    const va = (a as Fields)[k]
    const vb = (b as Fields)[k]
    return k === "position" || k === "measured" || k === "style" || k === "data"
      ? shallowSame(va, vb)
      : Object.is(va, vb)
  })
}

/**
 * `next` with each node that is the same as last time (`sameNode`) given
 * back as last time's object. `cache` keeps the objects given out, and
 * forgets the ids no longer in the list.
 */
export function keepSame<T extends { id: string }>(
  cache: Map<string, T>,
  next: readonly T[]
): T[] {
  const out = next.map((node) => {
    const before = cache.get(node.id)
    return before && sameNode(before, node) ? before : node
  })
  cache.clear()
  for (const node of out) cache.set(node.id, node)
  return out
}
