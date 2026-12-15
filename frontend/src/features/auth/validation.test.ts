import { describe, expect, it } from "vitest"

import {
  fieldErrorsFrom,
  formErrorFrom,
  validateEmail,
  validateLoginPassword,
  validateNewPassword,
} from "@/features/auth/validation"
import { ApiError, NetworkError } from "@/lib/api/errors"

describe("validateEmail", () => {
  it.each([
    ["", "Enter your email."],
    ["   ", "Enter your email."],
    ["ann", "Enter a valid email address."],
    ["ann@", "Enter a valid email address."],
    ["ann@example", "Enter a valid email address."],
    ["ann @example.com", "Enter a valid email address."],
  ])("rejects %j", (value, message) => {
    expect(validateEmail(value)).toBe(message)
  })

  it.each(["ann@example.com", "  ann@example.com  ", "Ann.B+tag@sub.ex.ua"])(
    "accepts %j",
    (value) => {
      expect(validateEmail(value)).toBeNull()
    }
  )
})

describe("validateLoginPassword", () => {
  it("asks for a password when empty", () => {
    expect(validateLoginPassword("")).toBe("Enter your password.")
  })

  it("accepts any non-empty password, even a short one", () => {
    // Login checks the password on the server; length rules are for new ones.
    expect(validateLoginPassword("x")).toBeNull()
  })
})

describe("validateNewPassword", () => {
  it.each([
    ["", "Enter a password."],
    ["1234567", "Use at least 8 characters."],
    ["x".repeat(129), "Use at most 128 characters."],
  ])("rejects %j", (value, message) => {
    expect(validateNewPassword(value)).toBe(message)
  })

  it.each(["12345678", "x".repeat(128), "        "])("accepts %j", (value) => {
    expect(validateNewPassword(value)).toBeNull()
  })
})

describe("fieldErrorsFrom", () => {
  it("maps request validation details to their fields", () => {
    const error = new ApiError(422, "validation_error", "Request failed", [
      {
        loc: ["body", "email"],
        msg: "value is not a valid email address",
        type: "value_error",
      },
      {
        loc: ["body", "password"],
        msg: "String should have at least 8 characters",
        type: "string_too_short",
      },
    ])

    expect(fieldErrorsFrom(error)).toEqual({
      email: "value is not a valid email address",
      password: "String should have at least 8 characters",
    })
  })

  it("ignores details for other fields and malformed details", () => {
    const error = new ApiError(422, "validation_error", "Request failed", [
      { loc: ["body"], msg: "Field required", type: "missing" },
      { loc: ["query", "email"], msg: "nope", type: "x" },
      "not an object",
    ])

    expect(fieldErrorsFrom(error)).toEqual({})
  })

  it("returns nothing for other errors", () => {
    expect(fieldErrorsFrom(new ApiError(500, "x", "x", null))).toEqual({})
    expect(fieldErrorsFrom(new Error("x"))).toEqual({})
  })
})

describe("formErrorFrom", () => {
  it("explains a network failure", () => {
    expect(formErrorFrom(new NetworkError(new TypeError("x")))).toBe(
      "Could not reach the server. Check your connection."
    )
  })

  it("explains a rate limit", () => {
    expect(
      formErrorFrom(new ApiError(429, "too_many_requests", "x", null))
    ).toBe("Too many attempts. Wait a minute and try again.")
  })

  it("says how long a rate limit lasts when the API tells", () => {
    const limited = (retryAfter: unknown) =>
      formErrorFrom(
        new ApiError(429, "too_many_requests", "x", {
          retry_after: retryAfter,
        })
      )

    expect(limited(840)).toBe("Too many attempts. Try again in 14 minutes.")
    expect(limited(61)).toBe("Too many attempts. Try again in 2 minutes.")
    expect(limited(30)).toBe("Too many attempts. Try again in 1 minute.")
    expect(limited("soon")).toBe(
      "Too many attempts. Wait a minute and try again."
    )
  })

  it("falls back to a generic message", () => {
    expect(formErrorFrom(new ApiError(500, "internal_error", "x", null))).toBe(
      "Something went wrong. Try again."
    )
    expect(formErrorFrom(new TypeError("x"))).toBe(
      "Something went wrong. Try again."
    )
  })
})
