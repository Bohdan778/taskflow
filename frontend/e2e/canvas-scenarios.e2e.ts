import { expect, test, type Locator, type Page } from "@playwright/test"

import { api, logShot, snap, token, unique } from "./helpers.ts"

/**
 * The ten user scenarios of the spec (docs/canvas/spec.md, section 3),
 * walked through in order on one canvas, as a person would, with a
 * screenshot after each in the light and the dark theme (#228). The other
 * canvas scenarios check each tool in depth; this one checks that they
 * work together, from an empty canvas to one opened again the next day.
 */

/** The canvas pane: React Flow's empty area, where clicks and keys go. */
async function paneBox(page: Page) {
  const box = await page.locator(".canvas-editor").boundingBox()
  expect(box).not.toBeNull()
  return box!
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!
}

/** Moves the view by the wheel (the canvas pans on scroll), so the middle
 * of the view is empty for the next item. */
async function panBy(page: Page, dx: number, dy: number) {
  const pane = await paneBox(page)
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2)
  await page.mouse.wheel(dx, dy)
  await page.waitForTimeout(100)
}

/** A drag in small steps, so React Flow sees the move start and the
 * section under the pointer lights up. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 20
) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps
    )
  }
}

type Task = {
  id: number
  title: string
  project_id: number | null
  status: string
}

/** The test user's task with this title, as the API has it now. */
async function taskByTitle(auth: string, title: string) {
  const tasks = await api<Task[]>("/tasks", { token: auth })
  return tasks.find((t) => t.title === title) ?? null
}

/**
 * A point on screen inside `section`, under its header, with no other item
 * within `margin` px of it: where a double click lands on the section
 * itself, not on a card in it.
 */
async function freePointIn(page: Page, section: Locator, margin = 24) {
  const box = await boxOf(section)
  const others = await page.evaluate(() => {
    const g = globalThis as unknown as {
      document: {
        querySelectorAll(s: string): ArrayLike<{
          getBoundingClientRect(): {
            x: number
            y: number
            width: number
            height: number
          }
        }>
      }
    }
    return Array.from(
      g.document.querySelectorAll(
        ".react-flow__node:not(.react-flow__node-section)"
      )
    ).map((n) => {
      const r = n.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
  })
  const clear = (x: number, y: number) =>
    others.every(
      (r) =>
        x < r.x - margin ||
        x > r.x + r.width + margin ||
        y < r.y - margin ||
        y > r.y + r.height + margin
    )
  for (let fy = 0.25; fy <= 0.9; fy += 0.05) {
    for (let fx = 0.1; fx <= 0.9; fx += 0.05) {
      const x = box.x + box.width * fx
      const y = box.y + box.height * fy
      if (clear(x, y)) return { x, y }
    }
  }
  throw new Error("no free spot in the section")
}

test("scenarios 1 to 10 of the spec on one canvas", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000)
  const auth = await token()
  const tag = unique("", testInfo).trim()
  const canvasName = `Launch TaskFlow ${tag}`
  const authA = `auth: login form ${tag}`
  const authB = `auth: refresh tokens ${tag}`
  const backend = await api<{ id: number; name: string }>("/projects", {
    body: { name: `Backend ${tag}`, color: "#3b82f6" },
    token: auth,
  })
  const ideaTitle = `Rate limits idea ${tag}`
  const backendTasks: Task[] = await Promise.all(
    [`API errors ${tag}`, `Health check ${tag}`].map((title) =>
      api<Task>("/tasks", {
        body: { title, project_id: backend.id },
        token: auth,
      })
    )
  )
  const [taskA, taskB] = await Promise.all(
    [authA, authB].map((title) =>
      api<Task>("/tasks", { body: { title }, token: auth })
    )
  )
  const saved = page.getByText("Saved", { exact: true })
  const notice = page.getByRole("region", { name: "Notice" })

  // 1. A new canvas, and the empty canvas says how to start.
  await page.goto("/canvas")
  await page.getByRole("button", { name: "New canvas", exact: true }).click()
  await page.getByLabel("Name").fill(canvasName)
  await page.getByRole("button", { name: "Create canvas" }).click()
  await expect(page.getByRole("dialog")).toBeHidden()
  await page
    .getByRole("list", { name: "Canvases" })
    .getByText(canvasName)
    .click()
  await expect(page).toHaveURL(/\/canvas\/\d+$/)
  const canvasId = Number(new URL(page.url()).pathname.split("/").at(-1))
  await expect(page.getByText(/^This canvas is empty\./)).toBeVisible()
  await snap(page, testInfo, "scenario-01-empty-canvas")

  // 2. The Tasks panel: search "auth", one task dragged onto the canvas,
  // the other by its "Add to canvas" button.
  const panel = page.getByRole("complementary", { name: "Tasks" })
  if (!(await panel.isVisible())) {
    await page.getByRole("button", { name: "Tasks panel" }).click()
  }
  await panel.getByLabel("Search tasks").fill("auth")
  await expect(panel.getByText(authA)).toBeVisible()
  await expect(panel.getByText(authB)).toBeVisible()
  const pane = await paneBox(page)
  await panel.getByText(authA).dragTo(page.locator(".react-flow"), {
    targetPosition: { x: 260, y: 160 },
  })
  await expect(page.getByRole("article", { name: authA })).toBeVisible()
  await panel.getByRole("button", { name: `Add to canvas: ${authB}` }).click()
  await expect(page.getByRole("article", { name: authB })).toBeVisible()
  // Tasks on the canvas leave the panel.
  await expect(panel.getByText(authA)).toHaveCount(0)
  await expect(saved).toBeVisible()
  await snap(page, testInfo, "scenario-02-tasks-from-panel")

  // 3. The project Backend from the Projects tab: a section in its colour,
  // then "Add 2 open tasks" puts its open tasks in it.
  await panBy(page, 0, 700)
  await page.getByRole("tab", { name: "Projects" }).click()
  await page
    .getByRole("button", { name: `Add project section: ${backend.name}` })
    .click()
  const projectSection = page.getByRole("region", {
    name: `Project section: ${backend.name}`,
  })
  await expect(projectSection).toBeVisible()
  await notice.getByRole("button", { name: "Add 2 open tasks" }).click()
  for (const t of backendTasks) {
    await expect(page.getByRole("article", { name: t.title })).toBeVisible()
  }
  await expect(saved).toBeVisible()
  await snap(page, testInfo, "scenario-03-project-section")

  // 4. A section "Ideas" with a task in it (Quick Create there), and the
  // card dragged from it into Backend: the section shows "Move to
  // Backend" while the card is over it, the task moves to the project and
  // the notice offers Undo.
  await panBy(page, 0, 700)
  await page.mouse.click(pane.x + 120, pane.y + 60)
  await page.keyboard.press("f")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Ideas")
  await page.keyboard.press("Enter")
  const ideas = page.getByRole("region", { name: "Section: Ideas" })
  await expect(ideas).toBeVisible()
  const ideasBox = await boxOf(ideas)
  await page.mouse.dblclick(
    ideasBox.x + ideasBox.width / 2,
    ideasBox.y + ideasBox.height / 2 + 10
  )
  await page.getByPlaceholder("Task title").fill(ideaTitle)
  await page.keyboard.press("Enter")
  const ideaCard = page.getByRole("article", { name: ideaTitle })
  await expect(ideaCard).toBeVisible()
  await expect(saved).toBeVisible()
  // Made without a project: Ideas is not a project section.
  expect((await taskByTitle(auth, ideaTitle))?.project_id).toBeNull()
  // Both sections on screen: Fit to screen.
  await page.mouse.click(pane.x + 120, pane.y + 60)
  await page.keyboard.press("Shift+1")
  await page.waitForTimeout(400)
  const card = await boxOf(ideaCard)
  const target = await boxOf(projectSection)
  await drag(
    page,
    { x: card.x + card.width / 2, y: card.y + 12 },
    {
      x: target.x + target.width * 0.75,
      y: target.y + target.height * 0.7,
    }
  )
  await expect(
    projectSection.getByText(`Move to ${backend.name}`)
  ).toBeVisible()
  await logShot(page, `${testInfo.project.name}/scenario-04-while-dragging`)
  await page.mouse.up()
  await expect(notice).toContainText(`Moved “${ideaTitle}” to ${backend.name}`)
  await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible()
  await expect
    .poll(async () => (await taskByTitle(auth, ideaTitle))?.project_id)
    .toBe(backend.id)
  await expect(saved).toBeVisible()
  await snap(page, testInfo, "scenario-04-moved-to-project")

  // 5. A double click on a free spot of the project section, a title and
  // Enter: a new task in Backend, with its card there.
  const quick = `Write the deploy notes ${tag}`
  const spot = await freePointIn(page, projectSection)
  await page.mouse.dblclick(spot.x, spot.y)
  await page.getByPlaceholder("Task title").fill(quick)
  await page.keyboard.press("Enter")
  const quickCard = page.getByRole("article", { name: quick })
  await expect(quickCard).toBeVisible()
  await expect
    .poll(async () => (await taskByTitle(auth, quick))?.project_id)
    .toBe(backend.id)
  await expect(saved).toBeVisible()
  await snap(page, testInfo, "scenario-05-quick-create-in-project")

  // 6. A note, an arrow from it to the new card, then the note becomes a
  // task and keeps its arrow.
  const noteText = `Ask Artem about API limits ${tag}`
  await page.mouse.click(pane.x + 120, pane.y + 60)
  await page.keyboard.press("n")
  await page.mouse.click(pane.x + 200, pane.y + pane.height - 200)
  await expect(page.getByRole("textbox", { name: "Note text" })).toBeFocused()
  await page.keyboard.type(noteText)
  await page.keyboard.press("Escape")
  const note = page.getByRole("note")
  await expect(note).toContainText(noteText)
  const edgesBefore = await page.locator(".react-flow__edge").count()
  await page.mouse.click(pane.x + 120, pane.y + 60)
  await page.keyboard.press("c")
  const noteBox = await boxOf(note)
  const quickBox = await boxOf(quickCard)
  await drag(
    page,
    { x: noteBox.x + noteBox.width / 2, y: noteBox.y + noteBox.height / 2 },
    {
      x: quickBox.x + quickBox.width / 2,
      y: quickBox.y + quickBox.height / 2,
    },
    10
  )
  await page.mouse.up()
  await expect(page.locator(".react-flow__edge")).toHaveCount(edgesBefore + 1)
  await page.keyboard.press("Escape")
  await note.click()
  await page.getByRole("button", { name: "Convert to task" }).click()
  await expect(page.getByRole("note")).toHaveCount(0)
  await expect(page.getByRole("article", { name: noteText })).toBeVisible()
  await expect(page.locator(".react-flow__edge")).toHaveCount(edgesBefore + 1)
  await expect(saved).toBeVisible()
  await snap(page, testInfo, "scenario-06-note-arrow-task")

  // 7. The pencil: a loop around the project section's cards, and an arrow
  // to the next stage.
  await page.mouse.click(pane.x + 120, pane.y + 60)
  await page.keyboard.press("p")
  const around = await boxOf(projectSection)
  const cx = around.x + around.width / 2
  const cy = around.y + around.height / 2
  const rx = around.width / 2 + 16
  const ry = around.height / 2 + 16
  await page.mouse.move(cx + rx, cy)
  await page.mouse.down()
  for (let i = 1; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI
    await page.mouse.move(cx + rx * Math.cos(a), cy + ry * Math.sin(a))
  }
  await page.mouse.up()
  await page.mouse.move(cx + rx + 10, cy)
  await page.mouse.down()
  await page.mouse.move(cx + rx + 120, cy, { steps: 10 })
  await page.mouse.move(cx + rx + 100, cy - 14, { steps: 4 })
  await page.mouse.up()
  await expect(page.locator(".react-flow__node-drawing")).toHaveCount(2)
  await page.keyboard.press("Escape")
  await expect(saved).toBeVisible()
  await snap(page, testInfo, "scenario-07-pencil")

  // 8. A click on a card and Enter open the task's details, the same as in
  // Tasks; Done there shows on the card at once.
  const first = page.getByRole("article", { name: `API errors ${tag}` })
  await first.click()
  await page.keyboard.press("Enter")
  const details = page.getByRole("dialog", { name: `API errors ${tag}` })
  await expect(details).toBeVisible()
  await details.getByLabel("Status").selectOption({ label: "Done" })
  await details.getByRole("button", { name: "Save changes" }).click()
  await expect(details.getByText("Changes saved")).toBeVisible()
  await snap(page, testInfo, "scenario-08-details-done")
  // The card under the details (hidden from the accessibility tree while
  // they are open) shows the task done once they close.
  await details.getByRole("button", { name: "Close" }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(
    first.getByRole("button", { name: `Done: API errors ${tag}` })
  ).toHaveAttribute("aria-pressed", "true")
  await snap(page, testInfo, "scenario-08-card-done")

  // 9. A card taken off the canvas: the task stays in TaskFlow.
  const off = page.getByRole("article", { name: authB })
  await off.click()
  await page.keyboard.press("Delete")
  await expect(off).toHaveCount(0)
  await expect(saved).toBeVisible()
  expect((await api<Task>(`/tasks/${taskB.id}`, { token: auth })).status).toBe(
    "todo"
  )
  await snap(page, testInfo, "scenario-09-card-removed")

  // 10. Opened again: everything where it was left, the zoom and the view
  // included.
  await page.mouse.click(pane.x + 120, pane.y + 60)
  await page.getByRole("button", { name: "Zoom in" }).click()
  await page.waitForTimeout(600)
  const view = await page.locator(".react-flow__viewport").getAttribute("style")
  const count = await page.locator(".react-flow__node").count()
  await page.goto("/tasks")
  await page.goto(`/canvas/${canvasId}`)
  await expect(page.getByRole("article", { name: authA })).toBeVisible()
  await expect(page.locator(".react-flow__viewport")).toHaveAttribute(
    "style",
    view ?? ""
  )
  await expect(page.locator(".react-flow__node")).toHaveCount(count)
  await expect(page.getByRole("article", { name: noteText })).toBeVisible()
  expect(
    (await api<Task>(`/tasks/${taskA.id}`, { token: auth })).project_id
  ).toBeNull()
  await snap(page, testInfo, "scenario-10-opened-again")
})

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) {
    // A screenshot that fails too must not hide the test's own error.
    await logShot(page, `${testInfo.project.name}/failed`).catch(() => {})
  }
})
