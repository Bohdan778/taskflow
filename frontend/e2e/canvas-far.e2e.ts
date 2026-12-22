import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { api, snap, token, unique } from "./helpers.ts"

/**
 * The canvas far out (#371, zoom-detail.ts): under 25 % a card is drawn as
 * its box and its project's colour, the rest of it hidden and painted on
 * its own (contain); a selected or focused card is drawn whole, with its
 * buttons and handles. jsdom applies no CSS, so this runs in Chromium.
 */
test("far out a card is its box, and whole when selected or focused", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const title = unique("Far card", testInfo)
  const project = await api<{ id: number }>("/projects", {
    body: { name: unique("Far project", testInfo), color: "#3b82f6" },
    token: auth,
  })
  const task = await api<{ id: number }>("/tasks", {
    body: { title, project_id: project.id },
    token: auth,
  })
  const next = await api<{ id: number }>("/tasks", {
    body: { title: `${title} next`, project_id: project.id },
    token: auth,
  })
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E far", testInfo) },
    token: auth,
  })
  await api(`/canvases/${canvas.id}/changes`, {
    body: {
      items: {
        create: [
          {
            kind: "task",
            client_id: randomUUID(),
            task_id: task.id,
            x: 0,
            y: 0,
            width: 260,
            height: 112,
            z: 0,
          },
          {
            kind: "task",
            client_id: randomUUID(),
            task_id: next.id,
            x: 400,
            y: 0,
            width: 260,
            height: 112,
            z: 0,
          },
        ],
      },
    },
    token: auth,
  })

  // Opened where it was left: 20 %, the card a little in from the corner.
  await page.goto("/")
  await page.evaluate((id) => {
    const g = globalThis as unknown as {
      localStorage: { setItem(k: string, v: string): void }
    }
    g.localStorage.setItem(
      `taskflow.canvas-viewport.${id}`,
      JSON.stringify({ x: 240, y: 200, zoom: 0.2 })
    )
  }, canvas.id)
  await page.goto(`/canvas/${canvas.id}`)
  const pane = page.locator(".canvas-editor")
  await expect(pane).toHaveAttribute("data-detail", "farthest")

  const node = page.locator(".react-flow__node-task").filter({
    has: page.getByText(title, { exact: true }),
  })
  const nextNode = page.locator(".react-flow__node-task").filter({
    has: page.getByText(`${title} next`, { exact: true }),
  })
  const box = node.locator("article")
  const body = node.locator(".canvas-card-body")
  await expect(box).toBeVisible()
  await expect(body).toBeHidden()
  await expect(node).toHaveCSS("contain", "content")
  // Hidden, not gone: the card keeps its size, and its name for screen
  // readers is on the item.
  await expect(node).toHaveAttribute("aria-label", title)
  const far = await box.boundingBox()
  expect(far!.height).toBeGreaterThan(10)

  // A click selects it: drawn whole, its own paint again (the ring and
  // the handles reach outside its box).
  await box.click()
  await expect(node).toHaveClass(/\bselected\b/)
  await expect(body).toBeVisible()
  await expect(
    node.getByRole("button", { name: `Done: ${title}` })
  ).toBeVisible()
  await expect(node.locator(".canvas-handle").first()).toBeVisible()
  await expect(node).toHaveCSS("contain", "none")
  await snap(page, testInfo, "canvas-far-selected")

  // A click on the empty canvas under the cards: nothing selected, its box
  // again.
  await page.mouse.click(far!.x + far!.width / 2, far!.y + far!.height + 120)
  await expect(node).not.toHaveClass(/\bselected\b/)
  await expect(body).toBeHidden()

  // Tab from the canvas reaches the card, drawn whole while focused.
  await pane.focus()
  await page.keyboard.press("Tab")
  await expect(node).toBeFocused()
  await expect(body).toBeVisible()
  await expect(node).toHaveCSS("contain", "none")
  await snap(page, testInfo, "canvas-far-focused")

  // Shift+Tab from the next card goes back to this card's last button,
  // hidden until the card has the focus in it.
  for (let i = 0; i < 6; i++) {
    const at = await page.locator(":focus").getAttribute("aria-label")
    if (at === `${title} next`) break
    await page.keyboard.press("Tab")
  }
  await expect(nextNode).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(
    node.getByRole("button", { name: `Open details: ${title}` })
  ).toBeFocused()

  // The Connector tool shows every item's handles: no item clips them.
  await pane.focus()
  await page.keyboard.press("c")
  await expect(pane).toHaveClass(/\bcanvas-connecting\b/)
  await expect(nextNode).toHaveCSS("contain", "none")
  await expect(nextNode.locator(".canvas-handle").first()).toBeVisible()
})
