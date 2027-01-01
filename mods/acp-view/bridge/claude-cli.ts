// Where the Claude Code is that an agent runs.

import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

// The installed Claude Code (so it updates with `claude update` and runs like the
// terminal one): CLAUDE_CODE_EXECUTABLE if already set, else `claude` on PATH, else
// ~/.local/bin/claude. With none, the agent falls back to the CLI its SDK bundles.
export function installedClaude() {
  if (process.env.CLAUDE_CODE_EXECUTABLE) return process.env.CLAUDE_CODE_EXECUTABLE;
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), join(homedir(), ".local/bin")];
  for (const dir of dirs) {
    const p = join(dir, "claude");
    try { accessSync(p, constants.X_OK); if (statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
