// Tells Claude Code's own slash commands from skills. The adapter's command list
// leaves out Claude Code's `builtin` mark, so the bridge asks Claude Code itself.

import { query } from "@anthropic-ai/claude-agent-sdk";
import { withKinds as kinds } from "./command-kinds.ts";
import type { Command } from "../../../shared/acp/contract.ts";

/** One command as Claude Code lists it, by what is read here. */
type Listed = { name: string; builtin?: boolean };

// Served by the adapter, not in Claude Code's list as built in.
const ADAPTER = new Set(["mcp", "plugin", "remote-control"]);

// The names of Claude Code's own commands. A short-lived process without a turn:
// no model request, no transcript, no hooks, no MCP servers.
export async function builtinCommands({ cwd, claude, env }: { cwd: string; claude: string | null; env: NodeJS.ProcessEnv }) {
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

export const builtinNames = (commands: Listed[]) => new Set(commands.filter((c) => c.builtin).map((c) => c.name));

// The adapter's list with a `kind` on each command (see command-kinds.ts); what the adapter serves counts as
// Claude Code's own. Without `builtin`, unchanged.
export const withKinds = (commands: Command[], builtin: Set<string> | null) => kinds(commands, builtin && new Set([...builtin, ...ADAPTER]));
