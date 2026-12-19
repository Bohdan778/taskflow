import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Attachment } from "@/features/tasks/api"
import {
  fileProblem,
  formatSize,
  MAX_SIZE,
} from "@/features/tasks/task-attachments"
import { apiError, json } from "@/test/render-app"
import {
  allowSlowBoardRenders,
  renderTasks,
  stubTasks,
  task,
} from "@/test/tasks"

allowSlowBoardRenders()

const milk = task({ id: 5, title: "Buy milk" })
const base = "/api/v1/tasks/5/attachments"

function attachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: 1,
    task_id: 5,
    filename: "Receipt.pdf",
    content_type: "application/pdf",
    size: 48_000,
    created_at: "2026-12-13T10:00:00Z",
    ...overrides,
  }
}

/** A server with these files on task 5; returns the recorded requests. */
function serve(files: Attachment[]) {
  return stubTasks([milk], {
    extra: {
      "GET /api/v1/tasks/5": () => json(200, milk),
      [`GET ${base}`]: () => json(200, files),
      [`POST ${base}`]: (request) => {
        const name = new URL(request.url).searchParams.get("filename")!
        const created = attachment({ id: 9, filename: name, size: 12 })
        files.push(created)
        return json(201, created)
      },
      [`DELETE ${base}/1`]: () => {
        files.splice(0, 1)
        return new Response(null, { status: 204 })
      },
      [`GET ${base}/1/download`]: () =>
        new Response("%PDF-1.7", {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        }),
    },
  })
}

async function openDetails() {
  renderTasks()
  await userEvent.click(await screen.findByRole("link", { name: "Buy milk" }))
  const dialog = await screen.findByRole("dialog", { name: "Buy milk" })
  return within(within(dialog).getByRole("region", { name: "Files" }))
}

/** The hidden file input of the Files section. */
function fileInput(): HTMLInputElement {
  return document.querySelector<HTMLInputElement>('input[type="file"]')!
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("task attachments", () => {
  it("lists the task's files with their size", async () => {
    serve([attachment()])
    const files = await openDetails()

    expect(await files.findByText("Receipt.pdf")).toBeInTheDocument()
    expect(files.getByText("47 KB")).toBeInTheDocument()
  })

  it("uploads a picked file as the request body, its name in the query", async () => {
    const { requests } = serve([])
    const files = await openDetails()
    await files.findByText(/No files/)

    const file = new File(["hello"], "Звіт.txt", { type: "text/plain" })
    await userEvent.upload(fileInput(), file)

    expect(await files.findByText("Звіт.txt")).toBeInTheDocument()
    const upload = requests.find((r) => r.method === "POST")!
    expect(new URL(upload.url).searchParams.get("filename")).toBe("Звіт.txt")
    expect(upload.headers.get("Content-Type")).toBe("application/octet-stream")
    expect(await upload.text()).toBe("hello")
    expect(files.getByText('Attached "Звіт.txt"')).toBeInTheDocument()
  })

  it("refuses a file of another type without uploading it", async () => {
    const { requests } = serve([])
    const files = await openDetails()
    await files.findByText(/No files/)

    const input = fileInput()
    // The accept list would hide it in a browser; a drop can still bring it.
    input.removeAttribute("accept")
    await userEvent.upload(input, new File(["x"], "run.exe"))

    expect(
      await files.findByText(/"run.exe" cannot be attached/)
    ).toBeInTheDocument()
    expect(requests.some((r) => r.method === "POST")).toBe(false)
  })

  it("lets an old .doc be picked and says why it is refused", async () => {
    const { requests } = serve([])
    const files = await openDetails()
    await files.findByText(/No files/)

    const input = fileInput()
    // Hidden by the picker, the file would give no reason at all (#262).
    expect(input.accept.split(",")).toContain(".doc")
    await userEvent.upload(input, new File(["x"], "report.doc"))

    expect(await files.findByText(/save it as \.docx/)).toBeInTheDocument()
    expect(requests.some((r) => r.method === "POST")).toBe(false)
  })

  it("shows the server's refusal", async () => {
    stubTasks([milk], {
      extra: {
        "GET /api/v1/tasks/5": () => json(200, milk),
        [`GET ${base}`]: () => json(200, []),
        [`POST ${base}`]: () =>
          apiError(
            422,
            "validation_error",
            "The file is not a valid .pdf file"
          ),
      },
    })
    const files = await openDetails()
    await files.findByText(/No files/)

    await userEvent.upload(fileInput(), new File(["MZ"], "fake.pdf"))

    expect(await files.findByText(/not a valid \.pdf file/)).toBeInTheDocument()
  })

  it("deletes a file after asking", async () => {
    const { requests } = serve([attachment()])
    const files = await openDetails()

    await userEvent.click(
      await files.findByRole("button", { name: 'Delete "Receipt.pdf"' })
    )
    const confirm = await screen.findByRole("alertdialog", {
      name: "Delete this file?",
    })
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete" })
    )

    await waitFor(() =>
      expect(files.queryByText("Receipt.pdf")).not.toBeInTheDocument()
    )
    expect(requests.some((r) => r.method === "DELETE")).toBe(true)
  })

  it("downloads a file through the API, with the token", async () => {
    const { requests } = serve([attachment()])
    const createUrl = vi.fn(() => "blob:receipt")
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: createUrl,
        revokeObjectURL: vi.fn(),
      })
    )
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {})
    const files = await openDetails()

    await userEvent.click(
      await files.findByRole("button", { name: 'Download "Receipt.pdf"' })
    )

    await waitFor(() => expect(click).toHaveBeenCalled())
    const link = click.mock.contexts[0] as HTMLAnchorElement
    expect(link.download).toBe("Receipt.pdf")
    expect(link.href).toBe("blob:receipt")
    const download = requests.find((r) => r.url.endsWith("/download"))!
    expect(download.headers.get("Authorization")).toBe("Bearer tok")
  })
})

describe("fileProblem", () => {
  it("accepts office documents, PDF, text and images under the limit", () => {
    for (const name of [
      "a.PDF",
      "b.docx",
      "c.xlsx",
      "d.odt",
      "e.png",
      "f.csv",
    ]) {
      expect(fileProblem(new File(["x"], name))).toBeNull()
    }
  })

  it("names what is wrong", () => {
    expect(fileProblem(new File(["x"], "page.html"))).toMatch(
      /cannot be attached/
    )
    expect(fileProblem(new File(["x"], "noext"))).toMatch(/cannot be attached/)
    // Their macros cannot be checked, so the server refuses them (#262).
    expect(fileProblem(new File(["x"], "old.doc"))).toMatch(/save it as \.docx/)
    expect(fileProblem(new File(["x"], "Budget.XLS"))).toMatch(
      /save it as \.xlsx/
    )
    expect(fileProblem(new File(["x"], "deck.ppt"))).toMatch(
      /save it as \.pptx/
    )
    expect(fileProblem(new File([], "empty.pdf"))).toMatch(/is empty/)
    const big = new File(["x"], "big.pdf")
    Object.defineProperty(big, "size", { value: MAX_SIZE + 1 })
    expect(fileProblem(big)).toMatch(/bigger than 10 MB/)
  })
})

describe("formatSize", () => {
  it("rounds to B, KB and MB", () => {
    expect(formatSize(512)).toBe("512 B")
    expect(formatSize(48_000)).toBe("47 KB")
    expect(formatSize(3.2 * 1024 * 1024)).toBe("3.2 MB")
  })
})
