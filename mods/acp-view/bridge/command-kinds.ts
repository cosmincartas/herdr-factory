// The `kind` of a slash command: "claude" (Claude Code's own), "mcp" (a server's prompt) or "skill" (yours, a
// project's or a plugin's; Claude Code counts .claude/commands files as skills too).

/** @param {string} name  @param {Set<string>} claudeNames  The names of Claude Code's own commands. */
export function kindOf(name, claudeNames) {
  if (name.startsWith("mcp:")) return "mcp";
  // Claude Code's own /clear is never listed, so a listed one is the person's own.
  if (name === "clear") return "skill";
  return claudeNames.has(name) ? "claude" : "skill";
}

// The list with a kind on each command. While Claude Code's own names are not known (null), unchanged.
export function withKinds(commands, claudeNames) {
  if (!claudeNames) return commands;
  return commands.map((c) => ({ ...c, kind: c.kind ?? kindOf(c.name, claudeNames) }));
}
