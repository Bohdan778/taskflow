import { randomUUID } from "node:crypto"

import { api } from "./helpers.ts"

/**
 * A generated canvas for the performance check (#228, spec 11): `size`
 * items in the mix a real canvas has, laid out on a grid.
 *
 * - 4 % sections, half of them project sections, each holding cards;
 * - 60 % task cards (the tasks have due dates, priorities and projects,
 *   some are in progress, done or overdue);
 * - 15 % notes, 8 % shapes, 5 % texts and the rest pencil strokes of 120
 *   points each;
 * - lines between neighbouring items, a fifth as many as the items.
 *
 * The tasks are made once through POST /tasks and shared by every canvas
 * of the run (a task may lie on many canvases), so a 2000-item canvas needs
 * 1200 tasks, not one per canvas.
 */

const PROJECT_COLORS = ["#3b82f6", "#22c55e", "#f59e0b", "#ef4444", "#8b5cf6"]
const NOTE_COLORS = ["yellow", "orange", "pink", "blue", "green", "violet"]
const SHAPES = ["rectangle", "rounded", "ellipse", "diamond"] as const

type Task = { id: number; project_id: number | null }
type Project = { id: number; name: string }

export type Seeded = {
  canvasId: number
  items: number
  connectors: number
}

/** Runs `job` over `inputs`, `limit` at a time, keeping their order. */
async function pool<T, R>(
  inputs: T[],
  limit: number,
  job: (input: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array<R>(inputs.length)
  let next = 0
  async function worker() {
    while (next < inputs.length) {
      const index = next++
      results[index] = await job(inputs[index], index)
    }
  }
  await Promise.all(Array.from({ length: limit }, worker))
  return results
}

export async function seedProjects(
  token: string,
  prefix: string
): Promise<Project[]> {
  return pool(PROJECT_COLORS, 5, (color, i) =>
    api<Project>("/projects", {
      body: { name: `${prefix} project ${i + 1}`, color },
      token,
    })
  )
}

/** `count` tasks: every 7th done, every 5th in progress, every 11th overdue. */
export async function seedTasks(
  token: string,
  prefix: string,
  count: number,
  projects: Project[]
): Promise<Task[]> {
  const day = 24 * 60 * 60 * 1000
  return pool(
    Array.from({ length: count }, (_, i) => i),
    8,
    async (i) => {
      const due =
        i % 11 === 0
          ? new Date(Date.now() - 3 * day)
          : i % 3 === 0
            ? new Date(Date.now() + (i % 30) * day)
            : null
      const task = await api<Task>("/tasks", {
        body: {
          title: `${prefix} task ${i + 1}: ${i % 4 === 0 ? "a longer title that takes two lines on the card" : "check"}`,
          priority: (i % 5) + 1,
          project_id: i % 4 === 3 ? null : projects[i % projects.length].id,
          ...(due ? { due_at: due.toISOString() } : {}),
        },
        token,
      })
      const status =
        i % 7 === 0 ? "done" : i % 5 === 0 ? "in_progress" : undefined
      if (status) {
        await api(`/tasks/${task.id}/status`, {
          method: "PATCH",
          body: { status },
          token,
        })
      }
      return task
    }
  )
}

/** A pencil stroke: a wave of 120 points across a 240×80 box. */
function wave(): number[][] {
  return Array.from({ length: 120 }, (_, i) => [
    Math.round(i * 2 * 10) / 10,
    Math.round((40 + 36 * Math.sin(i / 8)) * 10) / 10,
  ])
}

export async function seedCanvas(
  token: string,
  name: string,
  size: number,
  tasks: Task[],
  projects: Project[]
): Promise<Seeded> {
  const canvas = await api<{ id: number }>("/canvases", {
    body: { name },
    token,
  })
  const sections = Math.max(2, Math.round(size * 0.04))
  const cards = Math.round(size * 0.6)
  const notes = Math.round(size * 0.15)
  const shapes = Math.round(size * 0.08)
  const texts = Math.round(size * 0.05)
  const drawings = size - sections - cards - notes - shapes - texts
  if (tasks.length < cards) throw new Error(`need ${cards} tasks`)

  const create: Record<string, unknown>[] = []
  // Sections first, on the top rows: 4 cards each inside, 2×2.
  const SECTION_W = 2 * 260 + 60
  const SECTION_H = 2 * 170 + 70
  const perRow = 6
  const sectionIds: string[] = []
  const sectionProjects: (number | null)[] = []
  for (let s = 0; s < sections; s++) {
    const clientId = randomUUID()
    sectionIds.push(clientId)
    // Every other section is a project's, one section per project.
    const project = s % 2 === 0 ? (projects[s / 2] ?? null) : null
    sectionProjects.push(project?.id ?? null)
    create.push({
      kind: "section",
      client_id: clientId,
      ...(project ? { project_id: project.id } : {}),
      x: (s % perRow) * (SECTION_W + 80),
      y: Math.floor(s / perRow) * (SECTION_H + 80),
      width: SECTION_W,
      height: SECTION_H,
      z: s,
      data: { name: project ? project.name : `Section ${s + 1}` },
    })
  }
  const sectionRows = Math.ceil(sections / perRow)
  const gridTop = sectionRows * (SECTION_H + 80)

  // Cards: 4 in each section, the rest on a grid under the sections. A
  // project section holds tasks of its project, any other section tasks
  // without one, as a person would lay them out (a card of another
  // project's task in a project section is a rare state).
  const used = new Set<number>()
  const take = (fits: (t: Task) => boolean) => {
    const task = tasks.find((t) => !used.has(t.id) && fits(t))
    if (task) used.add(task.id)
    return task
  }
  let card = 0
  for (let s = 0; s < sections && card < cards; s++) {
    for (let k = 0; k < 4 && card < cards; k++) {
      const task = take((t) => t.project_id === sectionProjects[s])
      if (!task) break
      card++
      create.push({
        kind: "task",
        client_id: randomUUID(),
        task_id: task.id,
        parent_client_id: sectionIds[s],
        // Canvas coordinates, as every item's: inside the section, under
        // its header, 2 by 2.
        x: (s % perRow) * (SECTION_W + 80) + 20 + (k % 2) * 280,
        y:
          Math.floor(s / perRow) * (SECTION_H + 80) +
          60 +
          Math.floor(k / 2) * 170,
        width: 260,
        height: 112,
        z: 0,
      })
    }
  }
  const rest: Record<string, unknown>[] = []
  for (; card < cards; card++) {
    rest.push({
      kind: "task",
      client_id: randomUUID(),
      task_id: take(() => true)!.id,
      width: 260,
      height: 112,
    })
  }
  for (let i = 0; i < notes; i++) {
    rest.push({
      kind: "note",
      client_id: randomUUID(),
      width: 200,
      height: 120,
      data: {
        text: `Note ${i + 1}\nSomething to ask about before Friday`,
        color: NOTE_COLORS[i % NOTE_COLORS.length],
      },
    })
  }
  for (let i = 0; i < shapes; i++) {
    rest.push({
      kind: "shape",
      client_id: randomUUID(),
      width: 200,
      height: 112,
      data: { shape: SHAPES[i % SHAPES.length], text: `Shape ${i + 1}` },
    })
  }
  for (let i = 0; i < texts; i++) {
    rest.push({
      kind: "text",
      client_id: randomUUID(),
      width: 240,
      height: 40,
      data: { text: `Heading ${i + 1}`, size: "l", bold: true },
    })
  }
  for (let i = 0; i < drawings; i++) {
    rest.push({
      kind: "drawing",
      client_id: randomUUID(),
      width: 240,
      height: 80,
      data: { points: wave(), size: "m" },
    })
  }
  // Mixed kinds on one grid, 20 to a row, so every part of the canvas looks
  // like the real thing.
  rest.sort((a, b) => String(a.client_id).localeCompare(String(b.client_id)))
  const COLUMNS = 20
  rest.forEach((item, i) => {
    create.push({
      ...item,
      x: (i % COLUMNS) * 300,
      y: gridTop + Math.floor(i / COLUMNS) * 160,
      z: 0,
    })
  })

  // A line from every fourth item on the grid to its neighbour, as many as
  // a fifth of all the items.
  const connectors: Record<string, unknown>[] = []
  const gridItems = create.slice(create.length - rest.length)
  for (let i = 0; i + 1 < gridItems.length; i += 4) {
    connectors.push({
      client_id: randomUUID(),
      source_client_id: gridItems[i].client_id,
      target_client_id: gridItems[i + 1].client_id,
      data: { arrows: "end", label: i % 10 === 0 ? "then" : "" },
    })
  }
  const lines = connectors.slice(0, Math.round(size / 5))

  await api(`/canvases/${canvas.id}/changes`, {
    body: { items: { create }, connectors: { create: lines } },
    token,
  })
  return {
    canvasId: canvas.id,
    items: create.length,
    connectors: lines.length,
  }
}
