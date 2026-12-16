/**
 * Fails the build check when a JavaScript chunk in dist/assets is over the
 * limit (#148). Vite only warns about such a chunk ("Some chunks are larger
 * than 500 kB"), so without this a page that pulls a heavy library back into
 * the main chunk would pass CI.
 *
 * Usage (after `npm run build`): node scripts/check-chunk-sizes.ts [dir]
 */
import { readdirSync, realpathSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/** Vite's default chunkSizeWarningLimit, in kB of 1000 bytes. */
export const CHUNK_LIMIT_KB = 500

export interface Chunk {
  file: string
  kB: number
}

/** The .js files in `dir` over `limitKb`, largest first. */
export function oversizedChunks(
  dir: string,
  limitKb = CHUNK_LIMIT_KB
): Chunk[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".js"))
    .map((file) => ({ file, bytes: statSync(join(dir, file)).size }))
    .filter(({ bytes }) => bytes / 1000 > limitKb)
    .sort((a, b) => b.bytes - a.bytes)
    .map(({ file, bytes }) => ({ file, kB: Math.round(bytes / 10) / 100 }))
}

/**
 * Run as a script, not imported by the test. Both paths go through realpath:
 * Node resolves symlinks (and Windows junctions) in the module's own URL but
 * not in argv[1], and a mismatch would skip the check and exit 0.
 */
function isMain() {
  const script = process.argv[1]
  return (
    script !== undefined &&
    realpathSync(script) === realpathSync(fileURLToPath(import.meta.url))
  )
}

if (isMain()) {
  const dir = process.argv[2] ?? "dist/assets"
  const found = oversizedChunks(dir)
  if (found.length > 0) {
    console.error(`JavaScript chunks over ${CHUNK_LIMIT_KB} kB in ${dir}:`)
    for (const { file, kB } of found) console.error(`  ${file}  ${kB} kB`)
    console.error(
      "Load the page or library that grew them lazily (src/app/routes.tsx)."
    )
    process.exit(1)
  }
  console.log(
    `Every JavaScript chunk in ${dir} is ${CHUNK_LIMIT_KB} kB or less.`
  )
}
