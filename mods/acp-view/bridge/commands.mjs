// Tells Claude Code's own slash commands from skills. The adapter's command list
// leaves out Claude Code's `builtin` mark, so the bridge asks Claude Code itself.

import { query } from "@anthropic-ai/claude-agent-sdk";

// Served by the adapter, not in Claude Code's list as built in.
const ADAPTER = new Set(["mcp", "plugin", "remote-control"]);

// The names of Claude Code's own commands. A short-lived process without a turn:
// no model request, no transcript, no hooks, no MCP servers.
export async function builtinCommands({ cwd, claude, env }) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 20_000);
  const q = query({
    prompt: (async function* () { await new Promise((r) => stop.signal.addEventListener("abort", r)); })(),
    options: {
      cwd, env, abortController: stop, persistSession: false, strictMcpConfig: true,
      settingSources: ["user", "project", "local"], settings: { disableAllHooks: true }, settingsDelivery: "initialize",
      ...(claude ? { pathToClaudeCodeExecutable: claude } : {}),
    },
  });
  try {
    return builtinNames(await q.supportedCommands());
  } finally {
    clearTimeout(timer);
    q.close();
    stop.abort();
  }
}

export const builtinNames = (commands) => new Set(commands.filter((c) => c.builtin).map((c) => c.name));

// The adapter's list with a `kind` on each command: "claude" (Claude Code's own),
// "mcp" (a server's prompt) or "skill" (yours, a project's or a plugin's; Claude
// Code counts .claude/commands files as skills too). Without `builtin`, unchanged.
export function withKinds(commands, builtin) {
  if (!builtin) return commands;
  return commands.map((c) => ({ ...c, kind: c.kind ?? kindOf(c.name, builtin) }));
}

function kindOf(name, builtin) {
  if (name.startsWith("mcp:")) return "mcp";
  // The adapter never lists Claude Code's /clear, so a listed one is the person's own.
  if (name === "clear") return "skill";
  return builtin.has(name) || ADAPTER.has(name) ? "claude" : "skill";
}
