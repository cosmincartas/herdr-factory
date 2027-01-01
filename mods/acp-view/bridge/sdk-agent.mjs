// The agent behind bridge.mjs: Claude Code through the Claude Agent SDK; the interface is agent.mjs. This is the only
// file with state and I/O on the SDK's side; the sdk-*.mjs files around it are pure.
// Flows ported from the ACP adapter for Claude Code (Apache-2.0, Zed Industries); see README.md.

import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { filterEscalatingDefaultMode, matchDeniedModels, query, resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import { installedClaude } from "./claude-cli.mjs";
import { queryOptions, startingMode, underPolicy } from "./sdk-options.mjs";
import { CANCELLED_CARD, createTurns } from "./sdk-turns.mjs";
import { createTranslator } from "./sdk-messages.mjs";
import { died, isApiError } from "./sdk-failures.mjs";
import { toolCard } from "./sdk-tools.mjs";
import { deniedSpellings } from "./sdk-model-match.mjs";
import { permissionRequest, writePreview } from "./sdk-permissions.mjs";
import { mcpForm, mcpResult, NO_QUESTIONS, questionForm, questionResult, refusalForm, refusalResult } from "./sdk-questions.mjs";
import {
  allowedModels, allowlistEntries, autoNotice, availableModes, commands, configOptions, currentEffort, currentModel, customAgents,
  effortAfterSwitch, fastMode, fastModeChange, flagSettings, modeForModel, rewritePrompt, ultracodeState,
} from "./sdk-session.mjs";

const ABORTED = "Tool use aborted";
const GONE = "Claude Code has ended. Send a message to start it again.";
const DIED_CARD = "Claude Code ended unexpectedly before this tool call returned a result.";

// An Error's message without the SDK's own opening words.
const reason = (e) => e.message.replace(/^Claude Code returned an error result: /, "");

// What a Write would overwrite. Only a regular file is read: a FIFO would block.
async function readRegular(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("not a file to preview");
  return readFile(path);
}

// The messages for the SDK, in the order they are pushed; it ends only at close.
function inbox() {
  const items = [];
  let wake = null;
  let done = false;
  return {
    push(item) { items.push(item); wake?.(); },
    end() { done = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length) yield items.shift();
        else if (done) return;
        else await new Promise((resolve) => (wake = resolve));
      }
    },
  };
}

// What one Claude Code process has to itself: what goes into it, its turns and its end.
function newProcess() {
  const cli = { input: inbox(), abortController: new AbortController(), turns: createTurns(), q: null, up: false, gone: null };
  cli.dead = new Promise((_, reject) => (cli.die = reject));
  cli.dead.catch(() => {});
  return cli;
}

/**
 * @param {import("./agent.mjs").AgentOptions} options
 * @returns {import("./agent.mjs").Agent}
 */
export function createAgent({ cwd, emit, log, stderr }) {
  let sessionId;
  let cli = newProcess(); // the one in use; another takes its place when it has ended
  const translator = createTranslator({ cwd, currentTurn: () => cli.turns.current() });
  const prompts = new Map(); // uuid -> { resolve, reject }
  const timers = new Map(); // uuid -> the backstop of a stopped turn
  const open = new Map(); // id -> { kind, settle }: what waits for the person
  let requests = 0;
  let started = false;
  let closed = false;
  let resumable = false; // Claude Code has answered in this session, so there is a transcript to resume
  let allowBypass = false;
  let restarting = null;
  let stops = 0;
  /** A control request, which a dead process may never answer. */
  const control = (promise) => Promise.race([promise, cli.dead]);

  // The session's options, and what they are built from.
  let state = null;
  let settings = {};
  let pinned; // the effort the person picked
  let prePlanMode;
  let terminalNames = [];
  let commandList = [];
  let reportUnanswered = false;
  let autoWarned = false;
  let autoWarningDue = false;
  let changes = Promise.resolve(); // the last change of mode, model or another option that was asked for

  const update = (u) => emit({ t: "update", update: u }, sessionId);
  const updates = (list) => list.forEach(update);
  const modelRow = () => state.models.find((m) => m.value === state.model);
  const offered = (mode) => state.modes.availableModes.some((m) => m.id === mode);
  const options = () => configOptions(state);
  // Work that was queued before the end publishes nothing after it.
  const publishOptions = () => closed || cli.gone || update({ sessionUpdate: "config_option_update", configOptions: options() });
  const publishCommands = () => update({ sessionUpdate: "available_commands_update", availableCommands: commands(commandList, terminalNames) });

  /** `mode`: what auto gave way to. */
  function warnAuto(mode) {
    if (autoWarned || closed || cli.gone) return;
    autoWarned = true;
    update(autoNotice(mode));
  }

  function recordMode(mode) {
    const before = state.modes.currentModeId;
    if (mode !== "plan") prePlanMode = undefined;
    else if (before !== "plan") prePlanMode = before;
    state.modes = { ...state.modes, currentModeId: mode };
  }

  // Changes run one after the other, as they were asked for: each is judged by what the one before it left.
  function inOrder(change) {
    const result = changes.then(() => {
      if (closed) throw new Error("the session is closed");
      if (cli.gone) throw new Error(GONE);
      return change();
    });
    changes = result.catch(() => {});
    return result;
  }

  // A mode Claude Code came to be in by itself.
  function reported(mode) {
    if (!state || mode === state.modes.currentModeId) return;
    if (!offered(mode)) return log("Claude Code reports a mode the session does not offer:", mode);
    recordMode(mode);
    update({ sessionUpdate: "current_mode_update", currentModeId: mode });
    publishOptions();
  }

  async function selectMode(modeId) {
    if (!offered(modeId)) throw new Error(`Mode ${modeId} is not available in this session`);
    const asked = modeForModel(modeId, modelRow());
    const answer = await control(cli.q.setPermissionMode(asked));
    const mode = answer?.mode && offered(answer.mode) ? answer.mode : asked;
    recordMode(mode);
    if (asked !== modeId) warnAuto(mode);
    return mode;
  }

  // The session moved to another model: the mode and the effort may not fit it.
  async function modelChanged(value) {
    state.model = value;
    const model = modelRow();
    translator.modelSwitched(model ?? { value });
    if (state.fast.disabledReason === "model_not_allowed") state.fast = { ...state.fast, disabledReason: undefined };
    // What Claude said at the start was about the first model.
    state.ultracode = { ...state.ultracode, available: undefined };
    if (state.modes.currentModeId === "auto" && modeForModel("auto", model) !== "auto") {
      try {
        const asked = modeForModel("auto", model);
        const answer = await control(cli.q.setPermissionMode(asked));
        recordMode(answer?.mode && offered(answer.mode) ? answer.mode : asked);
        if (!closed && !cli.gone) update({ sessionUpdate: "current_mode_update", currentModeId: state.modes.currentModeId });
        warnAuto(state.modes.currentModeId);
      } catch (e) {
        log("could not leave auto mode after the model switch", e.message);
      }
    }
    const after = effortAfterSwitch({ pinned, model, ultracode: state.ultracode.enabled });
    pinned = after.pinned;
    try {
      if (after.flags) await control(cli.q.applyFlagSettings(after.flags));
      const applied = (await control(cli.q.getSettings()))?.applied?.effort;
      state.effort = currentEffort({ model, settings, applied, pinned });
    } catch (e) {
      log("could not read the effort after the model switch", e.message);
      state.effort = "default";
    }
  }

  // A switch the person did not make here (a /model command, a refusal fallback).
  const externalModel = (name) => inOrder(async () => {
    const value = (state.models.find((m) => m.value === name) ?? state.models.find((m) => m.resolvedModel === name))?.value ?? name;
    if (value === state.model) return;
    await modelChanged(value);
    publishOptions();
  });

  function reportFast(msg) {
    const change = fastModeChange(state.fast, msg.fast_mode_state, msg.fast_mode_disabled_reason);
    if (!change || !modelRow()?.supportsFastMode) return;
    const { notice, ...fast } = change;
    state.fast = fast;
    if (notice) update(notice);
    publishOptions();
  }

  // --- the turns ---------------------------------------------------------------------------------------------------

  function run(effects) {
    for (const effect of effects) {
      switch (effect.do) {
        case "resolve":
        case "reject": {
          const prompt = prompts.get(effect.uuid);
          prompts.delete(effect.uuid);
          if (!prompt) break;
          // After the turn's updates are through the bridge, so none comes after the turn's end.
          setImmediate(() => (effect.do === "resolve" ? prompt.resolve(effect.outcome) : prompt.reject(effect.error)));
          break;
        }
        case "send":
          cli.input.push(prompts.get(effect.uuid).message);
          // After prompt() has returned; a held message's suggestion is spent when it goes.
          queueMicrotask(() => updates(translator.promptSent()));
          break;
        case "work":
          emit({ t: "work", work: effect.work, ...(effect.error === undefined ? {} : { error: effect.error }) });
          break;
        case "interrupt":
          cli.q.interrupt(effect.queued ? { cancelQueued: true } : undefined).catch((e) => log("interrupt failed", e.message));
          break;
        case "arm":
          clearTimeout(timers.get(effect.uuid));
          timers.set(effect.uuid, setTimeout(() => {
            log("no result for the stopped turn; taken as cancelled");
            run(cli.turns.overdue(effect.uuid));
          }, effect.ms));
          timers.get(effect.uuid).unref?.();
          break;
        case "disarm":
          clearTimeout(timers.get(effect.uuid));
          timers.delete(effect.uuid);
          break;
        case "close-cards":
          updates(translator.closeOpen(effect.text));
          break;
        case "close-turn":
          updates(translator.closeTurn(effect.uuid));
          break;
      }
    }
  }

  // --- what waits for the person -----------------------------------------------------------------------------------

  /** Resolves with the answer, or with null when Claude Code or the agent withdrew the request. */
  function ask(kind, signal, event) {
    const id = kind + ++requests;
    return new Promise((resolve) => {
      const withdraw = () => {
        if (!open.delete(id)) return;
        emit(kind === "p" ? { t: "permit_done", id, optionId: null } : { t: "question_done", id, action: "cancel" });
        resolve(null);
      };
      open.set(id, {
        kind,
        withdraw,
        settle: (answer) => {
          signal?.removeEventListener("abort", withdraw);
          resolve(answer);
        },
      });
      signal?.addEventListener("abort", withdraw, { once: true });
      emit({ id, ...event });
    });
  }

  function answered(kind, id, answer) {
    const request = open.get(id);
    if (request?.kind !== kind) return;
    open.delete(id);
    request.settle(answer);
  }

  // `of`: the process that asks. One that has ended gets no answer, also with another one running.
  const over = (signal, of = cli) => closed || !!of.gone || !!signal?.aborted;

  // Claude Code asks and runs nothing for these, so no result ends their card. A request that goes away without an
  // answer ends it too, except at a stop: the stopped run's result closes it, with the other cards.
  const endCard = (toolCallId, allowed) => updates(translator.endCard(toolCallId, allowed));
  const dropCard = (toolCallId) => cli.turns.dropping() || endCard(toolCallId, false);

  async function askQuestions(toolInput, { toolUseID, signal, agentID }) {
    const of = cli;
    updates(translator.permissionCard(toolUseID, "AskUserQuestion", toolInput, undefined, undefined, agentID));
    const confirm = toolUseID.startsWith("confirm_");
    const form = questionForm(toolInput);
    if (!form) {
      if (confirm) endCard(toolUseID, false);
      return { ...NO_QUESTIONS };
    }
    let allowed = null;
    try {
      const reply = await ask("q", signal, { t: "question", toolCallId: toolUseID, ...form });
      if (!reply || over(signal, of)) throw new Error(ABORTED);
      const result = questionResult(toolInput, reply.action, reply.content, { reportUnanswered });
      allowed = result.behavior === "allow";
      return result;
    } finally {
      if (confirm) allowed === null ? dropCard(toolUseID) : endCard(toolUseID, allowed);
    }
  }

  // The one way a tool gets to run: an allow comes only from `decide`, for an option the person picked in this request.
  async function canUseTool(name, toolInput, asked) {
    const { signal, toolUseID } = asked;
    const stopped = { behavior: "deny", message: "The user cancelled this prompt.", toolUseID };
    const of = cli;
    if (closed || of.gone) return { behavior: "deny", message: "Session not found" };
    if (signal?.aborted) throw new Error(ABORTED);
    // Claude Code asks on another channel than its messages come on: after a stop, read what is there first, which may
    // show that the call is of a prompt sent since, or of stopped work.
    if (of.turns.dropping()) await new Promise(setImmediate);
    if (over(signal, of)) throw new Error(ABORTED);
    const barred = () => of.turns.dropping() || translator.refused(toolUseID);
    if (barred()) return stopped;
    if (name === "AskUserQuestion") return askQuestions(toolInput, asked);
    const card = toolCard(name, toolInput, { cwd });
    const preview = name === "Write" ? await writePreview(toolInput, cwd, readRegular) : undefined;
    // The preview was read from the disk: a stop may have come meanwhile.
    if (over(signal, of)) throw new Error(ABORTED);
    if (barred()) return stopped;
    const request = permissionRequest(name, toolInput, asked, {
      cwd,
      home: homedir(), // not only HOME, which need not be set: Claude's own settings are there
      card: { ...card, ...(preview ? { content: preview } : {}) },
      availableModes: state.modes.availableModes,
      prePlanMode,
    });
    updates(translator.permissionCard(toolUseID, name, toolInput, preview, undefined, asked.agentID));
    let reply, result;
    try {
      reply = await ask("p", signal, { t: "permission", toolCall: request.toolCall, options: request.options });
      if (!reply?.optionId || over(signal, of)) throw new Error(ABORTED);
      // A stop or the turn's end may have come while the person answered.
      result = barred() ? stopped : request.decide(reply.optionId, { auto: modeForModel("auto", modelRow()) });
    } finally {
      if (name === "SandboxNetworkAccess") result ? endCard(toolUseID, result.behavior === "allow") : dropCard(toolUseID);
    }
    if (name === "ExitPlanMode") {
      if (result.behavior === "allow") {
        const mode = result.updatedPermissions?.find((u) => u.type === "setMode")?.mode;
        if (reply.optionId === "exit-plan-auto" && mode !== "auto") warnAuto(mode);
        if (mode) {
          recordMode(mode);
          update({ sessionUpdate: "current_mode_update", currentModeId: mode });
          publishOptions();
        }
      } else if (result.interrupt) of.turns.keepPlanning();
    }
    return result;
  }

  async function onElicitation(request, { signal } = {}) {
    const form = mcpForm(request);
    if (!form || over(signal) || cli.turns.dropping()) return { action: "cancel" };
    const reply = await ask("q", signal, { t: "question", toolCallId: null, ...form });
    return mcpResult(reply?.action ?? "cancel", reply?.content);
  }

  async function onUserDialog(dialog, { signal } = {}) {
    const form = refusalForm(dialog);
    if (!form || over(signal) || cli.turns.dropping()) return { behavior: "cancelled" };
    const reply = await ask("q", signal, { t: "question", toolCallId: null, ...form });
    return refusalResult(reply?.action ?? "cancel", reply?.content);
  }

  async function hook(hookInput) {
    try {
      if (hookInput.hook_event_name === "PostModelSwitch") {
        const { agent_id, source, to_model } = hookInput;
        // Not before the hook is answered: the switch sends control requests of its own.
        if (!agent_id && source !== "sdk" && source !== "resume") {
          setImmediate(() => externalModel(to_model).catch((e) => log("could not follow the model switch", e.message)));
        }
      } else {
        updates(translator.hook(hookInput));
        if (hookInput.tool_name === "EnterPlanMode" && !hookInput.agent_id) reported("plan");
      }
    } catch (e) {
      log("hook failed", e);
    }
    return { continue: true };
  }

  // --- what Claude Code sends --------------------------------------------------------------------------------------

  function system(msg) {
    if (msg.subtype === "init") {
      if (msg.capabilities?.includes("ask_user_question_unanswered_v1")) reportUnanswered = true;
      if (msg.permissionMode) reported(msg.permissionMode);
      if (state) reportFast(msg);
      if (msg.terminal_slash_commands && String(msg.terminal_slash_commands) !== String(terminalNames)) {
        terminalNames = msg.terminal_slash_commands;
        if (started) publishCommands();
      }
    } else if (msg.subtype === "status") {
      if (msg.permissionMode) reported(msg.permissionMode);
    } else if (msg.subtype === "commands_changed") {
      commandList = msg.commands ?? commandList;
      if (started) publishCommands();
    } else if (msg.subtype === "model_refusal_fallback" && state && msg.direction !== "revert" && msg.scope !== "local") {
      // Not waited for: a change that hangs would keep every later message unread, the result of a stop with them.
      externalModel(msg.fallback_model).catch((e) => log("could not follow the model switch", e.message));
    }
  }

  function handle(msg) {
    const { turns } = cli;
    if (cli.up && (msg.type === "result" || (msg.type === "assistant" && !isApiError(msg)))) resumable = true;
    // Read before the message moves the turns: the frame that ends the stopped work is still its own.
    const drop = turns.dropping() && (msg.type === "stream_event" || msg.type === "assistant");
    // The late result of a turn that is over, or of work Claude Code did beside the one that runs.
    const foreign = turns.foreign(msg);
    const ends = msg.type === "result" && !foreign;
    // A stopped run's cards say so, also one that Claude Code ran on its own, and whatever its result claims.
    if (ends && (turns.stopping() || msg.terminal_reason?.startsWith("aborted_"))) updates(translator.closeOpen(CANCELLED_CARD));
    // Of work Claude Code did on its own, with no turn to check its calls at.
    const unnamed = msg.user_message_uuid === undefined && !msg.user_message_uuids;
    const alone = ends && msg.subtype === "success" && unnamed && turns.current() === null;
    if (drop) translator.drop(msg);
    else updates(translator.message(msg, { foreign }));
    if (msg.type === "result" && state) reportFast(msg);
    run(turns.frame(msg, translator.unfinished));
    if (alone) updates(translator.closeTurn(null));
    // A call that was only streamed never runs once its message is over.
    if (ends || (msg.type === "system" && msg.state === "idle" && turns.current() === null)) updates(translator.closeAbandoned());
    if (msg.type === "system" && !msg.parent_tool_use_id) system(msg);
  }

  // Ends a process for good: nothing more is taken from it or answered to it.
  function drop(part, error) {
    part.gone ??= error;
    part.die(part.gone);
    for (const request of [...open.values()]) request.withdraw();
    part.input.end();
    try { part.q?.close(); } catch (e) { log("close failed", e.message); }
    part.abortController.abort();
  }

  // A process ended by itself. The session stays: what waits for it is told, and the next message starts another one.
  function end(part, error) {
    if (closed || part.gone) return;
    log("Claude Code ended:", error.message);
    part.gone = error;
    part.die(error);
    part.input.end();
    // A start or a restart that fails says so itself.
    if (!part.up) return;
    updates(translator.closeOpen(part.turns.stopping() ? CANCELLED_CARD : DIED_CARD));
    run(part.turns.ended(died(error.message)));
    for (const timer of timers.values()) clearTimeout(timer);
    for (const request of [...open.values()]) request.withdraw();
  }

  async function read(part) {
    try {
      for await (const msg of part.q) {
        try {
          if (!part.gone) handle(msg);
        } catch (e) {
          log("handler failed", e);
        }
      }
      end(part, new Error("Claude Code process ended"));
    } catch (e) {
      end(part, e);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    drop(cli, new Error("the session is closed"));
  }

  /** Starts `cli`'s process. `session`: { sessionId } of a new session, or { resume } of one with a transcript. */
  function spawn(session, mode) {
    const claude = installedClaude();
    log("claude cli:", claude ?? "(bundled with the SDK)");
    cli.q = query({
      prompt: cli.input,
      options: queryOptions({
        cwd, ...session, mode, allowBypass, claude, env: process.env,
        canUseTool, onElicitation, onUserDialog, hook, abortController: cli.abortController, stderr,
      }),
    });
    // Read from the first moment, so a claude that dies at once fails the start and nothing hangs.
    read(cli);
  }

  /** What Claude Code says is in effect. Rejects when it skipped a settings file. */
  async function appliedSettings() {
    const report = await control(cli.q.getSettings()).catch((e) => {
      if (cli.gone) throw e;
      log("could not read the applied settings", e.message);
      return {};
    });
    // Claude Code goes on without a settings file it cannot read, and so without its deny and ask rules.
    if (report?.errors?.length) {
      const files = report.errors.map((e) => `${e.file ?? "a settings file"} (${e.path ? e.path + ": " : ""}${e.message})`).join("; ");
      throw new Error(`Claude Code skipped ${files}, so its permission rules, sandbox settings and hooks would not apply. Fix it and start the session again.`);
    }
    return report;
  }

  // The same session in a new process: the pane has the conversation already, so no session event and no replay.
  async function relaunch(session) {
    cli = newProcess();
    const part = cli;
    try {
      spawn(session, state.modes.currentModeId);
      const init = await control(part.q.initializationResult());
      const report = await appliedSettings();
      // What the person picked, which a new process does not know.
      const model = currentModel(state.models, { settings, applied: report?.applied?.model, env: process.env });
      if (model !== state.model) await control(part.q.setModel(state.model)).catch((e) => log("could not set the model again", e.message));
      const picked = [["effort", pinned], ["fast", state.fast.enabled ? "on" : undefined], ["ultracode", state.ultracode.enabled ? "on" : undefined],
        ["agent", state.agent === "default" ? undefined : state.agent]];
      for (const [id, value] of picked) {
        if (value === undefined) continue;
        try {
          for (const flag of flagSettings(id, value, state)) await control(part.q.applyFlagSettings(flag));
        } catch (e) {
          log("could not set", id, "again", e.message);
        }
      }
      if (part.gone) throw part.gone;
      if (closed) throw new Error("the session is closed");
      part.up = true;
      if (init.current_permission_mode) reported(init.current_permission_mode);
      commandList = init.commands ?? commandList;
      publishCommands();
      publishOptions();
    } catch (e) {
      // Also takes back a turn of Claude's own that was told.
      run(part.turns.ended());
      drop(part, e);
      throw e;
    }
  }

  // One restart for all the messages that wait for it; after one that failed the next message tries again.
  function restart() {
    restarting ??= relaunch({ resume: sessionId })
      .catch((e) => {
        // A process that ended before Claude answered may have left no transcript: the id is still free then.
        if (resumable || !/No conversation found/.test(e.message)) throw e;
        return relaunch({ sessionId });
      })
      .finally(() => (restarting = null));
    return restarting;
  }

  // --- the start ---------------------------------------------------------------------------------------------------

  /** Which of `ids` a managed `deniedModels` blocks. Claude Code enforces that; this keeps them out of the list. */
  async function deniedIds(ids, denied) {
    if (!ids.length || !denied.length) return new Set();
    const asked = ids.flatMap((id) => deniedSpellings(id).map((spelling) => [id, spelling]));
    const { denied: hits } = await control(matchDeniedModels(asked.map(([, spelling]) => spelling), denied));
    return new Set(asked.filter((_, i) => hits[i]).map(([id]) => id));
  }

  async function startSession() {
    let resolved;
    const resolve = async (more) => {
      try {
        resolved = await control(resolveSettings({ cwd, ...more }));
        return filterEscalatingDefaultMode(resolved) ?? {};
      } catch (e) {
        log("could not resolve the settings", e.message);
      }
    };
    settings = (await resolve()) ?? {};
    const host = { root: (process.geteuid?.() ?? process.getuid?.()) === 0, sandbox: !!process.env.IS_SANDBOX };
    const spawned = startingMode(settings, host);
    allowBypass = spawned.allowBypass;
    spawn({ sessionId }, spawned.mode);
    const init = await control(cli.q.initializationResult());
    const report = await appliedSettings();
    const policy = report?.sources?.find((s) => s.source === "policySettings")?.settings;
    // This process does not read the managed policy that the server sends: what Claude Code reports goes in as that.
    const withPolicy = policy === undefined ? undefined : await resolve({ serverManagedSettings: policy });
    // A policy that can't be applied can take away what is offered and narrow the mode: then every change is asked about.
    const start = policy !== undefined && !withPolicy ? { mode: "default", builtInDefault: false, allowBypass: false, allowAuto: false }
      : underPolicy(spawned, settings, withPolicy, host);
    const local = withPolicy ?? settings;
    settings = report?.effective && Object.keys(report.effective).length ? report.effective : local;

    // A managed allowlist owns the whole list; the others add up (resolveSettings has done that).
    const tiers = (resolved?.sources ?? []).filter((s) => s.source === "managed").map((s) => s.settings);
    const managed = Object.assign({}, ...tiers);
    const allowlist = managed.availableModels ?? local.availableModels;
    let models = init.models ?? [];
    if (Array.isArray(allowlist)) {
      const entries = allowlistEntries(models, allowlist, { ...local.modelOverrides, ...managed.modelOverrides });
      const denied = await deniedIds(entries.flatMap((e) => e.ids), tiers.flatMap((t) => t.deniedModels ?? []));
      models = allowedModels(models, entries, process.env.ANTHROPIC_CUSTOM_MODEL_OPTION, denied);
    }
    let model = currentModel(models, { settings, applied: report?.applied?.model, env: process.env });
    // A pin that stands on a row Claude does not have (an id of the allowlist) is set, so that what runs is what shows.
    if (Array.isArray(allowlist) && model !== "default" && model === currentModel(models, { settings, env: process.env }) && !(init.models ?? []).some((m) => m.value === model)) {
      try {
        await control(cli.q.setModel(model));
      } catch (e) {
        if (!e.message?.includes("blocked by a PreModelSwitch hook")) throw e;
        log("could not set the model", e.message);
        model = models[0].value;
      }
    }
    const row = models.find((m) => m.value === model);
    const modes = availableModes(start);
    let mode = start.mode;
    if (!modes.some((m) => m.id === mode)) mode = "default";
    else if (modeForModel(mode, row) !== mode) {
      // A built-in default the model can't serve is nobody's choice: no warning and no wider mode.
      autoWarningDue = !start.builtInDefault && modeForModel(mode, row);
      mode = start.builtInDefault ? "default" : modeForModel(mode, row);
    }
    if (mode !== spawned.mode) {
      const answer = await control(cli.q.setPermissionMode(mode));
      if (answer?.mode && modes.some((m) => m.id === answer.mode)) mode = answer.mode;
    } else if (modes.some((m) => m.id === init.current_permission_mode)) mode = init.current_permission_mode;

    state = {
      models,
      model,
      effort: currentEffort({ model: row, settings, applied: report?.applied?.effort }),
      fast: fastMode(init.fast_mode_state, init.fast_mode_disabled_reason),
      ultracode: ultracodeState(report?.applied, settings, row),
      modes: { currentModeId: mode, availableModes: modes },
      agents: customAgents(init.agents),
      agent: "default",
    };
    commandList = init.commands ?? [];
    if (cli.gone) throw cli.gone; // no session for a process that is over
    started = cli.up = true;
    emit({
      t: "session", sessionId, cwd,
      agent: { name: "claude-agent-sdk", title: "Claude Agent", version: init.claude_code_version ?? "" },
      modes: state.modes, models: null, configOptions: options(),
    });
    // After start() has returned.
    setImmediate(publishCommands);
  }

  return {
    // The bridge picks the adapter for a resume (agent-choice.mjs), so there is none here.
    async start() {
      // A new id for each try: a claude that failed may have taken the last one.
      sessionId = randomUUID();
      cli = newProcess();
      try {
        await startSession();
      } catch (e) {
        // Also takes back a turn of Claude's own that was told, which would keep the bridge from ever ending.
        run(cli.turns.ended());
        drop(cli, e);
        throw Object.assign(new Error(reason(e)), { again: true });
      }
    },

    async clear() {
      throw new Error("this conversation runs through the Claude Agent SDK, which cannot start a new one in place. Use + New.");
    },

    async prompt(blocks) {
      if (closed) throw new Error("the session is closed");
      let first = true;
      const content = blocks.map((b) => {
        if (b.type === "image") return { type: "image", source: { type: "base64", media_type: b.mimeType, data: b.data } };
        if (b.type !== "text") throw new Error(`cannot send a ${b.type}`);
        const text = first ? rewritePrompt(b.text) : b.text;
        first = false;
        return { type: "text", text };
      });
      // Claude Code's own /clear, under any of its names, starts a conversation that this session would not follow. A
      // command of the person's by that name runs instead.
      const last = content.at(-1);
      const cleared = last?.type === "text" && /^\/(clear|reset|new)(?!\S)/.exec(last.text)?.[1];
      if (cleared && !commandList.some((c) => c.name === cleared && !c.builtin)) {
        throw new Error(`/${cleared} would start a new conversation that this session can't follow. Use + New.`);
      }
      if (cli.gone || !cli.up) {
        const before = stops;
        try {
          await restart();
        } catch (e) {
          throw new Error(`Claude Code could not be started again: ${reason(e).replace(/\.$/, "")}. Send a message to try again.`);
        }
        if (closed) throw new Error("the session is closed");
        if (cli.gone) throw new Error(died(cli.gone.message));
        if (stops !== before) return { stopReason: "cancelled" };
      }
      const uuid = randomUUID();
      // Typed by a person, which some of Claude Code's trust checks ask for.
      const message = { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: sessionId, uuid, origin: { kind: "human" } };
      const turn = new Promise((resolve, reject) => prompts.set(uuid, { resolve, reject, message }));
      run(cli.turns.add(uuid));
      queueMicrotask(() => {
        if (autoWarningDue) {
          warnAuto(autoWarningDue);
          autoWarningDue = false;
        }
      });
      return turn;
    },

    stop() {
      stops++;
      if (!cli.q || cli.gone || closed) return;
      // The work it leaves is said after stop() has returned, as agent.mjs has it for every event.
      for (const effect of cli.turns.stop()) effect.do === "work" ? queueMicrotask(() => run([effect])) : run([effect]);
    },

    permit: (id, optionId) => answered("p", id, { optionId }),
    answer: (id, action, content) => answered("q", id, { action, content }),

    setMode: (modeId) => inOrder(async () => {
      const mode = await selectMode(modeId);
      publishOptions();
      return mode === modeId ? undefined : mode;
    }),

    setConfig: (configId, value) => inOrder(async () => {
      if (configId === "mode") {
        const mode = await selectMode(value);
        update({ sessionUpdate: "current_mode_update", currentModeId: mode });
        return options();
      }
      // Throws for an option or a value that is not listed.
      const flags = flagSettings(configId, value, state);
      if (configId === "model") {
        await control(cli.q.setModel(value));
        await modelChanged(value);
        return options();
      }
      for (const flag of flags) await control(cli.q.applyFlagSettings(flag));
      if (configId === "effort") {
        state.effort = value;
        pinned = value === "default" ? undefined : value;
      } else if (configId === "fast") state.fast = { ...state.fast, enabled: value === "on" };
      else if (configId === "ultracode") state.ultracode = { ...state.ultracode, enabled: value === "on" };
      else if (configId === "agent") state.agent = value;
      return options();
    }),

    close,
  };
}
