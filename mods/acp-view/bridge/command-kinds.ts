// The `kind` of a slash command: "claude" (Claude Code's own), "mcp" (a server's prompt) or "skill" (yours, a
// project's or a plugin's; Claude Code counts .claude/commands files as skills too).

import type { Command } from "../../../shared/acp/contract.ts";

/** `claudeNames`: the names of Claude Code's own commands. */
export function kindOf(name: string, claudeNames: Set<string>): NonNullable<Command["kind"]> {
  if (name.startsWith("mcp:")) return "mcp";
  // Claude Code's own /clear is never listed, so a listed one is the person's own.
  if (name === "clear") return "skill";
  return claudeNames.has(name) ? "claude" : "skill";
}

// The list with a kind on each command. While Claude Code's own names are not known (null), unchanged.
export function withKinds<T extends Pick<Command, "name" | "kind">>(commands: T[], claudeNames: Set<string> | null | undefined): T[] {
  if (!claudeNames) return commands;
  return commands.map((c) => ({ ...c, kind: c.kind ?? kindOf(c.name, claudeNames) }));
}
