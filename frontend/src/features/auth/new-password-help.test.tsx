import { render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { NewPasswordHelp } from "@/features/auth/new-password-help"

// The estimator's chunks could not load (offline, a deploy in between).
vi.mock("@/features/auth/password-strength", async (original) => ({
  ...(await original<typeof import("@/features/auth/password-strength")>()),
  loadStrength: vi.fn(() => Promise.reject(new Error("chunk failed"))),
}))

describe("NewPasswordHelp without the estimator", () => {
  it("leaves out the rule it cannot judge and shows no meter", async () => {
    const { rerender } = render(
      <NewPasswordHelp password="" email="" rulesId="rules" />
    )
    expect(screen.getByText("Not a common password")).toBeInTheDocument()

    rerender(
      <NewPasswordHelp password="violet tram ladder" email="" rulesId="rules" />
    )

    // Not "not yet" for good: the server still checks it.
    await waitFor(() =>
      expect(screen.queryByText("Not a common password")).toBeNull()
    )
    expect(screen.getByText("8 to 128 characters")).toHaveTextContent(
      "8 to 128 characters, done"
    )
    expect(screen.queryByText(/^Strength:/)).toBeNull()
  })
})
