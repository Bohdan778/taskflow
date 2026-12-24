/**
 * How much of each item the canvas draws at a zoom (#228, #371). With the
 * whole canvas on screen, hundreds of cards were painted on every frame of
 * a pan, with words a few pixels high that nobody can read (500 items: 16
 * fps at 4x CPU). Far out, the editor marks the pane, and canvas-editor.css
 * draws the items lighter:
 *
 * - "far" (under 50 %): no shadows; a card's status, priority, date and
 *   project and its buttons are not drawn;
 * - "farthest" (under 25 %): a card is its box and its project's colour,
 *   and the words of notes, shapes and line labels are not drawn either.
 *
 * The parts are hidden (visibility), not removed: no item changes size.
 * Hidden, they leave the tab order and the accessibility tree until the
 * item is focused or selected, when it is drawn whole; screen readers
 * still find every item by its name, and a card says its status, priority,
 * date and project in a line of its own (canvas-card-summary).
 */

export type Detail = "full" | "far" | "farthest"

export const FAR_ZOOM = 0.5
export const FARTHEST_ZOOM = 0.25

export function detailAt(zoom: number): Detail {
  if (zoom < FARTHEST_ZOOM) return "farthest"
  if (zoom < FAR_ZOOM) return "far"
  return "full"
}

/**
 * The gap between the background's dots, in canvas pixels, at a detail
 * (#228). React Flow scales the dots with the zoom: 20 apart at 10 % put a
 * dot every 2 screen pixels, tens of thousands painted on every frame of a
 * pan, a grey haze more than a grid. Far out they are spread so that they
 * stay 10 to 20 screen pixels apart.
 */
export function dotGap(detail: Detail): number {
  if (detail === "farthest") return 120
  if (detail === "far") return 40
  return 20
}

/**
 * The zoom from which only the items on screen are in the page again, once
 * all of them were put in below 25 % (#371): a little above that, so a zoom
 * back and forth around 25 % does not take hundreds of items out of the
 * page and put them back each time.
 */
export const CULL_AGAIN_ZOOM = 0.3

/**
 * The most items a canvas keeps in the page far out (#371). Putting them all
 * in when the zoom passes 25 % is one long frame, about a millisecond per
 * item at 4x CPU in CI; 500 items then pan at about 42 fps instead of 28.
 * For 2000 (the limit) it was a stall of over 3 s for little gain, so a
 * bigger canvas keeps culling.
 */
export const KEEP_ALL_ITEMS_UP_TO = 1000

/**
 * Whether only the items on screen are in the page at a zoom (#371), given
 * whether they were before. Near, React Flow leaves out what is off screen,
 * a large part of a big canvas. Far out most of the canvas is on screen
 * anyway, and the culling cost more than it saved: with the whole canvas on
 * screen, a pan moved the items along its edges out of the page and back in
 * on every frame (about 600 nodes taken off and put back in one pan of 500
 * items), each put back laid out and measured again. Below 25 % every item
 * stays, until the zoom is back at 30 %, on a canvas of up to
 * KEEP_ALL_ITEMS_UP_TO items.
 */
export function onlyVisibleAt(zoom: number, before: boolean): boolean {
  if (zoom < FARTHEST_ZOOM) return false
  if (zoom >= CULL_AGAIN_ZOOM) return true
  return before
}

/**
 * Whether React Flow leaves the items off screen out of the page: as
 * onlyVisibleAt says, always on a canvas of more than KEEP_ALL_ITEMS_UP_TO.
 */
export function culls(onlyVisible: boolean, items: number): boolean {
  return onlyVisible || items > KEEP_ALL_ITEMS_UP_TO
}

/**
 * The fewest items for which a move far out shows the far view in place of
 * the nodes (#385, far-view.ts). Far out the nodes are boxes anyway, but
 * the browser still lays out and paints each of them on every frame of a
 * pan or zoom, and on a canvas over KEEP_ALL_ITEMS_UP_TO React Flow takes
 * them in and out of the page at the screen's edges as well: 2000 items
 * panned at 12 fps at 4x CPU in CI, 500 zoomed at 22 to 51. A few SVG paths
 * move at 36 to 60. Hiding the nodes and showing them again costs a frame
 * of its own (measured: about 30 ms to hide and 150 to 210 ms to show at
 * 4x), so a small canvas, quick enough as it is, keeps its nodes.
 */
export const FAR_LAYER_ITEMS = 500

/**
 * Whether a move at `zoom` shows the far view, given whether it did (#385):
 * it starts under 25 % (where the nodes are boxes) and lasts until the move
 * ends, however far in it zooms. Showing the nodes in the middle of a zoom
 * (at 30 %, say) put back all the ones it kept out at once, a frame of
 * over a second at 4x CPU with 2000 items, and showed them again for the
 * rest of the zoom.
 */
export function farWhileMoving(zoom: number, before: boolean): boolean {
  return before || zoom < FARTHEST_ZOOM
}

/**
 * How long after a move ends the far view gives way to the nodes, ms
 * (#385): long enough for the next wheel event of a pan that goes on.
 */
export const FAR_END_DELAY = 250
