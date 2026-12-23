import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test"

import { api, snap, token, unique } from "./helpers.ts"

/** The canvas pane: React Flow's empty area, where clicks and keys go. */
async function paneBox(page: Page) {
  const box = await page.locator(".canvas-editor").boundingBox()
  expect(box).not.toBeNull()
  return box!
}

/**
 * A point on a pencil stroke's line on screen, `share` of the way along
 * it: where a click or the eraser touches the line itself.
 */
async function onStroke(stroke: Locator, share: number) {
  return stroke.locator(".canvas-drawing-line").evaluate((line, share) => {
    const path = line as unknown as {
      getTotalLength(): number
      getPointAtLength(l: number): { x: number; y: number }
      ownerSVGElement: {
        getScreenCTM(): { a: number; d: number; e: number; f: number }
      }
    }
    const p = path.getPointAtLength(path.getTotalLength() * share)
    const m = path.ownerSVGElement.getScreenCTM()
    return { x: m.a * p.x + m.e, y: m.d * p.y + m.f }
  }, share)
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
  await expect(page.getByRole("dialog")).toBeHidden()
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

test("a note and a text are saved, and the note becomes a task", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E notes", testInfo) },
    token: auth,
  })
  const title = unique("Ask Artem about limits", testInfo)

  await page.goto(`/canvas/${canvas.id}`)
  const pane = await paneBox(page)
  const empty = { x: pane.x + 120, y: pane.y + 60 }
  const middleX = pane.x + pane.width / 2
  const middleY = pane.y + pane.height / 2

  // Note tool (N) and a click: the note opens for typing. Enter makes a new
  // line, Escape ends the edit and keeps the text.
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("n")
  await page.mouse.click(middleX - 200, middleY)
  const field = page.getByRole("textbox", { name: "Note text" })
  await expect(field).toBeFocused()
  await page.keyboard.type(title)
  await page.keyboard.press("Enter")
  await page.keyboard.type("Before Friday")
  await page.keyboard.press("Escape")
  const note = page.getByRole("note")
  await expect(note).toContainText("Before Friday")
  // Still selected: its color from the bar.
  await page.getByRole("combobox", { name: "Color" }).selectOption("Blue")
  await expect(note).toHaveAttribute("data-color", "blue")

  // Text tool (T): a caption, then size XL and bold from the bar.
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("t")
  await page.mouse.click(middleX + 150, middleY - 200)
  await expect(page.getByRole("textbox", { name: "Text" })).toBeFocused()
  await page.keyboard.type("Stage C")
  await page.keyboard.press("Escape")
  const caption = page.locator(".canvas-text", { hasText: "Stage C" })
  await expect(caption).toBeVisible()
  await page.getByRole("combobox", { name: "Size" }).selectOption("XL")
  await page.getByRole("button", { name: "Bold" }).click()
  await expect(caption).toHaveClass(/font-bold/)

  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await page.mouse.click(empty.x, empty.y)
  await snap(page, testInfo, "canvas-notes")
  // A new canvas opens at 100 %: the note's box on screen is its size.
  const shown = (await note.boundingBox())!

  // Saved on the server, with the size the words give: the note is wider
  // than the smallest one (160), the text taller than a line of size M.
  const saved = await api<{
    items: { kind: string; width: number; height: number; data: unknown }[]
  }>(`/canvases/${canvas.id}`, { token: auth })
  const savedNote = saved.items.find((i) => i.kind === "note")!
  const savedText = saved.items.find((i) => i.kind === "text")!
  expect(savedNote.data).toEqual({
    text: `${title}\nBefore Friday`,
    color: "blue",
  })
  expect(savedNote.width).toBeGreaterThan(160)
  expect(Math.abs(savedNote.width - shown.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(savedNote.height - shown.height)).toBeLessThanOrEqual(1)
  expect(savedText.data).toEqual({
    text: "Stage C",
    size: "xl",
    bold: true,
    color: "default",
  })
  expect(savedText.height).toBeGreaterThan(32)

  // After a reload, Convert to task: the card of the new task takes the
  // note's place.
  await page.reload()
  await page.getByRole("note").click()
  await page.getByRole("button", { name: "Convert to task" }).click()
  const card = page.getByRole("article", { name: title })
  await expect(card).toBeVisible()
  await expect(page.getByRole("note")).toHaveCount(0)
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await page.mouse.click(empty.x, empty.y)
  await snap(page, testInfo, "canvas-note-converted")

  await page.reload()
  await expect(page.getByRole("article", { name: title })).toBeVisible()
  await expect(page.getByRole("note")).toHaveCount(0)
})

test("shapes are drawn, styled, written in and resized", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E shapes", testInfo) },
    token: auth,
  })

  await page.goto(`/canvas/${canvas.id}`)
  const pane = await paneBox(page)
  const empty = { x: pane.x + 120, y: pane.y + 60 }
  const middleX = pane.x + pane.width / 2
  const middleY = pane.y + pane.height / 2

  // Shape tool (S): a drag draws a rectangle of that size (the canvas
  // opens at 100 %, so screen pixels are canvas units).
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("s")
  await page.mouse.move(middleX - 320, middleY - 60)
  await page.mouse.down()
  await page.mouse.move(middleX - 200, middleY, { steps: 4 })
  await page.mouse.move(middleX - 120, middleY + 40, { steps: 4 })
  await page.mouse.up()
  const rectangle = page.getByRole("group", { name: "Rectangle" })
  await expect(rectangle).toBeVisible()
  // Its text: Enter opens the field, Escape keeps the words.
  await rectangle.focus()
  await page.keyboard.press("Enter")
  const field = page.getByRole("textbox", { name: "Text of the rectangle" })
  await expect(field).toBeFocused()
  await page.keyboard.type("Plan")
  await page.keyboard.press("Escape")
  await expect(
    page.getByRole("group", { name: "Rectangle: Plan" })
  ).toBeVisible()

  // An ellipse picked over the canvas, a click puts one of 160 x 100; then
  // a diamond with no fill and a red border from the bar.
  await page.keyboard.press("s")
  await page.getByRole("radio", { name: "Ellipse" }).click()
  await page.mouse.click(middleX + 60, middleY - 120)
  await expect(page.getByRole("group", { name: "Ellipse" })).toBeVisible()
  await page.keyboard.press("s")
  await page.getByRole("radio", { name: "Rounded rectangle" }).click()
  await page.mouse.click(middleX + 60, middleY + 80)
  const rounded = page.getByRole("group", { name: "Rounded rectangle" })
  await expect(rounded).toBeVisible()
  await page.getByRole("combobox", { name: "Shape" }).selectOption("Diamond")
  await page.getByRole("combobox", { name: "Fill" }).selectOption("No fill")
  await page.getByRole("combobox", { name: "Border" }).selectOption("Red")
  const diamond = page.getByRole("group", { name: "Diamond" })
  await expect(diamond.locator(".canvas-shape")).toHaveAttribute(
    "data-border",
    "red"
  )

  // The corner handle of the selected diamond makes it bigger.
  const handle = page.locator(
    ".react-flow__resize-control.canvas-resize-handle"
  )
  const corner = await middle(handle)
  await page.mouse.move(corner.x, corner.y)
  await page.mouse.down()
  await page.mouse.move(corner.x + 30, corner.y + 20, { steps: 4 })
  await page.mouse.move(corner.x + 60, corner.y + 40, { steps: 4 })
  await page.mouse.up()

  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await page.mouse.click(empty.x, empty.y)
  await snap(page, testInfo, "canvas-shapes")

  const saved = await api<{
    items: { kind: string; width: number; height: number; data: unknown }[]
  }>(`/canvases/${canvas.id}`, { token: auth })
  const shapes = saved.items.filter((i) => i.kind === "shape")
  expect(shapes).toHaveLength(3)
  const byKind = new Map(
    shapes.map((s) => [(s.data as { shape: string }).shape, s])
  )
  const drawn = byKind.get("rectangle")!
  expect(drawn.data).toEqual({
    shape: "rectangle",
    fill: "blue",
    border: "default",
    text: "Plan",
  })
  expect(Math.abs(drawn.width - 200)).toBeLessThanOrEqual(1)
  expect(Math.abs(drawn.height - 100)).toBeLessThanOrEqual(1)
  expect(byKind.get("ellipse")).toMatchObject({ width: 160, height: 100 })
  const resized = byKind.get("diamond")!
  expect(resized.data).toEqual({
    shape: "diamond",
    fill: "none",
    border: "red",
    text: "",
  })
  expect(Math.abs(resized.width - 220)).toBeLessThanOrEqual(2)
  expect(Math.abs(resized.height - 140)).toBeLessThanOrEqual(2)

  await page.reload()
  await expect(
    page.getByRole("group", { name: "Rectangle: Plan" })
  ).toBeVisible()
  await expect(page.getByRole("group", { name: "Diamond" })).toBeVisible()
})

test("pencil strokes are drawn, restyled and erased whole", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E drawings", testInfo) },
    token: auth,
  })

  await page.goto(`/canvas/${canvas.id}`)
  const pane = await paneBox(page)
  const empty = { x: pane.x + 120, y: pane.y + 60 }
  const middleX = pane.x + pane.width / 2
  const middleY = pane.y + pane.height / 2

  // A shape the eraser must leave, under the strokes.
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("s")
  await page.mouse.click(middleX, middleY)
  await expect(page.getByRole("group", { name: "Rectangle" })).toBeVisible()
  await page.mouse.click(empty.x, empty.y)

  /** A wave from `x` to `x + 240` at `y`, drawn with the pen. */
  async function wave(x: number, y: number) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let i = 1; i <= 24; i++) {
      await page.mouse.move(x + i * 10, y + (i % 2 === 0 ? 0 : 16))
    }
    await page.mouse.up()
  }

  // Pen (P): a medium stroke in the default color, then a thick red one
  // across the rectangle; the pen stays on between them.
  // Each tool's layer is waited for: a press that comes before React has
  // swapped the layers would go to the old tool.
  await page.keyboard.press("p")
  await expect(page.getByTestId("pen-layer")).toBeVisible()
  // Where the canvas and its view stand when the pen goes down. The start
  // below is compared on screen, so either one moving between the press
  // and the read would move the line with it: before #356 the canvas, opened
  // empty, fitted its view to its items (the rectangle and this stroke) once
  // the stroke was in, and the start came out 112.5 px off now and then
  // (#369).
  const pressedOn = await paneBox(page)
  const pressedIn = await view(page)
  await wave(middleX - 300, middleY - 140)
  await expect(
    page.getByRole("group", { name: "Drawing, medium" })
  ).toHaveCount(1)
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  expect(await paneBox(page), "canvas box after the stroke").toEqual(pressedOn)
  expect(await view(page), "view after the stroke").toEqual(pressedIn)
  // The line lies where the pointer went: its start is where the press was.
  const start = await onStroke(
    page.getByRole("group", { name: "Drawing, medium" }),
    0
  )
  expect(Math.abs(start.x - (middleX - 300))).toBeLessThanOrEqual(1)
  expect(Math.abs(start.y - (middleY - 140))).toBeLessThanOrEqual(1)
  await page.getByRole("button", { name: "Thick" }).click()
  await page.getByRole("combobox", { name: "Pen color" }).selectOption("Red")
  await wave(middleX - 120, middleY)
  await expect(
    page.getByRole("group", { name: "Drawing, thick" })
  ).toBeVisible()
  // Shift: a straight line, medium and in the default color again.
  await page.getByRole("button", { name: "Medium" }).click()
  await page
    .getByRole("combobox", { name: "Pen color" })
    .selectOption("Default")
  await page.keyboard.down("Shift")
  await wave(middleX - 300, middleY + 160)
  await page.keyboard.up("Shift")
  await expect(page.getByRole("group", { name: /^Drawing/ })).toHaveCount(3)
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await snap(page, testInfo, "canvas-drawings")

  // Select: a click on the first stroke's line picks it; the bar makes it
  // thin and blue. (The tool button, not a key: the focus is still in the
  // pen's color list, where the editor takes no keys.)
  await page.getByRole("button", { name: "Select" }).click()
  await expect(page.getByTestId("pen-layer")).toHaveCount(0)
  // On the wave's line itself (the straight line is medium too).
  const onWave = await onStroke(
    page.getByRole("group", { name: "Drawing, medium" }).first(),
    0.2
  )
  await page.mouse.click(onWave.x, onWave.y)
  await expect(page.getByText("1 drawing selected")).toBeVisible()
  await page.getByRole("combobox", { name: "Thickness" }).selectOption("Thin")
  await page.getByRole("combobox", { name: "Color" }).selectOption("Blue")
  await expect(
    page.getByRole("group", { name: "Drawing, thin" }).getByTestId("drawing")
  ).toHaveAttribute("data-color", "blue")

  // Eraser (E): a drag down across the thick stroke over the rectangle
  // takes that stroke, whole, and leaves the rectangle and the others.
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("e")
  await expect(page.getByTestId("eraser-layer")).toBeVisible()
  const onThick = await onStroke(
    page.getByRole("group", { name: "Drawing, thick" }),
    0.4
  )
  await page.mouse.move(onThick.x, onThick.y - 60)
  await page.mouse.down()
  await page.mouse.move(onThick.x, onThick.y, { steps: 6 })
  await page.mouse.move(onThick.x + 2, onThick.y + 60, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByText("Erased a drawing.")).toBeAttached()
  await expect(page.getByRole("group", { name: "Drawing, thick" })).toHaveCount(
    0
  )
  await expect(page.getByRole("group", { name: "Rectangle" })).toBeVisible()
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.mouse.click(empty.x, empty.y)
  await snap(page, testInfo, "canvas-drawings-erased")

  const saved = await api<{
    items: { kind: string; width: number; height: number; data: unknown }[]
  }>(`/canvases/${canvas.id}`, { token: auth })
  expect(saved.items.filter((i) => i.kind === "shape")).toHaveLength(1)
  const drawings = saved.items
    .filter((i) => i.kind === "drawing")
    .map(
      (i) =>
        i as {
          width: number
          height: number
          data: { points: number[][]; size: string; color: string }
        }
    )
  expect(drawings.map((d) => [d.data.size, d.data.color]).sort()).toEqual([
    ["m", "default"],
    ["s", "blue"],
  ])
  const straight = drawings.find((d) => d.data.size === "m")!
  expect(straight.data.points).toHaveLength(2)
  for (const d of drawings) {
    for (const [x, y] of d.data.points) {
      expect(x).toBeLessThanOrEqual(d.width)
      expect(y).toBeLessThanOrEqual(d.height)
    }
  }

  await page.reload()
  await expect(page.getByRole("group", { name: /^Drawing/ })).toHaveCount(2)
})

test("items snap into line, and Duplicate, Undo, Redo, copy and paste work", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E undo", testInfo) },
    token: auth,
  })
  const shape = (text: string, x: number, y: number) => ({
    client_id: crypto.randomUUID(),
    kind: "shape",
    x,
    y,
    width: 160,
    height: 100,
    z: 1,
    data: { shape: "rectangle", text },
  })
  await api(`/canvases/${canvas.id}/changes`, {
    token: auth,
    body: { items: { create: [shape("A", 100, 100), shape("B", 400, 400)] } },
  })
  type Saved = { items: { kind: string; x: number; data: { text?: string } }[] }
  const saved = async () =>
    (await api<Saved>(`/canvases/${canvas.id}`, { token: auth })).items.filter(
      (i) => i.kind === "shape"
    )
  const xOf = async (text: string) =>
    (await saved()).find((i) => i.data.text === text)!.x

  // A script error on the page shows in the run's log.
  page.on("pageerror", (error) => console.log(`page error: ${error.message}`))
  await page.goto(`/canvas/${canvas.id}`)
  const a = page.getByRole("group", { name: "Rectangle: A" })
  const b = page.getByRole("group", { name: "Rectangle: B" })
  await expect(a).toBeVisible()
  await expect(b).toBeVisible()

  // Drag B left until its left edge is 4 px from A's: it snaps onto it, and
  // a guide shows what it lines up with while dragging.
  const boxA = (await a.boundingBox())!
  const zoom = boxA.width / 160
  /**
   * Presses on B and drags it until its left edge would lie at `x` on
   * screen. React Flow starts a drag only once the pointer has gone some
   * pixels and measures from there, so two small moves start it first and
   * the rest is aimed from where B is then.
   */
  const dragB = async (x: number, direction: -1 | 1) => {
    const box = (await b.boundingBox())!
    const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(pointer.x, pointer.y)
    await page.mouse.down()
    pointer.x += 3 * direction
    await page.mouse.move(pointer.x, pointer.y)
    pointer.x += 3 * direction
    await page.mouse.move(pointer.x, pointer.y)
    const now = (await b.boundingBox())!
    await page.mouse.move(pointer.x + (x - now.x), pointer.y, { steps: 8 })
  }
  await dragB(boxA.x + 4 * zoom, -1)
  await expect(page.locator(".canvas-guide").first()).toBeVisible()
  // B lies on A's left edge.
  expect(Math.round((await b.boundingBox())!.x - boxA.x)).toBe(0)
  await snap(page, testInfo, "canvas-snap-guide")
  await page.mouse.up()
  await expect(page.locator(".canvas-guide")).toHaveCount(0)
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await expect.poll(() => xOf("B")).toBe(100)

  // With Alt held, it goes exactly where it is dragged.
  await page.keyboard.down("Alt")
  await dragB(boxA.x + 4 * zoom, 1)
  await page.mouse.up()
  await page.keyboard.up("Alt")
  await expect.poll(async () => Math.round(await xOf("B"))).toBe(104)

  // Ctrl+Z puts it back on the line, Ctrl+Shift+Z moves it off again.
  await page.keyboard.press("Control+z")
  await expect.poll(() => xOf("B")).toBe(100)
  await page.keyboard.press("Control+Shift+z")
  await expect.poll(async () => Math.round(await xOf("B"))).toBe(104)

  // Ctrl+D duplicates A next to it; Delete takes the copy off, Ctrl+Z
  // brings it back.
  await a.click()
  await page.keyboard.press("Control+d")
  await expect(page.getByRole("group", { name: "Rectangle: A" })).toHaveCount(2)
  await page.keyboard.press("Delete")
  await expect(page.getByRole("group", { name: "Rectangle: A" })).toHaveCount(1)
  await page.keyboard.press("Control+z")
  await expect(page.getByRole("group", { name: "Rectangle: A" })).toHaveCount(2)
  await expect(page.getByRole("button", { name: "Redo" })).toBeEnabled()

  // Copy B and paste it: a copy a step further.
  await b.click()
  await page.keyboard.press("Control+c")
  await page.keyboard.press("Control+v")
  await expect(page.getByRole("group", { name: "Rectangle: B" })).toHaveCount(2)
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await snap(page, testInfo, "canvas-pasted")

  await page.reload()
  await expect(page.getByRole("group", { name: "Rectangle: A" })).toHaveCount(2)
  await expect(page.getByRole("group", { name: "Rectangle: B" })).toHaveCount(2)
  expect((await saved()).map((i) => i.data.text).toSorted()).toEqual([
    "A",
    "A",
    "B",
    "B",
  ])
})

test("the Outline, Tab in reading order and the arrows work without a mouse", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E outline", testInfo) },
    token: auth,
  })
  const plan = crypto.randomUUID()
  const shape = (text: string, x: number, y: number, parent?: string) => ({
    client_id: crypto.randomUUID(),
    kind: "shape",
    x,
    y,
    width: 160,
    height: 100,
    z: 1,
    data: { shape: "rectangle", text },
    ...(parent ? { parent_client_id: parent } : {}),
  })
  await api(`/canvases/${canvas.id}/changes`, {
    token: auth,
    body: {
      items: {
        create: [
          {
            client_id: plan,
            kind: "section",
            x: 0,
            y: 0,
            width: 600,
            height: 300,
            z: 0,
            data: { name: "Plan", collapsed: false },
          },
          shape("Inside", 40, 80, plan),
          // Far from the rest: out of view at 100 %.
          shape("Far", 4000, 2400),
        ],
      },
    },
  })
  type Saved = { items: { kind: string; width: number }[] }
  const sectionWidth = async () =>
    (await api<Saved>(`/canvases/${canvas.id}`, { token: auth })).items.find(
      (i) => i.kind === "section"
    )!.width

  page.on("pageerror", (error) => console.log(`page error: ${error.message}`))
  await page.goto(`/canvas/${canvas.id}`)
  const section = page.getByRole("group", { name: "Section: Plan" })
  const inside = page.getByRole("group", { name: "Rectangle: Inside" })
  const far = page.getByRole("group", { name: "Rectangle: Far" })
  await expect(inside).toBeVisible()
  // At 100 % the section and the far shape are not both in view.
  const editor = page.locator(".canvas-editor")
  await editor.focus()
  await page.keyboard.press("Control+0")
  await expect(page.getByRole("button", { name: /^Zoom 100%/ })).toBeVisible()

  // The Outline lists the section with its shape, then the far one; a
  // click brings the far one into view, selected and focused.
  await page.getByRole("button", { name: "Outline", exact: true }).click()
  const outline = page.getByRole("navigation", { name: "Canvas outline" })
  await expect(
    outline.getByRole("button", { name: "Section: Plan" })
  ).toBeVisible()
  await expect(outline.getByRole("button")).toHaveText([
    "Plan",
    "Inside",
    "Far",
  ])
  await outline.getByRole("button", { name: "Rectangle: Far" }).click()
  await expect(far).toBeFocused()
  await expect(far).toBeInViewport()
  await expect(page.getByText("1 shape selected")).toBeVisible()
  await snap(page, testInfo, "canvas-outline")

  // Tab from the canvas: the section first (it is brought into view),
  // then its own buttons, the shape in it, then the far shape.
  await page.keyboard.press("Escape")
  await editor.focus()
  await page.keyboard.press("Tab")
  await expect(section).toBeFocused()
  await expect(section).toBeInViewport()
  for (let i = 0; i < 4; i++) {
    const focused = await inside.evaluate((el) =>
      (el as unknown as { matches(s: string): boolean }).matches(":focus")
    )
    if (focused) break
    await page.keyboard.press("Tab")
  }
  await expect(inside).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(far).toBeFocused()
  await expect(far).toBeInViewport()
  // Shift+Tab goes back into the shape in the section.
  await page.keyboard.press("Shift+Tab")
  await expect
    .poll(() =>
      inside.evaluate((el) =>
        (el as unknown as { matches(s: string): boolean }).matches(
          ":focus-within"
        )
      )
    )
    .toBe(true)

  // With nothing selected, the arrows pan the view.
  await expect(page.getByText(/selected$/)).toHaveCount(0)
  const viewport = page.locator(".react-flow__viewport")
  const before = await viewport.getAttribute("style")
  await editor.focus()
  await page.keyboard.press("ArrowRight")
  await expect(viewport).not.toHaveAttribute("style", before ?? "")

  // A section's width set in its field, without dragging its corner.
  await outline.getByRole("button", { name: "Section: Plan" }).click()
  await expect(page.getByText("1 section selected")).toBeVisible()
  const width = page.getByRole("spinbutton", { name: "Width" })
  await width.fill("900")
  await width.press("Enter")
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await expect.poll(sectionWidth).toBe(900)

  // Zoomed in, the section is bigger than the view; Tab from it to its
  // Collapse button brings that button into view.
  await editor.focus()
  for (let i = 0; i < 9; i++) await page.keyboard.press("+")
  await expect(page.getByRole("button", { name: /^Zoom 400%/ })).toBeVisible()
  await page.keyboard.press("Tab")
  await expect(section).toBeFocused()
  await page.keyboard.press("Tab")
  const collapse = page.getByRole("button", {
    name: "Collapse section: Plan",
  })
  await expect(collapse).toBeFocused()
  await expect(collapse).toBeInViewport({ ratio: 1 })
})

/** A canvas with one task's card and a note on it, made through the API. */
async function canvasWithCard(prefix: string, testInfo: TestInfo) {
  const auth = await token()
  const title = unique(`${prefix} task`, testInfo)
  const created = await api<{ id: number }>("/tasks", {
    body: { title },
    token: auth,
  })
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique(prefix, testInfo) },
    token: auth,
  })
  await api(`/canvases/${canvas.id}/changes`, {
    token: auth,
    body: {
      items: {
        create: [
          {
            client_id: crypto.randomUUID(),
            kind: "task",
            task_id: created.id,
            x: 0,
            y: 0,
            width: 240,
            height: 112,
            z: 1,
          },
          {
            client_id: crypto.randomUUID(),
            kind: "note",
            x: 0,
            y: 160,
            width: 200,
            height: 120,
            z: 2,
            data: { text: "Phone note", color: "yellow" },
          },
        ],
      },
    },
  })
  return { auth, canvas, task: created, title }
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("the canvas is shown without editing; a task opens and is marked done", async ({
    page,
  }, testInfo) => {
    const { auth, canvas, task, title } = await canvasWithCard(
      "E2E phone",
      testInfo
    )
    await page.goto(`/canvas/${canvas.id}`)
    const card = page.getByRole("article", { name: title })
    await expect(card).toBeVisible()
    await expect(
      page.getByText("Editing is available on a larger screen", {
        exact: true,
      })
    ).toBeVisible()
    await expect(page.getByRole("toolbar", { name: "Tools" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Tasks panel" })).toHaveCount(
      0
    )
    await snap(page, testInfo, "canvas-phone")

    // A drag pans the view (one finger on a phone; the mouse here, as
    // Playwright has no touch drag) and moves no item.
    const viewport = page.locator(".react-flow__viewport")
    const before = await viewport.getAttribute("style")
    const pane = await paneBox(page)
    // Top left, clear of the zoom bar and the minimap at the bottom.
    const from = { x: pane.x + 60, y: pane.y + 60 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 80, from.y + 120, { steps: 8 })
    await page.mouse.up()
    await expect(viewport).not.toHaveAttribute("style", before ?? "")

    // A drag on the note pans too: the note stays where it was.
    const note = page.getByRole("group", { name: "Note: Phone note" })
    const noteBefore = await note.boundingBox()
    const viewBefore = await viewport.getAttribute("style")
    await page.mouse.move(noteBefore!.x + 20, noteBefore!.y + 20)
    await page.mouse.down()
    await page.mouse.move(noteBefore!.x + 80, noteBefore!.y + 60, { steps: 8 })
    await page.mouse.up()
    await expect(viewport).not.toHaveAttribute("style", viewBefore ?? "")
    await expect(page.getByText(/selected$/)).toHaveCount(0)

    // Zoom by its buttons: the percentage goes up.
    const zoom = page.getByRole("button", { name: /^Zoom \d+%/ })
    const percent = async () =>
      Number((await zoom.getAttribute("aria-label"))?.match(/(\d+)%/)?.[1])
    const zoomBefore = await percent()
    await page.getByRole("button", { name: "Zoom in" }).click()
    await expect.poll(percent).toBeGreaterThan(zoomBefore)

    // Done from the card's circle, as in Tasks.
    await card.getByRole("button", { name: `Done: ${title}` }).tap()
    await expect(
      card.getByRole("button", { name: `Done: ${title}` })
    ).toHaveAttribute("aria-pressed", "true")
    await expect
      .poll(
        async () =>
          (await api<{ status: string }>(`/tasks/${task.id}`, { token: auth }))
            .status
      )
      .toBe("done")

    // A tap on the card opens its task.
    await card.getByRole("heading", { name: title }).tap()
    await expect(page.getByRole("dialog", { name: title })).toBeVisible()
    await snap(page, testInfo, "canvas-phone-task")
    await page.getByRole("button", { name: "Close" }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)

    // Nothing on the canvas changed: the note keeps its place on the server.
    type Saved = { items: { kind: string; x: number; y: number }[] }
    const saved = await api<Saved>(`/canvases/${canvas.id}`, { token: auth })
    expect(saved.items.find((i) => i.kind === "note")).toMatchObject({
      x: 0,
      y: 160,
    })
  })
})

test.describe("on a tablet", () => {
  test.use({ viewport: { width: 900, height: 1000 } })

  test("the Tasks panel opens over the canvas and Esc closes it", async ({
    page,
  }, testInfo) => {
    const { canvas, title } = await canvasWithCard("E2E tablet", testInfo)
    await page.goto(`/canvas/${canvas.id}`)
    await expect(page.getByRole("article", { name: title })).toBeVisible()
    await expect(page.getByRole("toolbar", { name: "Tools" })).toBeVisible()
    await expect(
      page.getByText("Editing is available on a larger screen", {
        exact: true,
      })
    ).toHaveCount(0)
    const toggle = page.getByRole("button", { name: "Tasks panel" })
    await expect(toggle).toHaveAttribute("aria-pressed", "false")
    const pane = await paneBox(page)

    await toggle.click()
    const panel = page.getByRole("complementary", { name: "Tasks" })
    await expect(panel).toBeVisible()
    // Over the canvas: the canvas keeps its width, the panel lies on it.
    expect((await paneBox(page)).width).toBe(pane.width)
    const box = await panel.boundingBox()
    expect(box!.x).toBeLessThan(pane.x + 10)
    expect(box!.x + box!.width).toBeGreaterThan(pane.x)
    await snap(page, testInfo, "canvas-tablet-panel")

    await panel.getByRole("tab", { name: "Tasks" }).press("Escape")
    await expect(panel).toHaveCount(0)
    await expect(toggle).toBeFocused()
  })
})

/** The view's pan and zoom, read from React Flow's viewport transform. */
async function view(page: Page) {
  const style =
    (await page.locator(".react-flow__viewport").getAttribute("style")) ?? ""
  const found = style.match(
    /translate\((-?[\d.]+(?:e[-+]?\d+)?)px,\s*(-?[\d.]+(?:e[-+]?\d+)?)px\)\s*scale\((-?[\d.]+(?:e[-+]?\d+)?)\)/
  )
  expect(found, `viewport transform in "${style}"`).not.toBeNull()
  const [, x, y, zoom] = found!.map(Number)
  return { x, y, zoom }
}

test("the wheel and the middle button move the view under every tool", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E view under tools", testInfo) },
    token: auth,
  })
  // One item from the start: a canvas opened empty fits its view to the
  // first item drawn, which would move the view the steps below measure.
  await api(`/canvases/${canvas.id}/changes`, {
    token: auth,
    body: {
      items: {
        create: [
          {
            client_id: crypto.randomUUID(),
            kind: "shape",
            x: 0,
            y: 0,
            width: 160,
            height: 100,
            z: 1,
            data: { shape: "rectangle", text: "" },
          },
        ],
      },
    },
  })
  await page.goto(`/canvas/${canvas.id}`)
  await expect(page.getByRole("group", { name: "Rectangle" })).toBeVisible()
  const pane = await paneBox(page)
  const at = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 + 80 }
  const tools = page.getByRole("toolbar", { name: "Tools" })
  const layer = page.locator("[data-tool-layer]")

  const names = [
    "Section",
    "Shape",
    "Pen",
    "Eraser",
    "Connector",
    "Task",
    "Note",
    "Text",
  ]
  for (const [i, name] of names.entries()) {
    await tools.getByRole("button", { name, exact: true }).click()
    await expect(layer).toBeVisible()
    await page.mouse.move(at.x, at.y)

    // The wheel pans (the canvas pans on scroll).
    const start = await view(page)
    await page.mouse.wheel(0, 120)
    await expect
      .poll(async () => (await view(page)).y, { message: `${name}: wheel` })
      .not.toBe(start.y)
    expect((await view(page)).zoom).toBe(start.zoom)

    // Ctrl + wheel zooms, in and out by turns to stay inside the limits.
    const panned = await view(page)
    await page.keyboard.down("Control")
    await page.mouse.wheel(0, i % 2 === 0 ? -200 : 200)
    await page.keyboard.up("Control")
    await expect
      .poll(async () => (await view(page)).zoom, {
        message: `${name}: Ctrl + wheel`,
      })
      .not.toBe(panned.zoom)

    // The middle button drags the view and draws or places nothing.
    const zoomed = await view(page)
    await page.mouse.down({ button: "middle" })
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(at.x + step * 10, at.y + step * 5)
    }
    await page.mouse.up({ button: "middle" })
    const dragged = await view(page)
    expect(dragged.x - zoomed.x, `${name}: middle drag`).toBeCloseTo(80, 0)
    expect(dragged.y - zoomed.y, `${name}: middle drag`).toBeCloseTo(40, 0)
    await page.mouse.move(at.x, at.y)

    // The tool is still on.
    await expect(
      tools.getByRole("button", { name, exact: true })
    ).toHaveAttribute("aria-pressed", "true")
  }
  // Nothing drawn or placed: no Quick Create field or text being written,
  // and the canvas holds only the rectangle (what is panned out of view is
  // not drawn, so the server says).
  await expect(page.locator(".react-flow .nowheel")).toHaveCount(0)
  const kept = await api<{ items: { kind: string }[] }>(
    `/canvases/${canvas.id}`,
    { token: auth }
  )
  expect(kept.items.map((i) => i.kind)).toEqual(["shape"])

  // While the pen's stroke is being drawn the wheel moves nothing, so the
  // stroke ends up where it was drawn.
  await tools.getByRole("button", { name: "Pen", exact: true }).click()
  await expect(page.getByTestId("pen-layer")).toBeVisible()
  await page.mouse.move(at.x - 120, at.y)
  await page.mouse.down()
  const drawing = await view(page)
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(at.x - 120 + step * 20, at.y + (step % 2) * 12)
  }
  expect.soft(await view(page), "view after the pen's moves").toEqual(drawing)
  // Playwright's wheel does not wait for the page to handle it: count the
  // wheels that reach the layer and the pane, and let go only once the
  // layer has had this one.
  await page.evaluate(() => {
    type Target = {
      addEventListener(
        type: string,
        listener: () => void,
        options: object
      ): void
    }
    const win = globalThis as unknown as {
      document: { querySelector(selector: string): Target }
      wheels: { layer: number; pane: number }
    }
    const seen = { layer: 0, pane: 0 }
    win.wheels = seen
    win.document
      .querySelector("[data-tool-layer]")
      .addEventListener("wheel", () => seen.layer++, { capture: true })
    win.document
      .querySelector(".react-flow__pane")
      .addEventListener("wheel", () => seen.pane++, { capture: true })
  })
  const wheels = () =>
    page.evaluate(
      () =>
        (globalThis as unknown as { wheels: { layer: number; pane: number } })
          .wheels
    )
  await page.mouse.wheel(0, 120)
  await expect.poll(async () => (await wheels()).layer).toBe(1)
  expect((await wheels()).pane, "a wheel passed on mid-stroke").toBe(0)
  expect.soft(await view(page), "view after the wheel").toEqual(drawing)
  await page.mouse.up()
  await expect(page.getByRole("group", { name: /^Drawing/ })).toHaveCount(1)
  expect(await view(page), "view after the release").toEqual(drawing)
  // Nothing on the page got selected on the way (the tool's hint text).
  expect(
    await page.evaluate(() =>
      String(
        (
          globalThis as unknown as { getSelection(): { toString(): string } }
        ).getSelection()
      )
    )
  ).toBe("")
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  await snap(page, testInfo, "canvas-view-under-tools")
})

test("Space and the left button move the view under Select and the pen", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E Space pan", testInfo) },
    token: auth,
  })
  // One item from the start, as above: the first item drawn on an empty
  // canvas would move the view.
  await api(`/canvases/${canvas.id}/changes`, {
    token: auth,
    body: {
      items: {
        create: [
          {
            client_id: crypto.randomUUID(),
            kind: "shape",
            x: 0,
            y: 0,
            width: 160,
            height: 100,
            z: 1,
            data: { shape: "rectangle", text: "" },
          },
        ],
      },
    },
  })
  await page.goto(`/canvas/${canvas.id}`)
  const rectangle = page.getByRole("group", { name: "Rectangle" })
  await expect(rectangle).toBeVisible()
  const tools = page.getByRole("toolbar", { name: "Tools" })
  const hand = page.getByTestId("hand-layer")
  const minimap = page.getByRole("button", { name: "Minimap", exact: true })
  const scrollTop = () =>
    page.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { scrollingElement: { scrollTop: number } }
          }
        ).document.scrollingElement.scrollTop
    )

  // Where the focus is while Space is held: on the canvas (the usual
  // case, where the page must not scroll), and on a button whose press
  // would show (Space's release after a drag must not press it).
  const runs = [
    ["Select", "canvas"],
    ["Pen", "minimap button"],
  ] as const
  for (const [name, focus] of runs) {
    await tools.getByRole("button", { name, exact: true }).click()
    if (focus === "canvas") await page.locator(".canvas-editor").focus()
    else await minimap.focus()
    const minimapShown = await minimap.getAttribute("aria-pressed")
    const scrolled = await scrollTop()
    // The drag starts on the rectangle: with Select it would move it.
    const from = await middle(rectangle)
    await page.mouse.move(from.x, from.y)
    const start = await view(page)

    await page.keyboard.down("Space")
    await expect(hand).toBeVisible()
    await expect(hand, `${name}: Space held`).toHaveCSS("cursor", "grab")
    await page.mouse.down()
    await expect(hand, `${name}: dragging`).toHaveCSS("cursor", "grabbing")
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(from.x + step * 10, from.y + step * 5)
    }
    await page.mouse.up()
    await expect(hand, `${name}: let go`).toHaveCSS("cursor", "grab")
    await page.keyboard.up("Space")
    await expect(hand).toHaveCount(0)

    const moved = await view(page)
    expect(moved.x - start.x, `${name}: Space drag`).toBeCloseTo(80, 0)
    expect(moved.y - start.y, `${name}: Space drag`).toBeCloseTo(40, 0)
    expect(moved.zoom).toBe(start.zoom)
    // The rectangle went with the view, not on its own.
    const to = await middle(rectangle)
    expect(to.x - from.x, `${name}: rectangle`).toBeCloseTo(80, 0)
    expect(to.y - from.y, `${name}: rectangle`).toBeCloseTo(40, 0)
    // The tool is the same, the focused button was not pressed, the page
    // did not scroll, and nothing got selected or drawn.
    await expect(
      tools.getByRole("button", { name, exact: true })
    ).toHaveAttribute("aria-pressed", "true")
    await expect(minimap).toHaveAttribute("aria-pressed", minimapShown!)
    expect(await scrollTop(), `${name}: page scroll`).toBe(scrolled)
    await expect(page.getByText(/selected$/)).toHaveCount(0)
    await expect(page.getByRole("group", { name: /^Drawing/ })).toHaveCount(0)
  }

  // Space let go mid-drag with the pen: the view stops following the
  // pointer, and the rest of the press draws nothing.
  const from = await middle(rectangle)
  await page.mouse.move(from.x, from.y)
  const start = await view(page)
  await page.keyboard.down("Space")
  await expect(hand).toBeVisible()
  await page.mouse.down()
  for (let step = 1; step <= 4; step++) {
    await page.mouse.move(from.x + step * 10, from.y)
  }
  await page.keyboard.up("Space")
  await expect(hand).toHaveCount(0)
  for (let step = 5; step <= 8; step++) {
    await page.mouse.move(from.x + step * 10, from.y + step * 5)
  }
  await page.mouse.up()
  const moved = await view(page)
  expect(moved.x - start.x, "pen: Space let go mid-drag").toBeCloseTo(40, 0)
  expect(moved.y - start.y, "pen: Space let go mid-drag").toBeCloseTo(0, 0)
  await expect(
    tools.getByRole("button", { name: "Pen", exact: true })
  ).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("group", { name: /^Drawing/ })).toHaveCount(0)

  // The server has only the rectangle, where it was, once nothing waits
  // to be saved.
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  const kept = await api<{ items: { kind: string; x: number; y: number }[] }>(
    `/canvases/${canvas.id}`,
    { token: auth }
  )
  expect(kept.items.map((i) => [i.kind, i.x, i.y])).toEqual([["shape", 0, 0]])

  // The hand, for the screenshots in both themes.
  await page.keyboard.down("Space")
  await expect(hand).toBeVisible()
  await snap(page, testInfo, "canvas-space-pan")
  await page.keyboard.up("Space")
})

test("a canvas opened empty keeps its view when the first item is drawn", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E first item", testInfo) },
    token: auth,
  })
  await page.goto(`/canvas/${canvas.id}`)
  const pane = await paneBox(page)
  const at = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 + 80 }
  await page.mouse.move(at.x, at.y)
  // Moved away from where it opened, then a stroke with the pen.
  const opened = await view(page)
  await page.mouse.wheel(0, 200)
  await expect.poll(async () => (await view(page)).y).not.toBe(opened.y)
  // The pan has settled (React Flow ends it 150 ms after the last turn).
  await page.waitForTimeout(300)
  const moved = await view(page)
  await page
    .getByRole("toolbar", { name: "Tools" })
    .getByRole("button", { name: "Pen", exact: true })
    .click()
  await expect(page.getByTestId("pen-layer")).toBeVisible()
  await page.mouse.move(at.x - 100, at.y)
  await page.mouse.down()
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(at.x - 100 + step * 20, at.y + (step % 2) * 12)
  }
  await page.mouse.up()
  await expect(page.getByRole("group", { name: /^Drawing/ })).toHaveCount(1)
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()
  // A fit would come once the new item is measured: give it a moment.
  await page.waitForTimeout(500)
  expect(await view(page)).toEqual(moved)
})

test("a line moves to the facing sides while an item is dragged around (#410)", async ({
  page,
}, testInfo) => {
  const auth = await token()
  const title = unique("Hero copy", testInfo)
  const task = await api<{ id: number }>("/tasks", {
    body: { title },
    token: auth,
  })
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name: unique("E2E line sides", testInfo) },
    token: auth,
  })
  const card = crypto.randomUUID()
  const box = crypto.randomUUID()
  await api(`/canvases/${canvas.id}/changes`, {
    token: auth,
    body: {
      items: {
        create: [
          {
            client_id: card,
            kind: "task",
            task_id: task.id,
            x: 300,
            y: 200,
            width: 260,
            height: 112,
            z: 1,
          },
          {
            client_id: box,
            kind: "shape",
            x: -200,
            y: 200,
            width: 200,
            height: 112,
            z: 1,
            data: { shape: "rectangle", text: "Box" },
          },
        ],
      },
      // Started from the box's right handle: that side is picked and kept
      // in the data.
      connectors: {
        create: [
          {
            client_id: crypto.randomUUID(),
            source_client_id: box,
            target_client_id: card,
            data: { arrows: "end", source_side: "right" },
          },
        ],
      },
    },
  })
  page.on("pageerror", (error) => console.log(`page error: ${error.message}`))
  await page.goto(`/canvas/${canvas.id}`)
  // A view at half size with the card's middle (430, 256 on the canvas) in
  // the middle of the pane, so the box can be dragged to each side of it
  // and stays clear of the pane's edges, where React Flow pans the view.
  const pane = await paneBox(page)
  // The first open fits the items: let that end first, so it does not
  // store its own view over this one.
  await expect(
    page.getByRole("group", { name: "Rectangle: Box" })
  ).toBeVisible()
  await page.waitForTimeout(500)
  await page.evaluate(
    ({ id, view }) =>
      localStorage.setItem(
        `taskflow.canvas-viewport.${id}`,
        JSON.stringify(view)
      ),
    {
      id: canvas.id,
      view: { x: pane.width / 2 - 215, y: pane.height / 2 - 128, zoom: 0.5 },
    }
  )
  await page.reload()
  const cardNode = page.getByRole("article", { name: title })
  const boxNode = page.getByRole("group", { name: "Rectangle: Box" })
  await expect(cardNode).toBeVisible()
  await expect(boxNode).toBeVisible()
  // The view is the one set above: the card's middle is the pane's.
  const centre = await middle(cardNode)
  expect(Math.abs(centre.x - (pane.x + pane.width / 2))).toBeLessThan(40)
  const line = page.locator(".react-flow__edge .canvas-connector")
  await expect(line).toHaveCount(1)
  const sides = async () => [
    await line.getAttribute("data-source-side"),
    await line.getAttribute("data-target-side"),
  ]

  // The box left of the card: the picked right side faces it.
  await expect.poll(sides).toEqual(["right", "left"])

  /**
   * Drags the box until its middle lies `dx`, `dy` screen pixels from the
   * card's, with Alt so it does not snap, and checks the line's sides
   * while the box is still held: the line follows during the drag, not
   * only on the drop.
   */
  const dragBox = async (dx: number, dy: number, expected: string[]) => {
    const pointer = await middle(boxNode)
    await page.keyboard.down("Alt")
    await page.mouse.move(pointer.x, pointer.y)
    await page.mouse.down()
    pointer.x += 3
    await page.mouse.move(pointer.x, pointer.y)
    pointer.x += 3
    await page.mouse.move(pointer.x, pointer.y)
    const now = await middle(boxNode)
    const goal = await middle(cardNode)
    // The box ends well inside the pane: near an edge the view would pan.
    const at = { x: goal.x + dx, y: goal.y + dy }
    expect(at.x - 100).toBeGreaterThan(pane.x + 40)
    expect(at.x + 100).toBeLessThan(pane.x + pane.width - 40)
    expect(at.y - 60).toBeGreaterThan(pane.y + 40)
    expect(at.y + 60).toBeLessThan(pane.y + pane.height - 40)
    await page.mouse.move(
      pointer.x + (goal.x + dx - now.x),
      pointer.y + (goal.y + dy - now.y),
      { steps: 12 }
    )
    await expect.poll(sides).toEqual(expected)
    await page.mouse.up()
    await page.keyboard.up("Alt")
    await expect.poll(sides).toEqual(expected)
  }

  // Above the card: the box's right side no longer faces it, so the line
  // goes from the box's bottom to the card's top.
  await dragBox(0, -150, ["bottom", "top"])
  // Right of the card, where the picked side made a hook (#410): the box's
  // left side meets the card's right one.
  await dragBox(200, 0, ["left", "right"])
  await snap(page, testInfo, "canvas-line-sides")
  // Below it.
  await dragBox(0, 170, ["top", "bottom"])
  // Back on the left, the picked right side holds again.
  await dragBox(-200, 0, ["right", "left"])

  // The box's last place is saved (its middle 400 canvas px left of the
  // card's: x = 430 - 400 - 100), and the line's data still has the side
  // that was picked.
  type Saved = {
    items: { client_id: string; x: number }[]
    connectors: { data: { source_side: string | null } }[]
  }
  const saved = () => api<Saved>(`/canvases/${canvas.id}`, { token: auth })
  await expect
    .poll(async () => {
      const x = (await saved()).items.find((i) => i.client_id === box)!.x
      return Math.abs(x - -70) < 16
    })
    .toBe(true)
  expect((await saved()).connectors[0].data.source_side).toBe("right")
  // After a reload the line meets the same sides.
  await page.reload()
  await expect(line).toHaveCount(1)
  await expect.poll(sides).toEqual(["right", "left"])
})
