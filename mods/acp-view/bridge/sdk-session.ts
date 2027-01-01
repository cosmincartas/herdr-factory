// The session's modes, config options and slash commands, built from what Claude reports, with the ids and values the
// pane already knows. Nothing here holds state: the agent passes in what is current.
// Rules ported from the ACP adapter for Claude Code (Apache-2.0, Zed Industries); see README.md.

import { withKinds } from "./command-kinds.mjs";
import { matchingModel } from "./sdk-model-match.mjs";

// --- modes ---------------------------------------------------------------------------------------------------------

export function availableModes({ allowAuto, allowBypass }) {
  return [
    { id: "default", name: "Manual", description: "Always ask before making changes" },
    { id: "acceptEdits", name: "Accept edits", description: "Automatically accept all file edits" },
    { id: "plan", name: "Plan", description: "Create a plan before making changes" },
    ...(allowAuto ? [{ id: "auto", name: "Auto", description: "Claude handles permission decisions" }] : []),
    ...(allowBypass ? [{ id: "bypassPermissions", name: "Bypass permissions", description: "Accepts all permissions" }] : []),
  ];
}

export const AUTO_UNAVAILABLE_NOTICE = Object.freeze({
  sessionUpdate: "notice",
  severity: "warning",
  title: "Auto mode unavailable",
  description: "The selected model does not support Auto mode; using Accept edits instead.",
});

/**
 * The mode to set for `mode`: a model without auto accepts edits instead (then show autoNotice, once). Of a model that
 * Claude's list says nothing about, that isn't known, so it asks.
 */
export const modeForModel = (mode, model) => (mode === "auto" && model !== undefined && model.supportsAutoMode !== true ? (model.unmatched ? "default" : "acceptEdits") : mode);

export const autoNotice = (mode) => (mode === "default"
  ? { ...AUTO_UNAVAILABLE_NOTICE, description: "The selected model is not known to support Auto mode; using Manual instead." }
  : AUTO_UNAVAILABLE_NOTICE);

// --- models --------------------------------------------------------------------------------------------------------

const canonical = (id) => id.trim().toLowerCase().replace(/-(\d+m)$/i, "[$1]");

// "Opus" → "Opus 5.6", when the model's other data names the same family with a version.
function versionedName(model) {
  const family = /^(?:Claude\s+)?([a-z][a-z0-9-]*)(?:\s+\d+(?:\.\d+)?)?(?:\s+\(\d+[mk]\s+context\))?$/i.exec(model.displayName)?.[1];
  if (!family) return model.displayName;
  const pattern = new RegExp(`\\b${family}[-\\s]+(\\d+)(?:[-.](\\d+))?`, "i");
  const found = [model.resolvedModel, model.description, model.value].map((s) => s?.match(pattern)).find(Boolean);
  if (!found) return model.displayName;
  const version = found[2] ? `${found[1]}.${found[2]}` : found[1];
  const context = /\s+\((\d+[mk])\s+context\)$/i.exec(model.displayName);
  const kept = context !== null && new RegExp(`\\b${context[1]}\\s+context\\b`, "i").test(model.description ?? "");
  const bare = context ? model.displayName.slice(0, context.index) : model.displayName;
  if (/\b\d+(?:\.\d+)?\b/.test(bare)) return kept ? bare : model.displayName;
  return kept || !context ? `${bare} ${version}` : `${bare} ${version}${context[0]}`;
}

// Names that stay apart: two rows that would read the same keep their own label, then get their id.
function names(models) {
  const unique = (list) => (name) => list.indexOf(name) === list.lastIndexOf(name);
  const versioned = models.map(versionedName);
  const first = versioned.map((name, i) => (unique(versioned)(name) ? name : models[i].displayName));
  return first.map((name, i) => (unique(first)(name) ? name : `${name} (${models[i].value})`));
}

/**
 * The model option, or undefined when there is no model to list.
 * @param {object[]} models  Claude's model list.
 * @param {string} current  The value of the row in use (see currentModel); one that isn't listed gets its own row.
 */
export function modelRows(models, current) {
  if (!models.length) return undefined;
  const label = names(models);
  const options = models.map((m, i) => {
    let description = m.description ?? undefined;
    // The default row is described by the model it runs.
    if (m.value === "default" && m.resolvedModel) {
      const target = models.find((o) => o.value !== "default" && o.resolvedModel === m.resolvedModel);
      description = target ? versionedName(target) : m.resolvedModel;
    }
    return { value: m.value, name: label[i], ...(description === undefined ? {} : { description }) };
  });
  if (!options.some((o) => o.value === current)) options.push({ value: current, name: current });
  return { id: "model", name: "Model", description: "AI model to use", category: "model", type: "select", currentValue: current, options };
}

/**
 * The entries of the settings' `availableModels`: the id to offer and set (as written, or as `modelOverrides` renames
 * it), Claude's row for it, and the ids that a managed `deniedModels` can block it by.
 */
export function allowlistEntries(models, allowlist, overrides) {
  const others = models.filter((m) => m.value !== "default");
  return allowlist.map((entry) => entry.trim()).filter(Boolean).map((id) => {
    const value = overrides?.[id] ?? id;
    const row = matchingModel(others, id);
    return { id, value, row, ids: [id, value, ...(row?.resolvedModel ? [row.resolvedModel] : [])] };
  });
}

/**
 * The list under the allowlist: its entries but the denied ones, each with the name and abilities of Claude's row for
 * that model. "default" and the person's custom model stay.
 */
export function allowedModels(models, entries, custom, denied = new Set()) {
  const fallback = models.find((m) => m.value === "default") ?? { value: "default", displayName: "Default", description: "" };
  const out = new Map([["default", fallback]]);
  for (const { id, value, row, ids } of entries) {
    if (out.has(id) || out.has(value) || ids.some((x) => denied.has(x))) continue;
    out.set(value, row ? { ...row, value } : { value, displayName: id, description: "", unmatched: true });
  }
  const own = models.find((m) => m.value === custom?.trim());
  if (own) out.set(own.value, own);
  return [...out.values()];
}

/**
 * The row of the model a new session runs: the one a setting names (ANTHROPIC_MODEL, then `model`), else the one Claude
 * reports, where the default row wins when it is that model.
 * @param {{ settings?: { model?: unknown, env?: Record<string, string> }, applied?: string, env?: Record<string, string | undefined> }} [from]
 *   The settings in effect, the model Claude says it runs, and the process's environment.
 */
export function currentModel(models, { settings = {}, applied, env = {} } = {}) {
  const pin = (settings.env?.ANTHROPIC_MODEL ?? env.ANTHROPIC_MODEL)?.trim() || (typeof settings.model === "string" ? settings.model.trim() : "");
  if (pin) {
    const is = (m) => !!m.resolvedModel && canonical(m.resolvedModel) === canonical(pin);
    const match = models.find((m) => m.value === pin || canonical(m.value) === canonical(pin) || m.displayName.toLowerCase() === pin.toLowerCase())
      ?? models.find((m) => m.value !== "default" && is(m)) ?? models.find(is);
    if (match) return match.value;
  }
  if (!applied) return models[0]?.value ?? "default";
  const runs = (m) => !!m && canonical(m.resolvedModel ?? m.value) === canonical(applied);
  // A pin that matched no row by name was still read by Claude: go by what it runs.
  if (!pin && (models[0]?.value !== "default" || runs(models[0]))) return models[0]?.value ?? applied;
  return models.find(runs)?.value ?? models[0]?.value ?? applied;
}

// --- effort --------------------------------------------------------------------------------------------------------

const levelsOf = (model) => (model?.supportsEffort ? (model.supportedEffortLevels ?? []) : []);
const levelName = (level) => level.split(/[_-]/).map((p) => (p ? p[0].toUpperCase() + p.slice(1) : p)).join(" ");

/** The effort option of a model (its row of Claude's list), or undefined when it has no levels. */
export function effortOption(model, level) {
  const levels = levelsOf(model);
  if (!levels.length) return undefined;
  return {
    id: "effort", name: "Effort", description: "Available effort levels for this model", category: "thought_level", type: "select",
    currentValue: levels.includes(level) ? level : "default",
    options: [{ value: "default", name: "Default" }, ...levels.map((l) => ({ value: l, name: levelName(l) }))],
  };
}

// The effort the settings give a model: its own entry, else the general one.
function settingsEffort(settings, model) {
  const entries = Object.entries(settings?.modelSettings ?? {});
  for (const key of [model?.resolvedModel, model?.value]) {
    if (key === undefined) continue;
    const found = settings.modelSettings?.[key]?.effortLevel ?? entries.find(([k]) => canonical(k) === canonical(key))?.[1]?.effortLevel;
    if (typeof found === "string") return found;
  }
  return settings?.effortLevel;
}

/**
 * The level to show: "default" unless the person pinned one or the settings name one for the model; then what Claude says
 * is in effect, when that is a level.
 */
export function currentEffort({ model, settings, applied, pinned }) {
  const levels = levelsOf(model);
  const wanted = pinned ?? settingsEffort(settings, model);
  if (!levels.includes(wanted)) return "default";
  return levels.includes(applied) ? applied : wanted;
}

/** After a model switch: a pinned level the new model lacks is cleared (`flags` to apply, else null). */
export function effortAfterSwitch({ pinned, model, ultracode }) {
  if (pinned === undefined || levelsOf(model).includes(pinned)) return { pinned, flags: null };
  return { pinned: undefined, flags: effortFlags("default", ultracode) };
}

// Claude turns ultracode off on an effort change that doesn't say to keep it.
const effortFlags = (value, ultracode) => ({ effortLevel: value === "default" ? null : value, ...(ultracode ? { ultracode: true } : {}) });

// --- fast mode and ultracode ---------------------------------------------------------------------------------------

const FAST_REASONS = {
  free: "not available on the free plan",
  extra_usage_disabled: "requires extra usage to be enabled for this account",
  model_not_allowed: "not available for the selected model",
  not_first_party: "not available on this API provider",
  disabled_by_env: "disabled by environment configuration",
  network_error: "eligibility could not be verified (network error)",
  preference: "not enabled for your organization or API gateway",
  unknown: "currently unavailable",
};
// These two say nothing to a person: a session that hasn't asked for fast mode yet.
const explain = (reason) => (reason === undefined || reason === "sdk_opt_in_required" || reason === "pending" ? undefined : (FAST_REASONS[reason] ?? `not available (${reason})`));

/** `{ enabled, disabledReason }` of the state and reason Claude reports at the start. */
export function fastMode(state, reason) {
  const enabled = state !== undefined && state !== "off";
  return { enabled, disabledReason: enabled || !explain(reason) ? undefined : reason };
}

/** A later report: the new `fastMode`, with a notice when Claude turned it off and says why; undefined when nothing changed. */
export function fastModeChange(current, state, reason) {
  if (state === undefined || state === "cooldown") return undefined;
  const next = fastMode(state, reason);
  if (next.enabled === current.enabled && next.disabledReason === current.disabledReason) return undefined;
  const why = explain(next.disabledReason);
  if (!current.enabled || next.enabled || !why) return next;
  return { ...next, notice: { sessionUpdate: "notice", severity: "warning", title: "Fast mode turned off", description: `${why[0].toUpperCase()}${why.slice(1)}.` } };
}

function fastOption({ enabled, disabledReason }) {
  const why = enabled ? undefined : explain(disabledReason);
  return {
    id: "fast", name: "Fast mode", description: `Faster responses on supported models${why ? ` — ${why}` : ""}`, category: "speed", type: "select",
    currentValue: enabled ? "on" : "off",
    options: [{ value: "off", name: "Off" }, { value: "on", name: "On" }],
  };
}

const canUltracode = (model) => levelsOf(model).includes("xhigh");

/**
 * Ultracode at the start, from the `applied` part of Claude's settings report. `available` counts for the first model only:
 * drop it at a switch, `workflows` stays.
 */
export function ultracodeState(applied, settings, model) {
  const available = typeof applied?.ultracodeAvailable === "boolean" ? applied.ultracodeAvailable : undefined;
  return {
    enabled: typeof applied?.ultracodeRequested === "boolean" ? applied.ultracodeRequested : settings?.ultracode === true,
    available,
    workflows: available === true ? true : available === false && canUltracode(model) ? false : undefined,
  };
}

function ultracodeOption({ enabled }) {
  return {
    id: "ultracode", name: "Ultracode", description: "Dynamic workflows on every task, at any effort level", category: "model_config", type: "select",
    currentValue: enabled ? "on" : "off",
    options: [{ value: "on", name: "On" }, { value: "off", name: "Off" }],
  };
}

// --- the options ---------------------------------------------------------------------------------------------------

const BUILTIN_AGENTS = ["claude", "claude-code-guide", "general-purpose", "Explore", "Plan", "statusline-setup", "web-fetch"];
/** The agents a person set up, of Claude's list. "default" is the picker's own value. */
export const customAgents = (agents) => (agents ?? []).filter((a) => !BUILTIN_AGENTS.includes(a.name) && a.name !== "default");

/**
 * @typedef {Object} SessionState
 * @property {object[]} models  Claude's model list.
 * @property {string} model  The value of the row in use.
 * @property {string} [effort]  A level, or "default".
 * @property {{ enabled: boolean, disabledReason?: string }} [fast]
 * @property {{ enabled: boolean, available?: boolean, workflows?: boolean }} [ultracode]
 * @property {{ currentModeId: string, availableModes: { id: string, name: string, description?: string }[] }} modes
 * @property {{ name: string, description?: string }[]} [agents]  Custom ones only.
 * @property {string} [agent]
 */

/** All the options, in the pane's order. @param {SessionState} state */
export function configOptions(state) {
  const model = state.models.find((m) => m.value === state.model);
  const { modes, agents = [], ultracode } = state;
  return [
    modelRows(state.models, state.model),
    effortOption(model, state.effort),
    model?.supportsFastMode ? fastOption(state.fast ?? { enabled: false }) : undefined,
    ultracode && (ultracode.available ?? (ultracode.workflows !== false && canUltracode(model))) ? ultracodeOption(ultracode) : undefined,
    {
      id: "mode", name: "Mode", description: "Session permission mode", category: "mode", type: "select",
      currentValue: modes.currentModeId,
      options: modes.availableModes.map((m) => ({ value: m.id, name: m.name, description: m.description })),
    },
    agents.length ? {
      id: "agent", name: "Agent", description: "Main-thread agent persona", type: "select",
      currentValue: state.agent ?? "default",
      options: [
        { value: "default", name: "Default", description: "Standard Claude Code agent" },
        ...agents.map((a) => ({ value: a.name, name: a.name, ...(a.description ? { description: a.description } : {}) })),
      ],
    } : undefined,
  ].filter(Boolean);
}

/**
 * The flag settings that set an option, to apply one after the other; none for mode and model, which Claude has calls of
 * their own for. Throws for an id that isn't listed or a value that isn't one of its rows.
 * @param {SessionState} state
 */
export function flagSettings(configId, value, state) {
  const option = configOptions(state).find((o) => o.id === configId);
  if (!option) throw new Error(`Unknown config option: ${configId}`);
  if (!option.options.some((o) => o.value === value)) throw new Error(`Invalid value for config option ${configId}: ${value}`);
  switch (configId) {
    case "effort": return [effortFlags(value, state.ultracode?.enabled)];
    // Off first, so that asking again after Claude turned it off counts as a change.
    case "fast": return value === "on" ? [{ fastMode: false }, { fastMode: true }] : [{ fastMode: false }];
    case "ultracode": return [{ ultracode: value === "on" }];
    case "agent": return [{ agent: value === "default" ? null : value }];
    default: return [];
  }
}

// --- slash commands ------------------------------------------------------------------------------------------------

// Claude Code's own that don't work from here; "clear" is the bridge's.
const HIDDEN = ["clear", "agents", "__remote-workflow", "workflow-launch-exec", "heapdump", "extra-usage", "design-consent",
  "design-revoke", "auto-mode-setup", "fast", "color", "doctor", "focus", "reload-plugins"];

/**
 * The `/` list from Claude's, with kinds. "mcp" is left out: it needs a terminal.
 * @param {{ name: string, description?: string, argumentHint?: string | string[], builtin?: boolean }[]} list
 * @param {string[]} [terminalNames]  The ones Claude says are bound to a terminal.
 */
export function commands(list, terminalNames = []) {
  const seen = new Set();
  const out = [];
  for (const c of list) {
    if (c.name === "mcp" || terminalNames.includes(c.name) || (c.builtin && HIDDEN.includes(c.name))) continue;
    const name = c.name.endsWith(" (MCP)") ? `mcp:${c.name.replace(" (MCP)", "")}` : c.name;
    if (/\s/.test(name) || seen.has(name)) continue;
    seen.add(name);
    const hint = Array.isArray(c.argumentHint) ? c.argumentHint.join(" ") : c.argumentHint;
    out.push({ name, description: c.description || "", input: c.argumentHint ? { hint } : null });
  }
  return withKinds(out, new Set(list.filter((c) => c.builtin).map((c) => c.name)));
}

/** The first text of a message: `/mcp:server:command args` as Claude reads it. */
export function rewritePrompt(text) {
  const m = /^\/mcp:([^:\s]+):(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  return m ? `/${m[1]}:${m[2]} (MCP)${m[3] ? ` ${m[3]}` : ""}` : text;
}
