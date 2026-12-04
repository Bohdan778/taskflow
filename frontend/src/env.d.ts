interface ImportMetaEnv {
  /** Backend base URL, without the /api/v1 prefix. */
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
