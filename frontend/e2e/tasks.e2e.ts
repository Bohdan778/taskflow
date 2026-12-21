import { expect, test } from "@playwright/test"

import { api, snap, token, unique } from "./helpers.ts"

test("the tasks page shows a task made through the API", async ({
  page,
}, testInfo) => {
  const title = unique("E2E task", testInfo)
  await api("/tasks", { body: { title }, token: await token() })

  await page.goto("/tasks")
  await expect(
    page.getByRole("heading", { name: "Tasks", exact: true })
  ).toBeVisible()
  await expect(page.getByText(title).first()).toBeVisible()
  await snap(page, testInfo, "tasks")
})
