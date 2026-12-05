// Starts the Vitest CLI with the arguments given, in this process, after
// switching the current directory to the same path with an uppercase drive
// letter.
//
// On Windows, a shell such as cmd.exe can start in "c:\..." while Vitest
// resolves its own files as "C:\...": Node then loads the vitest module twice,
// and every test file fails with "Vitest failed to find the current suite"
// (see #102 and vitest-dev/vitest#5251). Setting `root` or calling chdir in
// the config does not help: by then the CLI is already loaded from the
// lowercase path. Loading it here, from the uppercase one, does; the workers
// inherit the corrected directory. Running in this process leaves signals,
// stdin and the exit code to Vitest itself.
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

const upperDrive = (path) =>
  path.replace(/^[a-z]:/, (drive) => drive.toUpperCase())

process.chdir(upperDrive(process.cwd()))

// The vitest this package depends on, wherever npm put it, found from this
// file rather than from the current directory.
const vitestDir = dirname(
  createRequire(import.meta.url).resolve("vitest/package.json")
)
await import(pathToFileURL(upperDrive(join(vitestDir, "vitest.mjs"))).href)
