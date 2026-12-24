import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { resolve } from "node:path"

import { expect, test, type Browser, type Page } from "@playwright/test"

import {
  seedCanvas,
  seedProjects,
  seedTasks,
  type Seeded,
} from "./canvas-seed.ts"
import { SCREENSHOT_DIR } from "./env.ts"
import { api } from "./helpers.ts"
import { confirmEmail } from "./mail.ts"

/**
 * DIAG #385 (temporary). Canvas performance (#228, spec 11): a canvas of 500 and one of 2000
 * items (the limit, spec 8.2) are opened and used in Chromium, at full CPU
 * speed and at 4x slowdown, a stand-in for an ordinary laptop (the same as
 * the spike, docs/canvas/spike-213.md).
 *
 * Measured for each canvas and speed, in two views: the whole canvas on
 * screen (what the first opening shows: Fit to screen) and 100 % at the top
 * left (a canvas opened again where it was left):
 * - open: ms from the start of the navigation to the first items on screen;
 * - pan (the wheel), zoom (Ctrl + wheel) and, at 100 %, dragging a card:
 *   frames per second, the 95th percentile of the frame time and the frames
 *   longer than 33 ms (under 30 fps).
 *
 * The numbers go to e2e-screenshots/perf (results.json, summary.md, part of
 * the CI artifact) and to the job's summary. The test fails when the spec's
 * target (section 11) is missed for 500 items at 4x: an opening over 1.5 s
 * in either view, or, at 100 %, a gesture under 30 fps or with more than a
 * quarter of its frames over 33 ms (the fps alone would count the idle
 * frames between two input events). The whole canvas on screen is
 * measured and shown, not held to it: after #371 it pans at 28 to 44 fps
 * at 4x on the runner's software rendering, and its share of frames over
 * 33 ms varies from run to run between 8 and 30 %. 2000 items, the limit,
 * are measured and shown too. It runs on its own (E2E_PERF=1, the "perf"
 * project in playwright.config.ts): its own user, 1200 tasks of its own.
 */

const OUT = resolve(SCREENSHOT_DIR, "perf-diag")
const VIEWPORT = { width: 1440, height: 900 }

/** The whole canvas (Fit to screen), or 100 % at its top left. */
type View = "fit" | "100%"

// Seeding 1200 tasks and the openings at 4x take a few minutes.
test.describe.configure({ mode: "serial", timeout: 14 * 60_000 })

let user: { email: string; password: string }
const canvases: Record<number, Seeded> = {}

test.beforeAll(async () => {
  user = {
    email: `e2e-diag-${randomUUID()}@example.com`,
    password: `E2e-${randomUUID()}`,
  }
  await api("/auth/register", { body: user })
  // No banner asking to confirm the address over the canvas (#208).
  await confirmEmail(user.email)
  const { access_token: token } = await api<{ access_token: string }>(
    "/auth/login",
    { body: user }
  )
  const projects = await seedProjects(token, "Diag")
  const tasks = await seedTasks(token, "Diag", 1200, projects)
  for (const size of [500, 2000] as const) {
    canvases[size] = await seedCanvas(
      token,
      `Diag ${size}`,
      size,
      tasks,
      projects
    )
  }
  mkdirSync(OUT, { recursive: true })
})

/** A logged-in page of the perf user, `cpu` times slower. */
async function newPage(browser: Browser, cpu: number, colorScheme = "light") {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    colorScheme: colorScheme as "light" | "dark",
    locale: "en-US",
    timezoneId: "UTC",
  })
  const page = await context.newPage()
  // Each page logs in through the form (the CI job allows the logins this
  // takes from one address: RATE_LIMIT_LOGIN_PER_IP).
  await page.goto("/login")
  await page.getByLabel("Email").fill(user.email)
  await page.getByLabel("Password", { exact: true }).fill(user.password)
  await page.getByRole("button", { name: "Log in" }).click()
  await expect(
    page.getByRole("heading", { name: "Dashboard", exact: true })
  ).toBeVisible()
  if (cpu > 1) {
    const cdp = await context.newCDPSession(page)
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu })
  }
  return page
}

/**
 * Opens the canvas in a fresh document and returns the ms from the start of
 * the navigation until items are on screen (React Flow shows a node once it
 * has measured it), and how many nodes are rendered then.
 */
async function open(page: Page, canvasId: number, view: View) {
  // Off the canvas first, so a view the editor stores at the end of a
  // gesture (React Flow's onMoveEnd comes a little after the last wheel
  // event) cannot overwrite the one set here.
  await page.goto("/")
  await page.waitForTimeout(300)
  await page.evaluate(
    ([id, v]) => {
      const key = `taskflow.canvas-viewport.${id}`
      if (v === "fit") localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify({ x: 40, y: 40, zoom: 1 }))
    },
    [canvasId, view] as const
  )
  await page.goto(`/canvas/${canvasId}`, { waitUntil: "commit" })
  // The e2e files build without the DOM's types: the page's globals are
  // reached through globalThis with the shape used here.
  const handle = await page.waitForFunction(
    () => {
      const g = globalThis as unknown as {
        document: {
          querySelectorAll(s: string): ArrayLike<{
            style: { visibility: string }
          }>
        }
        performance: { now(): number }
      }
      const nodes = Array.from(g.document.querySelectorAll(".react-flow__node"))
      const shown = nodes.some((n) => n.style.visibility !== "hidden")
      return shown ? { at: g.performance.now(), rendered: nodes.length } : null
    },
    undefined,
    { polling: "raf", timeout: 60_000 }
  )
  const { at, rendered } = (await handle.jsonValue())!
  await page.waitForTimeout(1000)
  const settled = await page.locator(".react-flow__node").count()
  return { openMs: Math.round(at), rendered, settled }
}

/** Runs `action` while counting animation frames. */
async function frames(page: Page, action: () => Promise<void>) {
  await page.evaluate(() => {
    const w = globalThis as unknown as {
      __frames: number[]
      __measuring: boolean
      requestAnimationFrame(f: (t: number) => void): number
    }
    w.__frames = []
    w.__measuring = true
    const loop = (t: number) => {
      w.__frames.push(t)
      if (w.__measuring) w.requestAnimationFrame(loop)
    }
    w.requestAnimationFrame(loop)
  })
  await action()
  const times = await page.evaluate(() => {
    const w = globalThis as unknown as {
      __frames: number[]
      __measuring: boolean
    }
    w.__measuring = false
    return w.__frames
  })
  const gaps = times.slice(1).map((t, i) => t - times[i])
  const sorted = [...gaps].sort((a, b) => a - b)
  const seconds = (times.at(-1)! - times[0]) / 1000
  return {
    fps: Math.round((gaps.length / seconds) * 10) / 10,
    p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
    over33: gaps.filter((g) => g > 33.4).length,
    frames: gaps.length,
    max: Math.round(sorted.at(-1) ?? 0),
  }
}

const tick = (page: Page) => page.waitForTimeout(16)

/** Middle of the canvas pane, clear of the panels. */
async function centre(page: Page) {
  const box = await page.locator(".canvas-editor").boundingBox()
  expect(box).not.toBeNull()
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
}

async function pan(page: Page) {
  const c = await centre(page)
  await page.mouse.move(c.x, c.y)
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(i < 30 ? 30 : -30, i < 30 ? 15 : -15)
    await tick(page)
  }
}

async function zoom(page: Page) {
  const c = await centre(page)
  await page.mouse.move(c.x, c.y)
  await page.keyboard.down("Control")
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, i < 20 ? -50 : 50)
    await tick(page)
  }
  await page.keyboard.up("Control")
}

async function setDiag(page: Page, flag: string) {
  await page.goto("/")
  await page.evaluate((f) => {
    if (f) localStorage.setItem("taskflow.debug.far", f)
    else localStorage.removeItem("taskflow.debug.far")
  }, flag)
}

/** ms of the frame in which the pane's data-diag becomes `to`. */
async function toggleCost(page: Page, to: string) {
  return page.evaluate(async (t) => {
    const g = globalThis as unknown as {
      document: {
        querySelector(s: string): { setAttribute(a: string, v: string): void }
      }
      performance: { now(): number }
      requestAnimationFrame(f: () => void): number
    }
    const raf = () => new Promise<void>((r) => g.requestAnimationFrame(r))
    await raf()
    const start = g.performance.now()
    g.document.querySelector(".canvas-editor").setAttribute("data-diag", t)
    await raf()
    await raf()
    return Math.round(g.performance.now() - start)
  }, to)
}

const VARIANTS: [number, string][] = [
  [2000, ""],
  [2000, "vis"],
  [2000, "cv"],
  [2000, "none"],
  [2000, "none noedges"],
  [2000, "nocull none"],
  [2000, "nocull none noedges"],
  [2000, "nocull none noedges svg"],
  [2000, "nocull none svg"],
  [2000, "svg"],
  [2000, ""],
  [500, ""],
  [500, "nocull none noedges svg"],
]

test("diag variants at 4x, whole canvas", async ({ browser }) => {
  const page = await newPage(browser, 4)
  for (const [size, flag] of VARIANTS) {
    await setDiag(page, flag)
    const o = await open(page, canvases[size].canvasId, "fit")
    const p = await frames(page, () => pan(page))
    await page.waitForTimeout(500)
    const z = await frames(page, () => zoom(page))
    console.log(
      `DIAG ${size} [${flag || "base"}] open ${o.openMs} nodes ${o.rendered}/${o.settled} pan ${JSON.stringify(p)} zoom ${JSON.stringify(z)}`
    )
  }
  // The cost of hiding and showing the nodes at once, on the base page.
  for (const size of [2000, 500]) {
    for (const nocull of ["", "nocull"]) {
      await setDiag(page, nocull)
      await open(page, canvases[size].canvasId, "fit")
      await page.waitForTimeout(500)
      const out: string[] = []
      for (const v of ["vis", "cv", "none"]) {
        const hide = await toggleCost(page, `${nocull} ${v}`)
        await page.waitForTimeout(300)
        const show = await toggleCost(page, nocull)
        await page.waitForTimeout(300)
        out.push(`${v} hide ${hide} show ${show}`)
      }
      console.log(
        `DIAG toggle ${size} [${nocull || "cull"}] ${out.join(" | ")}`
      )
    }
  }
  await page.context().close()
})
