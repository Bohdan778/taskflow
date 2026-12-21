/// <reference lib="dom" />
// TEMPORARY diagnostic for #224 (removed before merge): what takes a click on a stroke.
import { test } from "@playwright/test"

import { api, token, unique } from "./helpers.ts"

test("debug: hit test on a stroke", async ({ page }, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E debug", testInfo) },
    token: auth,
  })
  await api(`/canvases/${canvas.id}/changes`, {
    token: auth,
    body: {
      items: {
        create: [
          {
            kind: "drawing",
            client_id: crypto.randomUUID(),
            x: 100,
            y: 100,
            width: 210,
            height: 30,
            data: {
              points: [
                [5, 5],
                [105, 25],
                [205, 5],
              ],
              size: "m",
            },
          },
        ],
      },
    },
  })
  await page.goto(`/canvas/${canvas.id}`)
  await page.getByRole("group", { name: "Drawing, medium" }).waitFor()
  const report = await page.evaluate(() => {
    const hit = document.querySelector<SVGPathElement>(".canvas-drawing-hit")!
    const line = document.querySelector<SVGPathElement>(".canvas-drawing-line")!
    const svg = hit.ownerSVGElement!
    const node = svg.closest<HTMLElement>(".react-flow__node")!
    const r = svg.getBoundingClientRect()
    const len = line.getTotalLength()
    const mid = line.getPointAtLength(len / 4)
    const ctm = svg.getScreenCTM()!
    const at = new DOMPoint(mid.x, mid.y).matrixTransform(ctm)
    const name = (e: Element) =>
      `${e.tagName}.${(e.getAttribute("class") ?? "").split(" ").slice(0, 2).join(".")}`
    const out: Record<string, unknown> = {
      svgRect: [r.x, r.y, r.width, r.height],
      point: [at.x, at.y],
      pe: {
        node: getComputedStyle(node).pointerEvents,
        svg: getComputedStyle(svg).pointerEvents,
        hit: getComputedStyle(hit).pointerEvents,
        line: getComputedStyle(line).pointerEvents,
        nodeVis: getComputedStyle(node).visibility,
      },
      before: document.elementsFromPoint(at.x, at.y).slice(0, 4).map(name),
    }
    hit.style.pointerEvents = "visibleStroke"
    line.style.pointerEvents = "visibleStroke"
    out.visibleStroke = document
      .elementsFromPoint(at.x, at.y)
      .slice(0, 4)
      .map(name)
    svg.style.pointerEvents = "auto"
    out.svgAuto = document.elementsFromPoint(at.x, at.y).slice(0, 4).map(name)
    svg.style.pointerEvents = ""
    node.style.setProperty("pointer-events", "auto", "important")
    out.nodeAuto = document.elementsFromPoint(at.x, at.y).slice(0, 4).map(name)
    return out
  })
  console.log("HITDEBUG " + JSON.stringify(report))
})
