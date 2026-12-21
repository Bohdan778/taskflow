import { expect, test, type Locator, type Page } from "@playwright/test"

import { api, snap, token, unique } from "./helpers.ts"

/** The canvas pane: React Flow's empty area, where clicks and keys go. */
async function paneBox(page: Page) {
  const box = await page.locator(".canvas-editor").boundingBox()
  expect(box).not.toBeNull()
  return box!
}

/** Middle of an element on screen. */
async function middle(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
}

test("creates a canvas through the form", async ({ page }, testInfo) => {
  const name = unique("E2E canvas", testInfo)
  await page.goto("/canvas")
  await expect(
    page.getByRole("heading", { name: "Canvas", exact: true })
  ).toBeVisible()
  await page.getByRole("button", { name: "New canvas", exact: true }).click()
  await page.getByLabel("Name").fill(name)
  await page.getByRole("button", { name: "Create canvas" }).click()
  await expect(page.getByText(`Created "${name}"`)).toBeVisible()
  await expect(
    page.getByRole("list", { name: "Canvases" }).getByText(name)
  ).toBeVisible()
  await snap(page, testInfo, "canvases")
})

test("a section, a Quick Create card and a line between them are saved", async ({
  page,
}, testInfo) => {
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E editor", testInfo) },
    token: await token(),
  })
  const title = unique("Quick task", testInfo)

  await page.goto(`/canvas/${canvas.id}`)
  const pane = await paneBox(page)
  // An empty spot to click when the canvas needs the keyboard focus: top
  // left, clear of the tool bar (middle left), the zoom buttons (bottom
  // right) and the panels at the top middle.
  const empty = { x: pane.x + 120, y: pane.y + 60 }

  // A section in the middle of the view: focus the canvas, Section tool (F),
  // Enter.
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("f")
  await page.keyboard.press("Enter")
  const section = page.getByRole("region", { name: "Section: Section" })
  await expect(section).toBeVisible()
  // The new section opens its name for editing; Enter keeps "Section".
  await page.keyboard.press("Enter")

  // Quick Create: a double click on the empty canvas above the section opens
  // the title field there; Enter makes the task and its card (112 px high,
  // centred on the click), clear of the section.
  const sectionBox = await section.boundingBox()
  expect(sectionBox).not.toBeNull()
  await page.mouse.dblclick(
    sectionBox!.x + sectionBox!.width / 2,
    sectionBox!.y - 120
  )
  await page.getByPlaceholder("Task title").fill(title)
  await page.keyboard.press("Enter")
  const card = page.getByRole("article", { name: title })
  await expect(card).toBeVisible()

  // Connector tool (C): drag from the section to the card.
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("c")
  const from = {
    x: sectionBox!.x + 40,
    y: sectionBox!.y + sectionBox!.height / 2,
  }
  const to = await middle(card)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
  await page.mouse.up()
  await expect(page.locator(".react-flow__edge")).toHaveCount(1)

  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await snap(page, testInfo, "canvas-editor")

  // All three came from the server, not only from the page's memory.
  await page.reload()
  await expect(
    page.getByRole("region", { name: "Section: Section" })
  ).toBeVisible()
  await expect(page.getByRole("article", { name: title })).toBeVisible()
  await expect(page.locator(".react-flow__edge")).toHaveCount(1)
})
