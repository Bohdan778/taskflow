import { describe, expect, it } from "vitest"

import { DEFAULT_CONNECTOR } from "@/features/canvas/connectors"
import {
  convertedLines,
  firstLine,
  noteData,
  noteToTask,
  textData,
} from "@/features/canvas/notes"

describe("noteToTask", () => {
  it("makes one line the title, with no description", () => {
    expect(noteToTask("Ask Artem about API limits")).toEqual({
      title: "Ask Artem about API limits",
      description: null,
    })
  })

  it("makes the other lines the description", () => {
    expect(noteToTask("Release notes\n- what changed\n- who to tell")).toEqual({
      title: "Release notes",
      description: "- what changed\n- who to tell",
    })
  })

  it("skips blank lines and spaces around the text", () => {
    expect(noteToTask("\n\n  Plan the week  \n\n  Monday first\n")).toEqual({
      title: "Plan the week",
      description: "Monday first",
    })
  })

  it("cuts a first line over 200 characters and keeps the whole text", () => {
    const long = "a".repeat(250)
    const text = `${long}\nmore`
    expect(noteToTask(text)).toEqual({
      title: "a".repeat(200),
      description: text,
    })
  })

  it("counts characters, not halves of an emoji, when it cuts", () => {
    const line = `${"c".repeat(199)}🚀🚀`
    expect(noteToTask(line)).toEqual({
      title: `${"c".repeat(199)}🚀`,
      description: line,
    })
  })

  it("takes a first line of exactly 200 characters whole", () => {
    expect(noteToTask("b".repeat(200))).toEqual({
      title: "b".repeat(200),
      description: null,
    })
  })

  it("gives nothing for an empty note", () => {
    expect(noteToTask("")).toBeNull()
    expect(noteToTask("  \n \n")).toBeNull()
  })
})

describe("convertedLines", () => {
  const data = { ...DEFAULT_CONNECTOR, color: "red" as const, label: "asks" }
  const lines = [
    { clientId: "l1", id: 1, source: "note", target: "card-a", data },
    { clientId: "l2", id: 2, source: "card-b", target: "note", data },
    { clientId: "l3", id: 3, source: "card-a", target: "card-b", data },
  ]

  it("moves the note's lines to the card with the same look", () => {
    let n = 0
    const { remove, add } = convertedLines(
      lines,
      "note",
      "card",
      () => `new-${++n}`
    )
    expect(remove).toEqual(["l1", "l2"])
    expect(add).toEqual([
      { clientId: "new-1", source: "card", target: "card-a", data },
      { clientId: "new-2", source: "card-b", target: "card", data },
    ])
  })

  it("does nothing for a note without lines", () => {
    expect(convertedLines(lines, "other", "card")).toEqual({
      remove: [],
      add: [],
    })
  })
})

describe("noteData and textData", () => {
  it("fill in what is missing or unknown", () => {
    expect(noteData({ color: "chartreuse" })).toEqual({
      text: "",
      color: "yellow",
    })
    expect(textData({ text: "Hi", size: "xl", bold: true })).toEqual({
      text: "Hi",
      size: "xl",
      bold: true,
      color: "default",
    })
    expect(textData(null)).toEqual({
      text: "",
      size: "m",
      bold: false,
      color: "default",
    })
  })
})

describe("firstLine", () => {
  it("names a note by its first line, shortened", () => {
    expect(firstLine("  Plan\nmore")).toBe("Plan")
    expect(firstLine("x".repeat(80), 10)).toBe("xxxxxxxxx…")
  })
})
