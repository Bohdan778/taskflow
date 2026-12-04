import { createApiClient } from "@/lib/api/client"
import { parseApiUrl } from "@/lib/env"

export { ApiError, NetworkError } from "@/lib/api/errors"
export type { components, paths } from "@/lib/api/schema"

/** The app's API client. Base URL comes from VITE_API_URL. */
export const api = createApiClient(parseApiUrl(import.meta.env.VITE_API_URL))
