import { describe, expect, it } from "vitest"

import { loadStrength } from "@/features/auth/password-strength"

// The real estimator with its dictionaries: about a second to load once.
describe("the strength estimate (#207)", () => {
  it.each([
    "password",
    "12345678",
    "qwertyuiop",
    // On the server's lists, not in zxcvbn's dictionary: whole repeats and
    // sequences are just as easy to guess.
    "12341234",
    "abcdefgh",
    "87654321",
    "aaaaaaaa",
    // Spelled l33t or backwards: still easy to guess, though not every
    // variant is on the server's lists.
    "P@ssw0rd",
    "drowssap",
    // A single word or a date.
    "absolute",
    "01012009",
  ])("calls %j common", async (password) => {
    const estimate = await loadStrength()
    expect(estimate(password, []).common).toBe(true)
  })

  it.each([
    "violet tram ladder 42",
    // A common word inside a longer password is not the whole password.
    "password-tram-violet",
  ])("does not call %j common", async (password) => {
    const estimate = await loadStrength()
    expect(estimate(password, []).common).toBe(false)
  })

  it("rates a passphrase strong and a common password very weak", async () => {
    const estimate = await loadStrength()
    expect(estimate("violet tram ladder 42", []).score).toBe(4)
    expect(estimate("password", []).score).toBe(0)
  })
}, 20_000)
