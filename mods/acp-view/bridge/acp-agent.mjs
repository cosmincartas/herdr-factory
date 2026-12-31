// The agent behind bridge.mjs: Claude Code through the claude-agent-acp adapter, a child process that speaks
// JSON-RPC over stdio (ACP). This and commands.mjs are the only files that know the protocol; the interface is
// agent.mjs.

import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { builtinCommands, builtinNames, withKinds } from "./commands.mjs";

const require = createRequire(import.meta.url);

// Asks for Claude Code's own message when the commands change: it has the `builtin` marks.
const SESSION_META = { claudeCode: { emitRawSDKMessages: [{ type: "system", subtype: "commands_changed" }] } };

// The installed Claude Code (so it updates with `claude update` and runs like the
// terminal one): CLAUDE_CODE_EXECUTABLE if already set, else `claude` on PATH, else
// ~/.local/bin/claude. With none, the adapter falls back to the CLI its SDK bundles.
// The adapter needs 2.1.327 or newer here; an older one fails the session at start.
function installedClaude() {
  if (process.env.CLAUDE_CODE_EXECUTABLE) return process.env.CLAUDE_CODE_EXECUTABLE;
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), join(homedir(), ".local/bin")];
  for (const dir of dirs) {
    const p = join(dir, "claude");
    try { accessSync(p, constants.X_OK); if (statSync(p).isFile()) return p; } catch {}
  }
  return null;
}

// The view never reads Claude Code's raw tool result in `_meta`, and it can be large.
function withoutResponse(tc) {
  if (!tc._meta?.claudeCode?.toolResponse) return tc;
  const out = { ...tc };
  out._meta = { ...out._meta, claudeCode: { ...out._meta.claudeCode } };
  delete out._meta.claudeCode.toolResponse;
  return out;
}

/**
 * @param {import("./agent.mjs").AgentOptions} options
 * @returns {import("./agent.mjs").Agent}
 */
export function createAgent({ cwd, emit, log, stderr }) {
  const adapter = join(dirname(require.resolve("@agentclientprotocol/claude-agent-acp/package.json")), "dist/index.js");
  const claude = installedClaude();
  log("claude cli:", claude ?? "(bundled with the adapter)");

  // HC_TERMINAL_ID passes through, so Claude's `hc run` makes children of this
  // terminal. The marker tells hooks/session-start.sh this isn't a terminal Claude.
  const env = { ...process.env, HERDR_ACP_VIEW_BRIDGE: "1", ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}) };
  const proc = spawn(process.execPath, [adapter], { cwd, stdio: ["pipe", "pipe", "pipe"], env });
  proc.stderr.on("data", stderr);
  proc.on("exit", (code, signal) => {
    log("agent exited", code, signal);
    emit({ t: "exit", code, signal });
    for (const [, p] of pending) p.reject(new Error("agent exited"));
  });

  let sessionId = null;
  let agentInfo = null;
  let nextId = 0;
  // Requests we sent: id -> { resolve, reject, map }. `map` turns the reply into what the caller gets.
  const pending = new Map();
  // Requests of the adapter that wait for the person: key -> the adapter's request id.
  const permissions = new Map();
  const questions = new Map();
  const commands = new Map(); // session -> the commands it listed last, as the adapter sent them
  let builtin = null; // names of Claude Code's own commands, once known

  function request(method, params, map) {
    const id = ++nextId;
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject, map }));
  }
  const notifyAgent = (method, params) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  const respond = (id, result, error) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, ...(error ? { error } : { result }) }) + "\n");

  let buf = "";
  proc.stdout.on("data", (d) => {
    buf += d;
    let n;
    while ((n = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, n).trim();
      buf = buf.slice(n + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { log("bad line from agent", line.slice(0, 200)); continue; }
      try { onMessage(m); } catch (e) { log("handler failed", e); }
    }
  });

  function onMessage(m) {
    if (m.id !== undefined && !m.method) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (!p) return;
      if (m.error) p.reject(Object.assign(new Error(m.error.message ?? "agent error"), { data: m.error }));
      else p.resolve(p.map ? p.map(m.result) : m.result);
      return;
    }
    switch (m.method) {
      case "session/update": {
        const u = m.params.update;
        const from = m.params.sessionId;
        if (u.sessionUpdate === "available_commands_update") {
          const list = u.availableCommands ?? [];
          commands.set(from, list);
          emit({ t: "update", update: { ...u, availableCommands: withKinds(list, builtin) } }, from);
          return;
        }
        const tool = u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update";
        emit({ t: "update", update: tool && !(u.content && !Array.isArray(u.content)) ? withoutResponse(u) : u }, from);
        return;
      }
      // Comes before the adapter's own update with the changed commands.
      case "_claude/sdkMessage": {
        const msg = m.params?.message;
        if (msg?.subtype === "commands_changed" && msg.commands) builtin = builtinNames(msg.commands);
        return;
      }
      case "session/request_permission":
        permissions.set(String(m.id), m.id);
        emit({ t: "permission", id: String(m.id), toolCall: withoutResponse(m.params.toolCall ?? {}), options: m.params.options ?? [] });
        return;
      // AskUserQuestion (and MCP server forms) as an ACP form elicitation. The
      // view draws the form; its answer goes back as the response (see `answer`).
      case "elicitation/create": {
        const p = m.params ?? {};
        if (p.mode !== "form" || !p.requestedSchema) {
          respond(m.id, { action: "decline" });
          return;
        }
        questions.set(String(m.id), m.id);
        emit({ t: "question", id: String(m.id), toolCallId: p.toolCallId ?? null, message: p.message ?? null, schema: p.requestedSchema });
        return;
      }
      // The agent withdrew a request it sent (an elicitation whose turn ended).
      // A permission it withdraws is not told on: the view's card stays until it is answered.
      case "$/cancel_request": {
        const key = String(m.params?.requestId);
        if (questions.delete(key)) emit({ t: "question_done", id: key, action: "cancel" });
        return;
      }
      default:
        // fs/* and terminal/* are not advertised, so the agent uses its own tools.
        if (m.id !== undefined) respond(m.id, undefined, { code: -32601, message: `method not supported by acp-view: ${m.method}` });
    }
  }

  // Doesn't hold up the session: the list of each session is sent again, with its session, once the marks are known.
  // The bridge keeps the one of the session it shows and drops the one of a session it left.
  function readBuiltin() {
    builtinCommands({ cwd, claude, env }).then((names) => {
      builtin ??= names;
      for (const [from, list] of commands) emit({ t: "update", update: { sessionUpdate: "available_commands_update", availableCommands: withKinds(list, builtin) } }, from);
    }).catch((e) => log("could not tell skills from commands", e.message));
  }

  // What the bridge shows of a session, from the adapter's answer to its new or load request.
  /** @returns {Omit<import("../contract.js").Session, "seq">} */
  const sessionEvent = (id, result, modes) => ({
    t: "session", sessionId: id, cwd, agent: agentInfo, modes, models: result?.models ?? null, configOptions: result?.configOptions ?? null,
  });

  return {
    async start({ resume }) {
      readBuiltin();
      const init = await request("initialize", {
        protocolVersion: 1,
        // Form elicitation lets Claude ask (AskUserQuestion); without it the agent disables the tool.
        // promptSuggestions: Claude Code predicts the next message after each turn (one
        // more model request, on the turn's cache). notices: hook messages, MCP failures
        // and model fallbacks come as `notice` updates, not as quoted text in the reply.
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} },
          session: { promptSuggestions: {}, notices: {} },
        },
        clientInfo: { name: "herdr-acp-view", title: "Herdr ACP view", version: "0.1.0" },
      });
      let result = null;
      if (resume && init.agentCapabilities?.loadSession) {
        emit({ t: "status", text: "Loading the previous session…" });
        try {
          result = await request("session/load", { sessionId: resume, cwd, mcpServers: [], _meta: SESSION_META });
          sessionId = resume;
        } catch (e) {
          log("session/load failed", e.message);
          emit({ t: "notice", text: `Could not resume the previous session (${e.message}). Started a new one.` });
        }
      }
      if (!sessionId) {
        result = await request("session/new", { cwd, mcpServers: [], _meta: SESSION_META });
        sessionId = result.sessionId;
      }
      agentInfo = init.agentInfo ?? null;
      emit(sessionEvent(sessionId, result, result?.modes ?? null));
    },

    // A new session in the same agent process, in place of the current one.
    async clear({ mode }) {
      const old = sessionId;
      let result;
      try {
        result = await request("session/new", { cwd, mcpServers: [], _meta: SESSION_META });
      } catch (e) {
        // What a session that did not come to be listed is forgotten, so it is not sent again (see readBuiltin).
        for (const from of commands.keys()) if (from !== old) commands.delete(from);
        throw e;
      }
      let modes = result.modes ?? null;
      // Like in the terminal, the permission mode outlives the conversation.
      const want = mode();
      if (want && modes && want !== modes.currentModeId && modes.availableModes?.some((m) => m.id === want)) {
        try {
          await request("session/set_mode", { sessionId: result.sessionId, modeId: want });
          modes = { ...modes, currentModeId: mode() };
        } catch (e) {
          log("could not keep the mode after /clear", e.message);
        }
      }
      sessionId = result.sessionId;
      commands.delete(old);
      request("session/close", { sessionId: old }).catch((e) => log("session/close failed", e.message));
      emit(sessionEvent(sessionId, result, modes));
    },

    prompt: (blocks) => request("session/prompt", { sessionId, prompt: blocks }),

    stop() {
      if (sessionId) notifyAgent("session/cancel", { sessionId });
    },

    permit(id, optionId) {
      respond(permissions.get(id), { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } });
      permissions.delete(id);
    },

    answer(id, action, content) {
      respond(questions.get(id), action === "accept" ? { action, content: content ?? {} } : { action });
      questions.delete(id);
    },

    setMode: (modeId) => request("session/set_mode", { sessionId, modeId }, () => undefined),

    // The agent answers with every option, since one can change another
    // (a model switch changes the effort levels on offer).
    setConfig: (configId, value) => request("session/set_config_option", { sessionId, configId, value }, (r) => r?.configOptions),

    close() {
      try { proc.kill("SIGTERM"); } catch {}
    },
  };
}
