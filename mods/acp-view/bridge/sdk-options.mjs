// The options of the SDK's query(), and what is decided from the settings before it starts. Pure.
// Each value is what the ACP adapter for Claude Code (Apache-2.0, Zed Industries) passes for this pane; see README.md.

// Settings spell modes case-insensitively, with older short names.
const MODES = {
  auto: "auto", default: "default", manual: "default", acceptedits: "acceptEdits", dontask: "dontAsk", plan: "plan",
  bypasspermissions: "bypassPermissions", bypass: "bypassPermissions",
};

/**
 * What a new session may offer and the mode it starts in. Bypass is off for root outside a sandbox and when the settings
 * turn it off. Without a `defaultMode` a session starts in auto when it may, as in the terminal.
 * @param {object} settings  The settings in effect.
 * @param {{ root?: boolean, sandbox?: boolean }} [host]
 * @returns {{ mode: string, builtInDefault: boolean, allowBypass: boolean, allowAuto: boolean }}
 */
export function startingMode(settings, { root = false, sandbox = false } = {}) {
  const permissions = settings?.permissions ?? {};
  const allowBypass = (!root || sandbox) && permissions.disableBypassPermissionsMode !== "disable";
  const allowAuto = settings?.disableAutoMode !== "disable" && permissions.disableAutoMode !== "disable";
  const wanted = permissions.defaultMode;
  if (wanted === undefined) return { mode: allowAuto ? "auto" : "default", builtInDefault: true, allowBypass, allowAuto };
  let mode = (typeof wanted === "string" && Object.hasOwn(MODES, wanted.trim().toLowerCase()) && MODES[wanted.trim().toLowerCase()]) || "default";
  if (mode === "bypassPermissions" && !allowBypass) mode = "default";
  return { mode, builtInDefault: false, allowBypass, allowAuto };
}

/**
 * The same decision again with the managed policy that only the running Claude Code knows. `withPolicy` is the settings
 * resolved anew with that policy, so what it replaces is gone too; undefined when Claude reports none. What was off at
 * the start stays off: the flag that allows bypass is set by then.
 */
export function underPolicy(started, atStart, withPolicy, host) {
  if (!withPolicy) return started;
  const next = startingMode(withPolicy, host);
  const allowBypass = started.allowBypass && next.allowBypass;
  const allowAuto = started.allowAuto && next.allowAuto;
  if (allowBypass === started.allowBypass && allowAuto === started.allowAuto && withPolicy.permissions?.defaultMode === atStart.permissions?.defaultMode) return started;
  let mode = next.builtInDefault ? (allowAuto ? "auto" : "default") : next.mode;
  if (mode === "bypassPermissions" && !allowBypass) mode = "default";
  return { ...next, mode, allowBypass, allowAuto };
}

/** `thinking` from MAX_THINKING_TOKENS and CLAUDE_CODE_THINKING_DISPLAY, or undefined for Claude's own default. */
export function thinkingFromEnv(env) {
  const display = ["summarized", "omitted"].includes(env.CLAUDE_CODE_THINKING_DISPLAY) ? env.CLAUDE_CODE_THINKING_DISPLAY : undefined;
  const tokens = Number.parseInt(env.MAX_THINKING_TOKENS ?? "", 10);
  if (!(tokens >= 0)) return display ? { type: "adaptive", display } : undefined;
  return tokens === 0 ? { type: "disabled" } : { type: "enabled", budgetTokens: tokens, ...(display ? { display } : {}) };
}

/**
 * @param {Object} input
 * @param {Record<string, string | undefined>} input.env  The process's own: the SDK takes `env` as the whole environment.
 * @param {(input: object, toolUseID?: string) => Promise<object>} input.hook  One callback for every hook.
 */
export function queryOptions({ cwd, sessionId, resume, mode, allowBypass, claude, env, canUseTool, onElicitation, onUserDialog, hook, abortController, stderr }) {
  const thinking = thinkingFromEnv(env);
  const hooks = [{ hooks: [hook] }];
  return {
    cwd,
    // The one or the other: a new session under this id, or the transcript of an old one.
    ...(resume ? { resume } : { sessionId }),
    systemPrompt: { type: "preset", preset: "claude_code" },
    tools: { type: "preset", preset: "claude_code" },
    settingSources: ["user", "project", "local"],
    includePartialMessages: true,
    promptSuggestions: true,
    askWhenAutoModeCannotCheck: true,
    mcpServers: {},
    mcpServersDelivery: "initialize",
    settingsDelivery: "initialize",
    allowDangerouslySkipPermissions: allowBypass,
    permissionMode: mode,
    canUseTool,
    onElicitation,
    onUserDialog,
    supportedDialogKinds: ["refusal_fallback_prompt"],
    ...(claude ? { pathToClaudeCodeExecutable: claude } : {}),
    // Claude Code echoes each message as its turn starts.
    extraArgs: { "replay-user-messages": "" },
    disallowedTools: [],
    additionalDirectories: [],
    env: {
      ...env,
      // Tells hooks/session-start.sh this isn't a terminal Claude.
      HERDR_ACP_VIEW_BRIDGE: "1",
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
      CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
    },
    ...(thinking ? { thinking } : {}),
    hooks: { PostToolUse: hooks, PostModelSwitch: hooks, TaskCreated: hooks, TaskCompleted: hooks },
    abortController,
    stderr,
  };
}
