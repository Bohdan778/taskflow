const API_PREFIX = "/api/v1"

function tryParseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/**
 * Validates the API base URL from VITE_API_URL and returns it as origin plus
 * path, without trailing slashes.
 * The value is the backend origin (with an optional path prefix), without
 * /api/v1: request paths from the OpenAPI schema already start with it.
 */
export function parseApiUrl(raw: string | undefined): string {
  const value = raw?.trim()
  if (!value) {
    throw new Error(
      "VITE_API_URL is not set. Copy frontend/.env.example to frontend/.env and set the backend URL."
    )
  }

  const url = tryParseUrl(value)
  if (url?.protocol !== "http:" && url?.protocol !== "https:") {
    throw new Error(
      `VITE_API_URL must be an http(s) URL such as http://localhost:8000, got "${value}".`
    )
  }

  // The client appends request paths to this string, so a query or fragment
  // would swallow them. An empty "?" or "#" leaves url.search and url.hash
  // blank, hence the check on the raw value.
  if (/[?#]/.test(value) || url.username || url.password) {
    throw new Error(
      `VITE_API_URL must be a plain URL without a query, fragment or credentials, got "${value}".`
    )
  }

  const path = url.pathname.replace(/\/+$/, "")
  if (path.endsWith(API_PREFIX)) {
    throw new Error(
      `VITE_API_URL must not end with ${API_PREFIX}: request paths already include it. Use "${url.origin}${path.slice(0, -API_PREFIX.length)}".`
    )
  }
  return url.origin + path
}
