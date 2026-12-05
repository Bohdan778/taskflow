// Starts Vitest with the arguments given, from the current directory with an
// uppercase drive letter.
//
// On Windows, a shell such as cmd.exe can start in "c:\..." while Vitest
// resolves its own files as "C:\...": Node then loads the vitest module twice,
// and every test file fails with "Vitest failed to find the current suite"
// (see #102 and vitest-dev/vitest#5251). Setting `root` in the config does not
// help: by then the CLI is already loaded from the lowercase path.
import { spawnSync } from "node:child_process"
import { join } from "node:path"

const cwd = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase())
const cli = join(cwd, "node_modules", "vitest", "vitest.mjs")

const { status, signal, error } = spawnSync(
  process.execPath,
  [cli, ...process.argv.slice(2)],
  { cwd, stdio: "inherit" }
)
if (error) throw error
process.exitCode = status ?? (signal ? 1 : 0)
