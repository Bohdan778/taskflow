/**
 * Sections in the canvas editor (#218): drawn, collapsed, renamed, made
 * with the Section tool, removed alone or with their contents, and items
 * moved into them with "Move to section…". Dragging is checked in a real
 * browser (spike-213 5); its logic is in sections.test.ts.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CanvasChanges } from "@/features/canvas/api"
import { tokenStore } from "@/lib/auth/token-store"
import {
  canvasItem,
  canvasSection,
  renderCanvasEditor,
  stubCanvasEditor,
} from "@/test/canvas"
import { stubReactFlowGeometry } from "@/test/react-flow"
import { allowSlowBoardRenders, task } from "@/test/tasks"

allowSlowBoardRenders()

let restore: () => void
beforeEach(() => {
  restore = stubReactFlowGeometry()
})
afterEach(() => {
  restore()
  vi.restoreAllMocks()
  localStorage.clear()
  tokenStore.clearToken("logout")
})

/**
 * "Ideas" (id 10) holds the card of task 1; task 2's card lies in none;
 * "Later" (id 11) is collapsed and holds the card of task 3.
 */
function setup() {
  // All in jsdom's 1200 x 800 view: React Flow draws only what is visible.
  const ideas = canvasSection(10, "Ideas", { width: 600, height: 300 })
  const later = canvasSection(11, "Later", {
    y: 400,
    width: 600,
    height: 300,
    data: { name: "Later", collapsed: true },
  })
  const stub = stubCanvasEditor(3, {
    items: [
      ideas,
      later,
      canvasItem(1, 1, { parent_id: 10, x: 40, y: 80 }),
      canvasItem(2, 2, { x: 700, y: 80 }),
      canvasItem(3, 3, { parent_id: 11, x: 40, y: 480 }),
    ],
    tasks: [
      task({ id: 1, title: "API authentication" }),
      task({ id: 2, title: "Refresh tokens" }),
      task({ id: 3, title: "Write API docs" }),
      task({ id: 4, title: "Renew domain" }),
    ],
  })
  return { ...stub, ideas, later }
}

const section = (name: string) =>
  screen.findByRole("region", { name: `Section: ${name}` })
const card = (name: string) => screen.findByRole("article", { name })
const node = (element: HTMLElement) =>
  element.closest<HTMLElement>(".react-flow__node")!
const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!

/** Every item change sent, all batches together. */
function sent(batches: CanvasChanges[]) {
  return {
    create: batches.flatMap((b) => b.items?.create ?? []),
    update: batches.flatMap((b) => b.items?.update ?? []),
    delete: batches.flatMap((b) => b.items?.delete ?? []),
  }
}

describe("canvas sections", () => {
  it("draws sections; a collapsed one hides what it holds and counts it", async () => {
    setup()
    renderCanvasEditor()
    const ideas = await section("Ideas")
    expect(
      within(ideas).getByRole("button", { name: "Collapse section: Ideas" })
    ).toHaveAttribute("aria-expanded", "true")
    expect(await card("API authentication")).toBeInTheDocument()
    const later = await section("Later")
    expect(within(later).getByText("1 item")).toBeInTheDocument()
    expect(
      screen.queryByRole("article", { name: "Write API docs" })
    ).not.toBeInTheDocument()
    // Sections lie under the cards.
    expect(Number(node(ideas).style.zIndex)).toBeLessThan(
      Number(node(await card("Refresh tokens")).style.zIndex)
    )
  })

  it("collapses a section and saves it", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await userEvent.click(
      within(await section("Ideas")).getByRole("button", {
        name: "Collapse section: Ideas",
      })
    )
    expect(within(await section("Ideas")).getByText("1 item")).toBeVisible()
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "API authentication" })
      ).not.toBeInTheDocument()
    )
    await waitFor(() =>
      expect(batches).toEqual([
        {
          items: {
            update: [{ id: 10, data: { name: "Ideas", collapsed: true } }],
          },
        },
      ])
    )
  })

  it("renames a section; Escape keeps the old name", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    const ideas = await section("Ideas")
    await userEvent.click(
      within(ideas).getByRole("button", { name: "Rename section: Ideas" })
    )
    const field = screen.getByRole("textbox", { name: "Section name" })
    expect(field).toHaveFocus()
    await userEvent.type(field, "Nope{Escape}")
    expect(
      screen.queryByRole("textbox", { name: "Section name" })
    ).not.toBeInTheDocument()

    await userEvent.click(
      within(ideas).getByRole("button", { name: "Rename section: Ideas" })
    )
    await userEvent.clear(screen.getByRole("textbox", { name: "Section name" }))
    await userEvent.type(
      screen.getByRole("textbox", { name: "Section name" }),
      "  Backlog {Enter}"
    )
    expect(await section("Backlog")).toBeInTheDocument()
    await waitFor(() =>
      expect(batches).toEqual([
        {
          items: {
            update: [{ id: 10, data: { name: "Backlog", collapsed: false } }],
          },
        },
      ])
    )
  })

  it("picks the Section tool with F and puts it away with Escape", async () => {
    setup()
    renderCanvasEditor()
    await section("Ideas")
    const tool = screen.getByRole("button", { name: "Section" })
    expect(tool).toHaveAttribute("aria-pressed", "false")
    fireEvent.keyDown(pane(), { key: "f" })
    expect(tool).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByText(/Drag to draw a section/)).toBeInTheDocument()
    fireEvent.keyDown(pane(), { key: "Escape" })
    expect(tool).toHaveAttribute("aria-pressed", "false")
    await userEvent.click(tool)
    expect(tool).toHaveAttribute("aria-pressed", "true")
    fireEvent.keyDown(pane(), { key: "v" })
    expect(tool).toHaveAttribute("aria-pressed", "false")
  })

  it("puts a new section in the middle of the view and names it at once", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await section("Ideas")
    await userEvent.click(screen.getByRole("button", { name: "Section" }))
    fireEvent.keyDown(pane(), { key: "Enter" })
    const field = await screen.findByRole("textbox", { name: "Section name" })
    expect(field).toHaveValue("Section")
    expect(field).toHaveFocus()
    // The name is selected, so typing replaces it.
    await userEvent.keyboard("Spikes{Enter}")
    expect(await section("Spikes")).toBeInTheDocument()
    expect(screen.getByText("1 section selected")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Section" })).toHaveAttribute(
      "aria-pressed",
      "false"
    )
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    const all = sent(batches)
    expect(all.create).toEqual([
      expect.objectContaining({
        kind: "section",
        width: 480,
        height: 320,
      }),
    ])
    const id = all.create[0].client_id
    const names = [
      ...all.create.map((c) => (c.kind === "section" ? c.data.name : null)),
      ...all.update.map((u) => u.data?.name),
    ]
    expect(names.at(-1)).toBe("Spikes")
    expect(id).toMatch(/-/)
  })

  it("removes a section only: what it held stays, in no section", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    fireEvent.click(node(await section("Ideas")))
    expect(await screen.findByText("1 section selected")).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole("button", { name: "Remove from canvas" })
    )
    const dialog = await screen.findByRole("alertdialog", {
      name: "Remove the section “Ideas”?",
    })
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove section only" })
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Section: Ideas" })
      ).not.toBeInTheDocument()
    )
    expect(await card("API authentication")).toBeInTheDocument()
    await waitFor(() =>
      expect(batches).toEqual([
        {
          items: {
            delete: [10],
            update: [{ id: 1, parent_client_id: null }],
          },
        },
      ])
    )
  })

  it("removes an inner section only: what it held goes to the outer one", async () => {
    const outer = canvasSection(20, "Release", { width: 900, height: 600 })
    const inner = canvasSection(21, "Auth", {
      parent_id: 20,
      x: 20,
      y: 60,
      width: 500,
      height: 300,
    })
    const { batches } = stubCanvasEditor(3, {
      items: [outer, inner, canvasItem(1, 1, { parent_id: 21, x: 60, y: 120 })],
      tasks: [task({ id: 1, title: "API authentication" })],
    })
    renderCanvasEditor()
    fireEvent.click(node(await section("Auth")))
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove from canvas" })
    )
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Remove section only",
      })
    )
    await waitFor(() =>
      expect(batches).toEqual([
        {
          items: {
            delete: [21],
            update: [{ id: 1, parent_client_id: outer.client_id }],
          },
        },
      ])
    )
  })

  it("removes a section with its contents; the tasks stay", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    const ideas = node(await section("Ideas"))
    fireEvent.click(ideas)
    fireEvent.keyDown(ideas, { key: "Delete" })
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Remove section and its contents",
      })
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "API authentication" })
      ).not.toBeInTheDocument()
    )
    await waitFor(() => expect(batches).toHaveLength(1))
    expect(batches[0].items?.delete?.toSorted()).toEqual([1, 10])
    expect(
      screen.getByText(/Removed 2 items from the canvas/)
    ).toBeInTheDocument()
  })

  it("does not ask about an empty section", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    // Take the card out first, with the menu.
    fireEvent.click(await card("API authentication"))
    await userEvent.click(
      await screen.findByRole("button", { name: "Move to section…" })
    )
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "No section" })
    )
    fireEvent.click(node(await section("Ideas")))
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove from canvas" })
    )
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    await waitFor(() => expect(sent(batches).delete).toEqual([10]))
    const out = sent(batches).update.find((u) => u.id === 1)!
    expect(out.parent_client_id).toBeNull()
    // Out to the right of the section it was in.
    expect(out.x).toBeGreaterThan(600)
  })

  it("moves a card into a section with the menu, inside its frame", async () => {
    const { batches, ideas } = setup()
    renderCanvasEditor()
    fireEvent.click(await card("Refresh tokens"))
    await userEvent.click(
      await screen.findByRole("button", { name: "Move to section…" })
    )
    const menu = await screen.findByRole("menu")
    // A collapsed section takes nothing; "No section" is for items in one.
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent)
    ).toEqual(["Ideas"])
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Ideas" }))
    await waitFor(() => expect(batches).toHaveLength(1))
    const [update] = sent(batches).update
    expect(update).toMatchObject({ id: 2, parent_client_id: ideas.client_id })
    expect(update.x! + 240).toBeLessThanOrEqual(600)
    expect(update.y).toBeGreaterThan(0)
    expect(
      screen.getByText("Moved “Refresh tokens” to the section “Ideas”.")
    ).toBeInTheDocument()
  })

  it("keeps the card in its section on the server after a reload", async () => {
    const { batches, items } = setup()
    renderCanvasEditor()
    fireEvent.click(await card("Refresh tokens"))
    await userEvent.click(
      await screen.findByRole("button", { name: "Move to section…" })
    )
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Ideas" })
    )
    await waitFor(() => expect(batches).toHaveLength(1))
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    expect(items.find((i) => i.id === 2)?.parent_id).toBe(10)
    // The section now counts both cards.
    await userEvent.click(
      screen.getByRole("button", { name: "Collapse section: Ideas" })
    )
    expect(
      within(await section("Ideas")).getByText("2 items")
    ).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  })
})
