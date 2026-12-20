/**
 * SPIKE #213 (never merged into main): measures /canvas-spike in real
 * Chrome and checks the drags that jsdom cannot.
 *
 * For 500 and 2000 cards, with and without onlyRenderVisibleElements, at
 * full CPU speed and at 4x slowdown (a stand-in for an ordinary laptop):
 * - open: ms from navigation until React Flow is ready with cards shown;
 * - pan (Space + drag), zoom (wheel) and drag of one card: frames per
 *   second, the 95th percentile frame time and frames over 33 ms.
 * Then, at 500 cards: a card dragged into the project section (the section
 * lights up, the card becomes its child), a panel task dropped by HTML5
 * drag into the inner section, and screenshots in light and dark themes.
 *
 * Usage: node scripts/spike/canvas-perf.mjs <base url> <output dir>
 * Needs playwright-core and Google Chrome (CI: ubuntu-latest has both after
 * `npm i --no-save playwright-core`).
 */
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { chromium } from "playwright-core"

const base = process.argv[2] ?? "http://127.0.0.1:4173"
const out = process.argv[3] ?? "spike-results"
mkdirSync(out, { recursive: true })

const VIEWPORT = { width: 1440, height: 900 }
const browser = await chromium.launch({ channel: "chrome" })

async function openCanvas(page, query) {
  await page.goto(`${base}/canvas-spike?${query}`)
  await page.waitForFunction(
    () =>
      window.__canvasSpikeReady &&
      document.querySelectorAll(".react-flow__node-task").length > 0
  )
  return Math.round(await page.evaluate(() => performance.now()))
}

/** Runs action while counting animation frames; returns frame stats. */
async function frames(page, action) {
  await page.evaluate(() => {
    window.__frames = []
    window.__measuring = true
    const loop = (t) => {
      window.__frames.push(t)
      if (window.__measuring) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
  await action()
  const times = await page.evaluate(() => {
    window.__measuring = false
    return window.__frames
  })
  const gaps = times.slice(1).map((t, i) => t - times[i])
  const sorted = [...gaps].sort((a, b) => a - b)
  const seconds = (times.at(-1) - times[0]) / 1000
  return {
    fps: Math.round((gaps.length / seconds) * 10) / 10,
    p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
    over33: gaps.filter((g) => g > 33.4).length,
    frames: gaps.length,
  }
}

const pause = (page) => page.waitForTimeout(16)

async function pan(page) {
  await page.mouse.move(900, 450)
  await page.keyboard.down("Space")
  await page.mouse.down()
  for (let i = 0; i < 120; i++) {
    await page.mouse.move(900 - i * 6, 450 - i * 2)
    await pause(page)
  }
  await page.mouse.up()
  await page.keyboard.up("Space")
}

async function zoom(page) {
  await page.mouse.move(900, 450)
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(0, i < 30 ? 80 : -80)
    await pause(page)
  }
}

async function dragCard(page) {
  const box = await page
    .locator('.react-flow__node-task[data-id="task-3"]')
    .boundingBox()
  await page.mouse.move(box.x + 60, box.y + 40)
  await page.mouse.down()
  for (let i = 0; i < 90; i++) {
    await page.mouse.move(box.x + 60 + i * 3, box.y + 40 + i * 2)
    await pause(page)
  }
  await page.mouse.up()
}

const runs = []
for (const n of [500, 2000]) {
  for (const visible of [false, true]) {
    for (const cpu of [1, 4]) {
      const context = await browser.newContext({ viewport: VIEWPORT })
      const page = await context.newPage()
      const cdp = await context.newCDPSession(page)
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu })
      const openMs = await openCanvas(
        page,
        `n=${n}${visible ? "&visible=1" : ""}`
      )
      const run = {
        n,
        visible,
        cpu,
        openMs,
        pan: await frames(page, () => pan(page)),
        // Space + drag must move the view, not the cards under the mouse.
        panMovedView: await page.evaluate(
          () => window.__canvasSpikeFlow.getViewport().x !== 24
        ),
        zoom: await frames(page, () => zoom(page)),
      }
      // Pan and zoom moved the view; show the grid's first cards, task-3
      // in the middle of the screen.
      await page.evaluate(() =>
        window.__canvasSpikeFlow.setViewport({ x: -900, y: 24, zoom: 1 })
      )
      await page.waitForTimeout(100)
      run.drag = await frames(page, () => dragCard(page))
      runs.push(run)
      console.log(JSON.stringify(run))
      writeFileSync(join(out, "runs.json"), JSON.stringify(runs, null, 2))
      await context.close()
    }
  }
}

/** The checks of what jsdom cannot do, with screenshots, at 500 cards. */
const checks = {}
for (const colorScheme of ["light", "dark"]) {
  const context = await browser.newContext({ viewport: VIEWPORT, colorScheme })
  const page = await context.newPage()
  await openCanvas(page, "n=500")
  await page.screenshot({ path: join(out, `canvas-500-${colorScheme}.png`) })
  if (colorScheme === "light") {
    // A card from the grid into the project section, past its inner section.
    const card = await page
      .locator('.react-flow__node-task[data-id="task-1"]')
      .boundingBox()
    const section = await page
      .locator('.react-flow__node-section[data-id="section-project"]')
      .boundingBox()
    await page.mouse.move(card.x + 40, card.y + 30)
    await page.mouse.down()
    const target = { x: section.x + 700, y: section.y + 150 }
    for (let i = 1; i <= 30; i++) {
      await page.mouse.move(
        card.x + 40 + ((target.x - card.x - 40) * i) / 30,
        card.y + 30 + ((target.y - card.y - 30) * i) / 30
      )
      await pause(page)
    }
    checks.highlightWhileOver = await page
      .locator("[data-drop-target]")
      .getAttribute("aria-label")
      .catch(() => null)
    await page.screenshot({ path: join(out, "drag-into-section.png") })
    await page.mouse.up()
    checks.cardParentAfterDrop = await page.evaluate(
      () => window.__canvasSpikeFlow.getNode("task-1")?.parentId ?? null
    )
    checks.highlightAfterDrop = await page.locator("[data-drop-target]").count()

    // A panel task by HTML5 drag into the inner section.
    const inner = await page
      .locator('.react-flow__node-section[data-id="section-inner"]')
      .boundingBox()
    await page.dragAndDrop(
      'aside li:has-text("Write the canvas spike report")',
      ".react-flow",
      {
        targetPosition: {
          x: inner.x - 256 + inner.width / 2,
          y: inner.y + inner.height / 2,
        },
      }
    )
    checks.panelDropParent = await page.evaluate(
      () => window.__canvasSpikeFlow.getNode("panel-1")?.parentId ?? "not added"
    )
    await page.screenshot({ path: join(out, "after-drops.png") })
  }
  await context.close()
}
{
  const context = await browser.newContext({ viewport: VIEWPORT })
  const page = await context.newPage()
  await openCanvas(page, "n=2000")
  await page.evaluate(() => window.__canvasSpikeFlow.fitView())
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, "canvas-2000-fit.png") })
  await context.close()
}
await browser.close()

// The artifact's storage may be out of reach for whoever reads the run, so
// the screenshots also go to the log as small JPEGs in base64.
if (process.env.PRINT_SHOTS) {
  const shots = await chromium.launch({ channel: "chrome" })
  const page = await shots.newPage({ viewport: VIEWPORT })
  for (const file of readdirSync(out).filter((f) => f.endsWith(".png"))) {
    const png = readFileSync(join(out, file)).toString("base64")
    await page.setContent(
      `<img src="data:image/png;base64,${png}" style="width:960px;display:block">`
    )
    const jpeg = await page
      .locator("img")
      .screenshot({ type: "jpeg", quality: 60 })
    console.log(`SHOT ${file} ${jpeg.toString("base64")}`)
  }
  await shots.close()
}

writeFileSync(
  join(out, "results.json"),
  JSON.stringify({ runs, checks }, null, 2)
)
const row = (r) =>
  `| ${r.n} | ${r.visible ? "yes" : "no"} | ${r.cpu}x | ${r.openMs} | ` +
  ["pan", "zoom", "drag"]
    .map((k) => `${r[k].fps} / ${r[k].p95} / ${r[k].over33}`)
    .join(" | ") +
  " |"
const summary = [
  "## Canvas spike #213: Chrome measurements",
  "",
  "fps / p95 frame ms / frames over 33 ms",
  "",
  "| cards | only visible | CPU slowdown | open ms | pan | zoom | drag card |",
  "|---|---|---|---|---|---|---|",
  ...runs.map(row),
  "",
  "Checks: `" + JSON.stringify(checks) + "`",
  "",
].join("\n")
writeFileSync(join(out, "summary.md"), summary)
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
}
console.log(summary)
