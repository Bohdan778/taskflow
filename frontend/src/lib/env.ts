/** Validates the API base URL from VITE_API_URL and drops trailing slashes. */
export function parseApiUrl(raw: string | undefined): string {
  const value = raw?.trim()
  if (!value) {
    throw new Error(
      "VITE_API_URL is not set. Copy frontend/.env.example to frontend/.env and set the backend URL."
    )
  }
  return value.replace(/\/+$/, "")
}
