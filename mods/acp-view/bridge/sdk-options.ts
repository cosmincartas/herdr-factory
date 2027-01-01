// The options of the SDK's query(), and what is decided from the settings before it starts. Pure.
// Each value is what the ACP adapter for Claude Code (Apache-2.0, Zed Industries) passes for this pane; see README.md.

export type Mode = "default" | "acceptEdits" | "bypassPermissions" | "plan" | "dontAsk" | "auto";

/** The settings of Claude Code, by the fields that are read. */
export type Settings = {
  permissions?: { defaultMode?: unknown; disableBypassPermissionsMode?: string; disableAutoMode?: string };
  disableAutoMode?: string;
  model?: unknown;
  env?: Record<string, string>;
  effortLevel?: string;
  modelSettings?: Record<string, { effortLevel?: string }>;
  ultracode?: boolean;
  availableModels?: string[];
  deniedModels?: string[];
  modelOverrides?: Record<string, string>;
};

export type Env = Record<string, string | undefined>;

type Host = { root?: boolean; sandbox?: boolean };

type StartingMode = { mode: Mode; builtInDefault: boolean; allowBypass: boolean; allowAuto: boolean };

type Thinking =
  | { type: "adaptive"; display?: "summarized" | "omitted" }
  | { type: "disabled" }
  | { type: "enabled"; budgetTokens: number; display?: "summarized" | "omitted" };

// Settings spell modes case-insensitively, with older short names.
const MODES: Record<string, Mode> = {
  auto: "auto", default: "default", manual: "default", acceptedits: "acceptEdits", dontask: "dontAsk", plan: "plan",
  bypasspermissions: "bypassPermissions", bypass: "bypassPermissions",
};

/**
 * What a new session may offer and the mode it starts in. Bypass is off for root outside a sandbox and when the settings
 * turn it off. Without a `defaultMode` a session starts in auto when it may, as in the terminal.
 * `settings`: the settings in effect.
 */
export function startingMode(settings: Settings, { root = false, sandbox = false }: Host = {}): StartingMode {
  const permissions = settings?.permissions ?? {};
  const allowBypass = (!root || sandbox) && permissions.disableBypassPermissionsMode !== "disable";
  const allowAuto = settings?.disableAutoMode !== "disable" && permissions.disableAutoMode !== "disable";
  const wanted = permissions.defaultMode;
  if (wanted === undefined) return { mode: allowAuto ? "auto" : "default", builtInDefault: true, allowBypass, allowAuto };
  let mode: Mode = (typeof wanted === "string" && Object.hasOwn(MODES, wanted.trim().toLowerCase()) && MODES[wanted.trim().toLowerCase()]) || "default";
  if (mode === "bypassPermissions" && !allowBypass) mode = "default";
  return { mode, builtInDefault: false, allowBypass, allowAuto };
}

/**
 * The same decision again with the managed policy that only the running Claude Code knows. `withPolicy` is the settings
 * resolved anew with that policy, so what it replaces is gone too; undefined when Claude reports none. What was off at
 * the start stays off: the flag that allows bypass is set by then.
 */
export function underPolicy(started: StartingMode, atStart: Settings, withPolicy: Settings | undefined, host?: Host): StartingMode {
  if (!withPolicy) return started;
  const next = startingMode(withPolicy, host);
  const allowBypass = started.allowBypass && next.allowBypass;
  const allowAuto = started.allowAuto && next.allowAuto;
  if (allowBypass === started.allowBypass && allowAuto === started.allowAuto && withPolicy.permissions?.defaultMode === atStart.permissions?.defaultMode) return started;
  let mode: Mode = next.builtInDefault ? (allowAuto ? "auto" : "default") : next.mode;
  if (mode === "bypassPermissions" && !allowBypass) mode = "default";
  return { ...next, mode, allowBypass, allowAuto };
}

/** `thinking` from MAX_THINKING_TOKENS and CLAUDE_CODE_THINKING_DISPLAY, or undefined for Claude's own default. */
export function thinkingFromEnv(env: Env): Thinking | undefined {
  const display = (["summarized", "omitted"] as (string | undefined)[]).includes(env.CLAUDE_CODE_THINKING_DISPLAY) ? env.CLAUDE_CODE_THINKING_DISPLAY as "summarized" | "omitted" : undefined;
  const tokens = Number.parseInt(env.MAX_THINKING_TOKENS ?? "", 10);
  if (!(tokens >= 0)) return display ? { type: "adaptive", display } : undefined;
  return tokens === 0 ? { type: "disabled" } : { type: "enabled", budgetTokens: tokens, ...(display ? { display } : {}) };
}

/**
 * `env`: the process's own: the SDK takes `env` as the whole environment. `hook`: one callback for every hook.
 * The callbacks go to the SDK as they come: their types are the caller's.
 */
export function queryOptions<Ask, Elicit, Dialog, Hook>({ cwd, sessionId, resume, mode, allowBypass, claude, env, canUseTool, onElicitation, onUserDialog, hook, abortController, stderr }: {
  cwd: string;
  sessionId?: string;
  resume?: string;
  mode: Mode;
  allowBypass: boolean;
  claude?: string | null;
  env: Env;
  canUseTool: Ask;
  onElicitation: Elicit;
  onUserDialog: Dialog;
  hook: Hook;
  abortController: AbortController;
  stderr: (chunk: Buffer | string) => void;
}) {
  const thinking = thinkingFromEnv(env);
  const hooks = [{ hooks: [hook] }];
  return {
    cwd,
    // The one or the other: a new session under this id, or the transcript of an old one.
    ...(resume ? { resume } : { sessionId }),
    systemPrompt: { type: "preset", preset: "claude_code" } satisfies { type: "preset"; preset: "claude_code" },
    tools: { type: "preset", preset: "claude_code" } satisfies { type: "preset"; preset: "claude_code" },
    settingSources: ["user", "project", "local"] satisfies ("user" | "project" | "local")[],
    includePartialMessages: true,
    promptSuggestions: true,
    askWhenAutoModeCannotCheck: true,
    mcpServers: {},
    mcpServersDelivery: "initialize" as const,
    settingsDelivery: "initialize" as const,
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
      // Claude Code leaves the Artifact tools out under the SDK without it. What turns them off still wins.
      CLAUDE_CODE_ARTIFACT: "1",
    },
    ...(thinking ? { thinking } : {}),
    hooks: { PostToolUse: hooks, PostModelSwitch: hooks, TaskCreated: hooks, TaskCompleted: hooks },
    abortController,
    stderr,
  };
}
