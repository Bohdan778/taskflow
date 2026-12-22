/**
 * How much of each item the canvas draws at a zoom (#228). With the whole
 * canvas on screen, hundreds of cards were painted on every frame of a pan,
 * with words a few pixels high that nobody can read (500 items: 16 fps at
 * 4x CPU). Far out, the editor marks the pane, and canvas-editor.css draws
 * the items lighter:
 *
 * - "far" (under 50 %): no shadows; a card's status, priority, date and
 *   project and its buttons are not drawn;
 * - "farthest" (under 25 %): the words of cards, notes, shapes and line
 *   labels are not drawn either, only their boxes and colours.
 *
 * Nothing leaves the page or changes its size: screen readers and the
 * keyboard find all of it, and a focused or selected item is drawn whole.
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
 * Whether only the items on screen are in the page at a detail (#371).
 * Near, React Flow leaves out what is off screen, a large part of a big
 * canvas. Far out most of the canvas is on screen anyway, and the culling
 * cost more than it saved: with the whole canvas on screen, a pan moved
 * the items along its edges out of the page and back in on every frame
 * (about 600 nodes taken off and put back in one pan of 500 items), each
 * put back laid out and measured again. Below 25 % every item stays.
 */
export function onlyVisibleAt(detail: Detail): boolean {
  return detail !== "farthest"
}
