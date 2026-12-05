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
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const cwd = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase())
process.chdir(cwd)

await import(
  pathToFileURL(join(cwd, "node_modules", "vitest", "vitest.mjs")).href
)
