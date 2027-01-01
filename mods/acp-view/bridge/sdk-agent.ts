// The agent behind bridge.ts: Claude Code through the Claude Agent SDK; the interface is agent.ts. This is the only
// file with state and I/O on the SDK's side; the sdk-*.ts files around it are pure.
// Flows ported from the ACP adapter for Claude Code (Apache-2.0, Zed Industries); see README.md.

import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import {
  filterEscalatingDefaultMode, getSessionMessages, getSubagentMessages, importSessionToStore, listSubagents, matchDeniedModels, query,
  resolveSettings, USAGE_LIMIT_ERROR_PREFIXES,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  CanUseTool, ElicitationRequest, ElicitationResult, HookCallback, PermissionMode, PermissionResult, Query, SDKUserMessage, UserDialogRequest,
} from "@anthropic-ai/claude-agent-sdk";
import type { Notice } from "../../../shared/acp/contract.ts";
import type {
  Agent, AgentEvent, AgentOptions, AgentPermission, AgentQuestion, AgentSessionUpdate, AgentUpdate, TurnResult,
} from "./agent.ts";
import type { Frame, HookReport, SystemFrame } from "./sdk-messages.ts";
import type { StoredMessage, StoredRecord } from "./sdk-history.ts";
import type { Model } from "./sdk-model-match.ts";
import type { Mode, Settings } from "./sdk-options.ts";
import type { Fast, SessionState, Ultracode } from "./sdk-session.ts";
import type { RefusalAnswer } from "./sdk-questions.ts";
import type { ToolInput } from "./sdk-tools.ts";
import type { Effect } from "./sdk-turns.ts";
import { installedClaude } from "./claude-cli.ts";
import { queryOptions, startingMode, underPolicy } from "./sdk-options.ts";
import { CANCELLED_CARD, createTurns, namedBy } from "./sdk-turns.ts";
import { createTranslator } from "./sdk-messages.ts";
import { died, isApiError } from "./sdk-failures.ts";
import { lastMode, lastModel, relinked, replay, startsAtSummary, upTo } from "./sdk-history.ts";
import { toolCard } from "./sdk-tools.ts";
import { deniedSpellings } from "./sdk-model-match.ts";
import { permissionRequest, writePreview } from "./sdk-permissions.ts";
import { mcpForm, mcpResult, NO_QUESTIONS, questionForm, questionResult, refusalForm, refusalResult } from "./sdk-questions.ts";
import {
  allowedModels, allowlistEntries, autoNotice, availableModes, commands, configOptions, currentEffort, currentModel, customAgents,
  effortAfterSwitch, fastMode, fastModeChange, flagSettings, modeForModel, rewritePrompt, ultracodeState,
} from "./sdk-session.ts";

const ABORTED = "Tool use aborted";
const GONE = "Claude Code has ended. Send a message to start it again.";
const DIED_CARD = "Claude Code ended unexpectedly before this tool call returned a result.";
const CLEARED_CARD = "The conversation was cleared before this tool call returned a result.";
// Claude Code's own commands that its list need not name, and those of them that start a new conversation.
const NEW_CONVERSATION = ["clear", "reset", "new"];
const OWN_TURN = [...NEW_CONVERSATION, "compact", "context"];

/** What getSettings() gives, by the fields that are read. */
type Report = {
  sources?: { source: string; settings: Settings }[];
  effective?: Settings;
  applied?: { model?: string; effort?: string | null; ultracodeAvailable?: unknown; ultracodeRequested?: unknown };
  errors?: { file?: string; path?: string; message: string }[];
};

// The SDK's types leave out getSettings(), what interrupt() takes and the mode that initialize reports.
type Claude = Omit<Query, "interrupt" | "initializationResult"> & {
  getSettings(): Promise<Report>;
  initializationResult(): Promise<Awaited<ReturnType<Query["initializationResult"]>> & { current_permission_mode?: string }>;
  interrupt(options?: { cancelQueued: boolean }): Promise<unknown>;
};

/** One Claude Code process and what it has to itself. `q` is null until spawn(), which comes before every use but those that allow for it. */
type Process = {
  input: ReturnType<typeof inbox>;
  abortController: AbortController;
  turns: ReturnType<typeof createTurns>;
  q: Claude | null;
  up: boolean;
  gone: Error | null;
  held: Frame[] | null;
  spoke: boolean;
  dead: Promise<never>;
  die: (error: Error) => void;
};

/** A new session under this id, or the transcript of an old one. */
type Session = { sessionId?: string; resume?: string };

type Stored = { messages: StoredMessage[]; records: StoredRecord[]; subagents: Map<string, StoredMessage[]> };
type Prompt = {
  resolve: (outcome: TurnResult) => void;
  reject: (error: unknown) => void;
  message: SDKUserMessage;
  options: { awaited?: boolean } | undefined;
};
type Answer = { optionId?: string | null; action?: "accept" | "decline" | "cancel"; content?: object };
/** A request as ask() gives it on, without its id. */
type Request = (Omit<AgentPermission, "id"> & { toolCallId?: undefined }) | (Omit<AgentQuestion, "id"> & { toolCall?: undefined });
type Waiting = { kind: "p" | "q"; call: string | undefined; withdraw: () => void; settle: (answer: Answer) => void };
type State = SessionState & { effort: string; fast: Fast; ultracode: Ultracode; agent: string };
/** A process as newProcess() builds it. */
type Building = Omit<Process, "dead" | "die"> & Partial<Pick<Process, "dead" | "die">>;
type Asker = Parameters<CanUseTool>[2];
type ContentBlock = Exclude<SDKUserMessage["message"]["content"], string>[number];
type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

// An Error's message without the SDK's own opening words.
const reason = (e: unknown) => (e as Error).message.replace(/^Claude Code returned an error result: /, "");

// What a Write would overwrite. Only a regular file is read: a FIFO would block.
async function readRegular(path: string) {
  const info = await stat(path);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("not a file to preview");
  return readFile(path);
}

// The messages for the SDK, in the order they are pushed; it ends only at close.
function inbox() {
  const items: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  return {
    push(item: SDKUserMessage) { items.push(item); wake?.(); },
    end() { done = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length) yield items.shift()!;
        else if (done) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

// What one Claude Code process has to itself: what goes into it, its turns and its end.
function newProcess() {
  // `held`: what it sends before its session is shown. `spoke`: a model request of it has been heard.
  const cli: Building = { input: inbox(), abortController: new AbortController(), turns: createTurns(), q: null, up: false, gone: null, held: null, spoke: false };
  cli.dead = new Promise((_, reject) => (cli.die = reject));
  cli.dead.catch(() => {});
  return cli as Process;
}

export function createAgent({ cwd, emit, log, stderr }: AgentOptions): Agent {
  let sessionId: string;
  let cli = newProcess(); // the one in use; another takes its place when it has ended
  const translator = createTranslator({ cwd, currentTurn: () => cli.turns.current() });
  const prompts = new Map<string | undefined, Prompt>(); // uuid -> { resolve, reject }
  const timers = new Map<string, NodeJS.Timeout>(); // uuid -> the backstop of a stopped turn
  const open = new Map<string, Waiting>(); // id -> { kind, settle }: what waits for the person
  let requests = 0;
  let started = false;
  let closed = false;
  let resumable = false; // Claude Code has answered in this session, so there is a transcript to resume
  let allowBypass = false;
  let restarting: Promise<void> | null = null;
  let stops = 0;
  let switching: string | null = null; // while clear() runs: the session it leaves
  const left = new Set<string | undefined>(); // sessions left for a new one, which nothing moves back to
  let version = ""; // of Claude Code, as the session says it
  let taken = Promise.resolve(); // the bridge has taken all it was given
  let coming = 0; // work events it has not taken yet
  let kept: (() => void)[] | null = null; // during clear(), from the new conversation's first frame to its session event: what to give then
  let death: string | undefined; // during clear(): what the end of Claude Code would have said by itself
  /** A control request, which a dead process may never answer. */
  const control = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, cli.dead]);

  // The session's options, and what they are built from.
  let state: State | null = null; // null until the start has built it
  let settings: Settings = {};
  let pinned: string | undefined; // the effort the person picked
  let prePlanMode: string | undefined;
  let terminalNames: string[] = [];
  let commandList: NonNullable<SystemFrame["commands"]> = [];
  let reportUnanswered = false;
  let autoWarned = false;
  let autoWarningDue: string | false = false;
  let changes: Promise<unknown> = Promise.resolve(); // the last change of mode, model or another option that was asked for

  // One event after the other: the bridge is longer with a picture or a diff than with the one behind it.
  function give(event: AgentUpdate, from: string): Promise<void>;
  function give(event: Exclude<AgentEvent, AgentUpdate>): Promise<void>;
  function give(event: AgentEvent, from?: string): Promise<void> {
    const work = event.t === "work";
    if (work) coming++;
    // The bridge would put it into the conversation that the session event replaces.
    if (kept) return new Promise<void>((done) => kept!.push(() => done(hand(event, from, work))));
    return hand(event, from, work);
  }
  function hand(event: AgentEvent, from: string | undefined, work: boolean) {
    return (taken = taken.then(() => {
      if (work) coming--;
      // Emit has a signature for an update (with its session) and one for the rest; what waited here is either, as
      // give()'s signatures let it in. The session is always handed on.
      return (emit as (event: AgentEvent, sessionId: string | undefined) => void | Promise<void>)(event, from);
    }).catch((e) => log("the bridge did not take an event", e.message)));
  }
  const update = (u: AgentSessionUpdate) => give({ t: "update", update: u }, sessionId);
  const updates = (list: AgentSessionUpdate[]) => list.forEach(update);
  const modelRow = () => state!.models.find((m) => m.value === state!.model);
  // @ts-expect-error: null until the start has built it. A mode asked for before that throws here, and the bridge says so.
  const offered = (mode: string) => state.modes.availableModes.some((m) => m.id === mode);
  const options = () => configOptions(state!);
  // Between the new session and clear()'s session event, which says how the new one is.
  const arriving = () => switching !== null && sessionId !== switching;
  // Work that was queued before the end publishes nothing after it.
  const publishOptions = () => closed || cli.gone || arriving() || update({ sessionUpdate: "config_option_update", configOptions: options() });
  const publishCommands = () => update({ sessionUpdate: "available_commands_update", availableCommands: commands(commandList, terminalNames) });

  /** `mode`: what auto gave way to. */
  function warnAuto(mode: string) {
    if (autoWarned || closed || cli.gone) return;
    autoWarned = true;
    update(autoNotice(mode));
  }

  function recordMode(mode: string) {
    const before = state!.modes.currentModeId;
    if (mode !== "plan") prePlanMode = undefined;
    else if (before !== "plan") prePlanMode = before;
    state!.modes = { ...state!.modes, currentModeId: mode };
  }

  // Changes run one after the other, as they were asked for: each is judged by what the one before it left.
  function inOrder<T>(change: () => T | Promise<T>): Promise<T> {
    const result = changes.then(() => {
      if (closed) throw new Error("the session is closed");
      if (cli.gone) throw new Error(GONE);
      return change();
    });
    changes = result.catch(() => {});
    return result;
  }

  // A mode Claude Code came to be in by itself.
  function reported(mode: string) {
    if (!state || mode === state.modes.currentModeId) return;
    if (!offered(mode)) return log("Claude Code reports a mode the session does not offer:", mode);
    recordMode(mode);
    if (arriving()) return;
    update({ sessionUpdate: "current_mode_update", currentModeId: mode });
    publishOptions();
  }

  async function selectMode(modeId: string) {
    if (!offered(modeId)) throw new Error(`Mode ${modeId} is not available in this session`);
    const asked = modeForModel(modeId, modelRow());
    const answer = await control(cli.q!.setPermissionMode(asked as PermissionMode));
    const mode = answer?.mode && offered(answer.mode) ? answer.mode : asked;
    recordMode(mode);
    if (asked !== modeId) warnAuto(mode);
    return mode;
  }

  // The session moved to another model: the mode and the effort may not fit it.
  async function modelChanged(value: string) {
    state!.model = value;
    const model = modelRow();
    translator.modelSwitched(model ?? { value });
    if (state!.fast.disabledReason === "model_not_allowed") state!.fast = { ...state!.fast, disabledReason: undefined };
    // What Claude said at the start was about the first model.
    state!.ultracode = { ...state!.ultracode, available: undefined };
    if (state!.modes.currentModeId === "auto" && modeForModel("auto", model) !== "auto") {
      try {
        const asked = modeForModel("auto", model);
        const answer = await control(cli.q!.setPermissionMode(asked as PermissionMode));
        recordMode(answer?.mode && offered(answer.mode) ? answer.mode : asked);
        if (!closed && !cli.gone) update({ sessionUpdate: "current_mode_update", currentModeId: state!.modes.currentModeId });
        warnAuto(state!.modes.currentModeId);
      } catch (e) {
        log("could not leave auto mode after the model switch", (e as Error).message);
      }
    }
    const after = effortAfterSwitch({ pinned, model, ultracode: state!.ultracode.enabled });
    pinned = after.pinned;
    try {
      if (after.flags) await control(cli.q!.applyFlagSettings(after.flags as Parameters<Query["applyFlagSettings"]>[0]));
      const applied = (await control(cli.q!.getSettings()))?.applied?.effort;
      state!.effort = currentEffort({ model, settings, applied, pinned });
    } catch (e) {
      log("could not read the effort after the model switch", (e as Error).message);
      state!.effort = "default";
    }
  }

  // A switch the person did not make here (a /model command, a refusal fallback).
  const externalModel = (name: string) => inOrder(async () => {
    const value = (state!.models.find((m) => m.value === name) ?? state!.models.find((m) => m.resolvedModel === name))?.value ?? name;
    if (value === state!.model) return;
    await modelChanged(value);
    publishOptions();
  });

  function reportFast(msg: { fast_mode_state?: string; fast_mode_disabled_reason?: string }) {
    const change = fastModeChange(state!.fast, msg.fast_mode_state, msg.fast_mode_disabled_reason);
    if (!change || !modelRow()?.supportsFastMode) return;
    const { notice, ...fast } = change;
    state!.fast = fast;
    if (notice) update(notice);
    publishOptions();
  }

  // --- the turns ---------------------------------------------------------------------------------------------------

  // After the turn's updates are through the bridge, so none comes after the turn's end.
  const afterUpdates = (end: () => void) => taken.then(() => setImmediate(end));

  function run(effects: Effect[]) {
    for (const effect of effects) {
      switch (effect.do) {
        case "resolve":
        case "reject": {
          const prompt = prompts.get(effect.uuid);
          prompts.delete(effect.uuid);
          if (!prompt) break;
          afterUpdates(() => (effect.do === "resolve" ? prompt.resolve(effect.outcome) : prompt.reject(effect.error)));
          break;
        }
        case "send":
          // The conversation may be another one than when the message was given.
          cli.input.push({ ...prompts.get(effect.uuid)!.message, session_id: sessionId });
          // After prompt() has returned; a held message's suggestion is spent when it goes.
          queueMicrotask(() => updates(translator.promptSent()));
          break;
        case "work":
          // A turn of Claude's own that failed: nothing gives what it left running a result.
          if (effect.error !== undefined) closeTurn(null, true);
          give({ t: "work", work: effect.work, ...(effect.error === undefined ? {} : { error: effect.error }) });
          break;
        case "interrupt":
          cli.q!.interrupt(effect.queued ? { cancelQueued: true } : undefined).catch((e) => log("interrupt failed", e.message));
          break;
        case "arm":
          clearTimeout(timers.get(effect.uuid));
          timers.set(effect.uuid, setTimeout(() => {
            log("no result for the stopped turn; taken as cancelled");
            run(cli.turns.overdue(effect.uuid));
          }, effect.ms));
          timers.get(effect.uuid)!.unref?.();
          break;
        case "disarm":
          clearTimeout(timers.get(effect.uuid));
          timers.delete(effect.uuid);
          break;
        case "close-cards":
          updates(translator.closeOpen(effect.text));
          break;
        case "close-turn":
          closeTurn(effect.uuid, effect.failed);
          break;
      }
    }
  }

  // --- what waits for the person -----------------------------------------------------------------------------------

  /** Takes back what waits; with `which`, only those requests. */
  function withdraw(which: (request: Waiting) => unknown = () => true) {
    for (const request of [...open.values()]) if (which(request)) request.withdraw();
  }

  // `failed`: the turn ended badly, so what its calls asked is not to be answered any more.
  function closeTurn(turn: string | null, failed?: boolean) {
    updates(translator.closeTurn(turn, failed));
    if (failed) withdraw((request) => request.call && translator.refused(request.call!));
  }

  /** Resolves with the answer, or with null when Claude Code or the agent withdrew the request. */
  function ask(kind: "p" | "q", signal: AbortSignal | undefined, event: Request): Promise<Answer | null> {
    const id = kind + ++requests;
    return new Promise<Answer | null>((resolve) => {
      const withdraw = () => {
        if (!open.delete(id)) return;
        give(kind === "p" ? { t: "permit_done", id, optionId: null } : { t: "question_done", id, action: "cancel" });
        resolve(null);
      };
      open.set(id, {
        kind,
        call: event.toolCallId ?? event.toolCall?.toolCallId,
        withdraw,
        settle: (answer) => {
          signal?.removeEventListener("abort", withdraw);
          resolve(answer);
        },
      });
      signal?.addEventListener("abort", withdraw, { once: true });
      give({ id, ...event });
    });
  }

  function answered(kind: "p" | "q", id: string, answer: Answer) {
    const request = open.get(id);
    if (request?.kind !== kind) return;
    open.delete(id);
    request.settle(answer);
  }

  // `of`: the process that asks. One that has ended gets no answer, also with another one running.
  const over = (signal: AbortSignal | undefined, of = cli) => closed || !!of.gone || !!signal?.aborted;
  // What a tool asks belongs to one Claude Code and to one conversation: gets a test of whether they are still there.
  function asker(signal: AbortSignal | undefined) {
    const of = cli, conversation = sessionId;
    return { of, expired: () => over(signal, of) || sessionId !== conversation };
  }

  // Claude Code asks and runs nothing for these, so no result ends their card. A request that goes away without an
  // answer ends it too, except at a stop: the stopped run's result closes it, with the other cards.
  const endCard = (toolCallId: string, allowed: boolean) => updates(translator.endCard(toolCallId, allowed));
  const dropCard = (toolCallId: string) => cli.turns.dropping() || endCard(toolCallId, false);

  async function askQuestions(toolInput: ToolInput, { toolUseID, signal, agentID }: Asker): Promise<PermissionResult> {
    const { expired } = asker(signal);
    updates(translator.permissionCard(toolUseID, "AskUserQuestion", toolInput, undefined, undefined, agentID));
    const confirm = toolUseID.startsWith("confirm_");
    const form = questionForm(toolInput);
    if (!form) {
      if (confirm) endCard(toolUseID, false);
      return { ...NO_QUESTIONS };
    }
    let allowed: boolean | null = null;
    try {
      const reply = await ask("q", signal, { t: "question", toolCallId: toolUseID, ...form });
      if (!reply || expired()) throw new Error(ABORTED);
      const result = questionResult(toolInput, reply.action!, reply.content, { reportUnanswered });
      allowed = result.behavior === "allow";
      return result;
    } finally {
      if (confirm) allowed === null ? dropCard(toolUseID) : endCard(toolUseID, allowed);
    }
  }

  // The one way a tool gets to run: an allow comes only from `decide`, for an option the person picked in this request.
  async function canUseTool(name: string, toolInput: ToolInput, asked: Asker): Promise<PermissionResult> {
    const { signal, toolUseID } = asked;
    const stopped: PermissionResult = { behavior: "deny", message: "The user cancelled this prompt.", toolUseID };
    const { of, expired } = asker(signal);
    if (closed || of.gone) return { behavior: "deny", message: "Session not found" };
    if (signal?.aborted) throw new Error(ABORTED);
    // Claude Code asks on another channel than its messages come on: after a stop, read what is there first, which may
    // show that the call is of a prompt sent since, or of stopped work.
    if (of.turns.dropping()) await new Promise(setImmediate);
    if (expired()) throw new Error(ABORTED);
    const barred = () => of.turns.dropping() || translator.refused(toolUseID);
    if (barred()) return stopped;
    if (name === "AskUserQuestion") return askQuestions(toolInput, asked);
    const card = toolCard(name, toolInput, { cwd });
    const preview = name === "Write" ? await writePreview(toolInput, cwd, readRegular) : undefined;
    // The preview was read from the disk: a stop or another conversation may have come meanwhile.
    if (expired()) throw new Error(ABORTED);
    if (barred()) return stopped;
    const request = permissionRequest(name, toolInput, asked, {
      cwd,
      home: homedir(), // not only HOME, which need not be set: Claude's own settings are there
      card: { ...card, ...(preview ? { content: preview } : {}) },
      availableModes: state!.modes.availableModes,
      prePlanMode,
    });
    updates(translator.permissionCard(toolUseID, name, toolInput, preview, undefined, asked.agentID));
    let reply: Answer | null, result: PermissionResult | undefined;
    try {
      reply = await ask("p", signal, { t: "permission", toolCall: request.toolCall, options: request.options });
      if (!reply?.optionId || expired()) throw new Error(ABORTED);
      // A stop or the turn's end may have come while the person answered.
      result = barred() ? stopped : request.decide(reply.optionId, { auto: modeForModel("auto", modelRow()) as Mode });
    } finally {
      if (name === "SandboxNetworkAccess") result ? endCard(toolUseID, result.behavior === "allow") : dropCard(toolUseID);
    }
    if (name === "ExitPlanMode") {
      if (result.behavior === "allow") {
        const mode = result.updatedPermissions?.find((u) => u.type === "setMode")?.mode;
        if (reply!.optionId === "exit-plan-auto" && mode !== "auto") warnAuto(mode!);
        if (mode) {
          recordMode(mode);
          update({ sessionUpdate: "current_mode_update", currentModeId: mode });
          publishOptions();
        }
      } else if (result.interrupt) of.turns.keepPlanning();
    }
    return result;
  }

  async function onElicitation(request: ElicitationRequest, { signal }: { signal?: AbortSignal } = {}): Promise<ElicitationResult> {
    const form = mcpForm(request);
    if (!form || over(signal) || cli.turns.dropping()) return { action: "cancel" };
    const reply = await ask("q", signal, { t: "question", toolCallId: null, ...form });
    return mcpResult(reply?.action ?? "cancel", reply?.content);
  }

  async function onUserDialog(dialog: UserDialogRequest, { signal }: { signal?: AbortSignal } = {}): Promise<RefusalAnswer | { behavior: "cancelled" }> {
    const form = refusalForm(dialog);
    if (!form || over(signal) || cli.turns.dropping()) return { behavior: "cancelled" };
    const reply = await ask("q", signal, { t: "question", toolCallId: null, ...form });
    return refusalResult(reply?.action ?? "cancel", reply?.content);
  }

  async function hook(hookInput: HookReport & { agent_id?: string; source?: string; to_model?: string }) {
    try {
      if (hookInput.hook_event_name === "PostModelSwitch") {
        const { agent_id, source, to_model } = hookInput;
        // Not before the hook is answered: the switch sends control requests of its own.
        if (!agent_id && source !== "sdk" && source !== "resume") {
          setImmediate(() => externalModel(to_model!).catch((e) => log("could not follow the model switch", e.message)));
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

  function system(msg: SystemFrame) {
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
      externalModel(msg.fallback_model!).catch((e) => log("could not follow the model switch", e.message));
    }
  }

  /** Resolves when the bridge has it. `error`: see clear(). */
  function announce(error?: string) {
    const told = give({
      t: "session", sessionId, cwd, agent: { name: "claude-agent-sdk", title: "Claude Agent", version },
      modes: state!.modes, models: null, configOptions: options(), ...(error === undefined ? {} : { error }),
    });
    // After the caller has returned.
    setImmediate(publishCommands);
    return told;
  }

  // Claude Code started a new conversation: a /clear, or work of its own such as leaving plan mode with a clear context.
  function moved(id: string) {
    updates(translator.closeOpen(CLEARED_CARD)); // still of the old session
    withdraw(); // its requests too
    left.add(sessionId);
    sessionId = id;
    resumable = false;
    translator.reset();
    translator.modelSwitched(modelRow() ?? { value: state!.model });
    if (switching === null) announce();
    else kept ??= [];
  }

  function handle(msg: Frame) {
    const { turns } = cli;
    // A late frame of a conversation that was left says nothing about this one. What answers a message of ours counts:
    // its echo, its lifecycle and the result that names it.
    const ours = prompts.has(msg.type === "command_lifecycle" ? msg.command_uuid : msg.uuid)
      || (msg.type === "result" && namedBy(msg).some((u) => prompts.has(u)));
    if (left.has(msg.session_id) && !ours) return;
    // A new id comes with these two; `conversation_reset` names another one.
    const names = msg.type === "result" || (msg.type === "system" && msg.subtype === "init");
    if (names && state && !msg.parent_tool_use_id && msg.session_id && msg.session_id !== sessionId && !left.has(msg.session_id)) moved(msg.session_id);
    if (msg.type === "stream_event" || msg.type === "assistant") cli.spoke = true;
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
  function drop(part: Process, error: Error) {
    part.gone ??= error;
    part.die(part.gone);
    withdraw();
    part.input.end();
    try { part.q?.close(); } catch (e) { log("close failed", (e as Error).message); }
    part.abortController.abort();
  }

  // A process ended by itself. The session stays: what waits for it is told, and the next message starts another one.
  function end(part: Process, error: Error) {
    if (closed || part.gone) return;
    log("Claude Code ended:", error.message);
    part.gone = error;
    part.die(error);
    part.input.end();
    // A start or a restart that fails says so itself.
    if (part.up) ended(part);
  }

  // What waited for a process that has ended is told.
  function ended(part: Process) {
    updates(translator.closeOpen(part.turns.stopping() ? CANCELLED_CARD : DIED_CARD));
    // Before the turns end: nothing is asked any more when the bridge hears of them and takes the next message.
    withdraw();
    const effects = part.turns.ended(died(part.gone!.message), died(part.gone!.message, false));
    run(effects.filter((e) => e.do !== "again").map((e): Effect => {
      if (e.do !== "work" || e.error === undefined || switching === null) return e;
      death = e.error; // clear() says it, in the conversation that is there then
      return { do: "work", work: e.work };
    }));
    for (const timer of timers.values()) clearTimeout(timer);
    const unsent = effects.filter((e) => e.do === "again").map((e) => e.uuid);
    if (unsent.length) resend(unsent).catch((e) => log("could not send what waited", e.message));
  }

  function take(msg: Frame) {
    try {
      handle(msg);
    } catch (e) {
      log("handler failed", e);
    }
  }

  async function read(part: Process) {
    try {
      for await (const msg of part.q as AsyncIterable<Frame>) {
        if (part.gone) continue;
        if (part.held) part.held.push(msg);
        else take(msg);
      }
      end(part, new Error("Claude Code process ended"));
    } catch (e) {
      end(part, e as Error);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    drop(cli, new Error("the session is closed"));
  }

  /** Starts `cli`'s process. `session`: { sessionId } of a new session, or { resume } of one with a transcript. */
  function spawn(session: Session, mode: string) {
    if (closed) throw new Error("the session is closed");
    const claude = installedClaude();
    log("claude cli:", claude ?? "(bundled with the SDK)");
    cli.q = query({
      prompt: cli.input,
      options: queryOptions({
        cwd, ...session, mode: mode as Mode, allowBypass, claude, env: process.env,
        canUseTool: canUseTool as CanUseTool, onElicitation, onUserDialog, hook: hook as HookCallback,
        abortController: cli.abortController, stderr,
      }),
    }) as Claude;
    // Read from the first moment, so a claude that dies at once fails the start and nothing hangs.
    read(cli);
  }

  /** What Claude Code says is in effect. Rejects when it skipped a settings file. */
  async function appliedSettings(): Promise<Report> {
    const report = await control(cli.q!.getSettings()).catch((e): Report => {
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
  async function relaunch(session: Session) {
    cli = newProcess();
    const part = cli;
    try {
      spawn(session, state!.modes.currentModeId);
      const init = await control(part.q!.initializationResult());
      const report = await appliedSettings();
      // What the person picked, which a new process does not know.
      const model = currentModel(state!.models, { settings, applied: report?.applied?.model, env: process.env });
      if (model !== state!.model) await control(part.q!.setModel(state!.model)).catch((e) => log("could not set the model again", e.message));
      const picked: [string, string | undefined][] = [["effort", pinned], ["fast", state!.fast.enabled ? "on" : undefined], ["ultracode", state!.ultracode.enabled ? "on" : undefined],
        ["agent", state!.agent === "default" ? undefined : state!.agent]];
      for (const [id, value] of picked) {
        if (value === undefined) continue;
        try {
          for (const flag of flagSettings(id, value, state!)) await control(part.q!.applyFlagSettings(flag as Parameters<Query["applyFlagSettings"]>[0]));
        } catch (e) {
          log("could not set", id, "again", (e as Error).message);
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
      drop(part, e as Error);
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

  // The next Claude Code for this session. One Error for all that wait for it: its text is to show once.
  async function restarted() {
    try {
      await restart();
    } catch (e) {
      throw ((e as { told?: Error }).told ??= Object.assign(new Error(`Claude Code could not be started again: ${reason(e).replace(/\.$/, "")}. Send a message to try again.`), { once: true, again: true }));
    }
  }

  // What waited when Claude Code ended was never sent: it goes to the next one, before what is given after it.
  async function resend(uuids: string[]) {
    const before = stops;
    let error: Error | undefined;
    try {
      await restarted();
      if (cli.gone) throw Object.assign(new Error(died(cli.gone.message)), { once: true, again: true });
    } catch (e) {
      error = e as Error;
    }
    for (const uuid of uuids) {
      const prompt = prompts.get(uuid)!;
      if (!error && !closed && stops === before) {
        run(cli.turns.add(uuid, prompt.options));
        continue;
      }
      prompts.delete(uuid);
      afterUpdates(() => (error ? prompt.reject(error) : prompt.resolve({ stopReason: "cancelled" })));
    }
  }

  // --- the start ---------------------------------------------------------------------------------------------------

  /** Which of `ids` a managed `deniedModels` blocks. Claude Code enforces that; this keeps them out of the list. */
  async function deniedIds(ids: string[], denied: string[]): Promise<Set<string>> {
    if (!ids.length || !denied.length) return new Set();
    const asked = ids.flatMap((id) => deniedSpellings(id).map((spelling): [string, string] => [id, spelling]));
    const { denied: hits } = await control(matchDeniedModels(asked.map(([, spelling]) => spelling), denied));
    return new Set(asked.filter((_, i) => hits[i]).map(([id]) => id));
  }

  /** What is stored of a session. What cannot be read is left out, and the session is resumed all the same. */
  async function readStored(id: string): Promise<Stored> {
    const read = async <T>(what: string, from: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await from();
      } catch (e) {
        log("could not read", what, (e as Error).message);
        return fallback;
      }
    };
    let messages = await read("the transcript", () => getSessionMessages(id) as Promise<StoredMessage[]>, []);
    const records = await read("the records of the transcript", async () => {
      const all: StoredRecord[] = [];
      await importSessionToStore(id, { append: async (_, batch) => void all.push(...batch as StoredRecord[]), load: async () => null }, { includeSubagents: false });
      return all;
    }, []);
    if (startsAtSummary(messages)) {
      const sessionStore = { append: async () => {}, load: async () => relinked(records) };
      messages = upTo(await read("the history before the compaction", () => getSessionMessages(id, { sessionStore }) as Promise<StoredMessage[]>, messages), messages);
    }
    const subagents = new Map<string, StoredMessage[]>();
    for (const agentId of await read("the subagents", () => listSubagents(id), [])) {
      const steps = await read("a subagent", () => getSubagentMessages(id, agentId) as Promise<StoredMessage[]>, []);
      const call = steps[0]?.parent_tool_use_id;
      if (call) subagents.set(call, [...(subagents.get(call) ?? []), ...steps]);
    }
    return { messages, records, subagents };
  }

  function transcript(stored: Stored) {
    try {
      return replay(stored, translator, { limitPrefixes: USAGE_LIMIT_ERROR_PREFIXES });
    } catch (e) {
      log("could not show the transcript", e);
      return [];
    }
  }

  // Not waited for: Claude Code can take tens of seconds over it. What a model request says afterwards counts.
  function showContext(part: Process) {
    const id = sessionId;
    part.q!.getContextUsage({ detail: "summary" }).then((context) => {
      if (closed || part.gone || part !== cli || sessionId !== id || part.spoke || part.turns.current() !== null) return;
      if (context?.totalTokens > 0) update({ sessionUpdate: "usage_update", used: context.totalTokens, size: context.rawMaxTokens });
    }).catch((e) => log("could not read the context", e.message));
  }

  /** `session`: as for spawn(). `stored`: of the one to resume. `notice`: to say once the session is there. */
  async function startSession(session: Session, stored: Stored | undefined, notice?: Omit<Notice, "seq">) {
    let resolved: Awaited<ReturnType<typeof resolveSettings>> | undefined;
    autoWarningDue = false;
    const resolve = async (more?: { serverManagedSettings: Settings }): Promise<Settings | undefined> => {
      try {
        resolved = await control(resolveSettings({ cwd, ...more } as Parameters<typeof resolveSettings>[0]));
        return filterEscalatingDefaultMode(resolved) ?? {};
      } catch (e) {
        log("could not resolve the settings", (e as Error).message);
      }
    };
    settings = (await resolve()) ?? {};
    const host = { root: (process.geteuid?.() ?? process.getuid?.()) === 0, sandbox: !!process.env.IS_SANDBOX };
    const spawned = startingMode(settings, host);
    allowBypass = spawned.allowBypass;
    const offers = (from: Parameters<typeof availableModes>[0], mode: string) => availableModes(from).some((m) => m.id === mode);
    // A resumed session stays in its mode, which can ask more than a new one's: else the person's choice would be undone.
    const recorded = stored ? lastMode(stored.records) : undefined;
    const first = recorded && offers(spawned, recorded) ? recorded : spawned.mode;
    spawn(session, first);
    const init = await control(cli.q!.initializationResult());
    const report = await appliedSettings();
    const policy = report?.sources?.find((s) => s.source === "policySettings")?.settings;
    // This process does not read the managed policy that the server sends: what Claude Code reports goes in as that.
    const withPolicy = policy === undefined ? undefined : await resolve({ serverManagedSettings: policy });
    // A policy that can't be applied can take away what is offered and narrow the mode: then every change is asked about.
    const unapplied = policy !== undefined && !withPolicy;
    let start = unapplied ? { mode: "default", builtInDefault: false, allowBypass: false, allowAuto: false }
      : underPolicy(spawned, settings, withPolicy, host);
    if (!unapplied && recorded && offers(start, recorded)) start = { ...start, mode: recorded, builtInDefault: false };
    const local = withPolicy ?? settings;
    settings = report?.effective && Object.keys(report.effective).length ? report.effective : local;

    // A managed allowlist owns the whole list; the others add up (resolveSettings has done that).
    const tiers = (resolved?.sources ?? []).filter((s) => s.source === "managed").map((s) => s.settings);
    const managed: Settings = Object.assign({}, ...tiers);
    const allowlist = managed.availableModels ?? local.availableModels;
    let models: Model[] = init.models ?? [];
    if (Array.isArray(allowlist)) {
      const entries = allowlistEntries(models, allowlist, { ...local.modelOverrides, ...managed.modelOverrides });
      const denied = await deniedIds(entries.flatMap((e) => e.ids), tiers.flatMap((t) => t.deniedModels ?? []));
      models = allowedModels(models, entries, process.env.ANTHROPIC_CUSTOM_MODEL_OPTION, denied);
    }
    let model = currentModel(models, { settings, applied: report?.applied?.model, env: process.env });
    // A pin that stands on a row Claude does not have (an id of the allowlist) is set, so that what runs is what shows.
    if (Array.isArray(allowlist) && model !== "default" && model === currentModel(models, { settings, env: process.env }) && !(init.models ?? []).some((m) => m.value === model)) {
      try {
        await control(cli.q!.setModel(model));
      } catch (e) {
        if (!(e as Error).message?.includes("blocked by a PreModelSwitch hook")) throw e;
        log("could not set the model", (e as Error).message);
        model = models[0].value;
      }
    }
    // Claude Code goes back to the model of the transcript: the one shown has to be it.
    const ran = stored && lastModel(stored.messages);
    const runs = (m: Model | undefined) => m?.value === ran || m?.resolvedModel === ran;
    if (ran && !runs(models.find((m) => m.value === model))) {
      model = (models.find((m) => m.value !== "default" && runs(m)) ?? models.find(runs))?.value ?? model;
    }
    const row = models.find((m) => m.value === model);
    const modes = availableModes(start);
    let mode: string = start.mode;
    if (!modes.some((m) => m.id === mode)) mode = "default";
    else if (modeForModel(mode, row) !== mode) {
      // A built-in default the model can't serve is nobody's choice: no warning and no wider mode.
      autoWarningDue = !start.builtInDefault && modeForModel(mode, row);
      mode = start.builtInDefault ? "default" : modeForModel(mode, row);
    }
    if (mode !== first) {
      const answer = await control(cli.q!.setPermissionMode(mode as PermissionMode));
      if (answer?.mode && modes.some((m) => m.id === answer.mode)) mode = answer.mode;
    } else if (modes.some((m) => m.id === init.current_permission_mode)) mode = init.current_permission_mode!;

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
    version = init.claude_code_version ?? "";
    // Nothing fails the start from here on: a second try would show the transcript twice. Each update is waited for, so
    // the session cannot overtake it.
    if (stored) for (const u of transcript(stored)) if (!closed) await update(u);
    if (closed) return;
    const part = cli;
    started = part.up = true;
    resumable = !!session.resume;
    if (notice) give(notice);
    const told = announce();
    const held = part.held ?? [];
    part.held = null;
    // Before the bridge has the session: it then knows of a turn of Claude's own before it sends what was typed.
    held.forEach(take);
    if (part.gone) ended(part);
    else if (stored) showContext(part);
    await told;
  }

  async function attempt(session: Session, stored?: Stored, notice?: Omit<Notice, "seq">) {
    sessionId = session.resume ?? session.sessionId!;
    cli = newProcess();
    if (session.resume) cli.held = [];
    try {
      await startSession(session, stored, notice);
    } catch (e) {
      // Also takes back a turn of Claude's own that was told, which would keep the bridge from ever ending.
      run(cli.turns.ended());
      drop(cli, e as Error);
      throw e;
    }
  }

  // A message for Claude Code: now, or after the turn that runs.
  async function send(content: SDKUserMessage["message"]["content"], options?: { awaited?: boolean }): Promise<TurnResult> {
    if (cli.gone || !cli.up) {
      const before = stops;
      await restarted();
      if (closed) throw new Error("the session is closed");
      if (cli.gone) throw Object.assign(new Error(died(cli.gone.message)), { once: true, again: true });
      if (stops !== before) return { stopReason: "cancelled" };
    }
    const uuid = randomUUID();
    // Typed by a person, which some of Claude Code's trust checks ask for.
    const message: SDKUserMessage = { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: sessionId, uuid, origin: { kind: "human" } };
    const turn = new Promise<TurnResult>((resolve, reject) => prompts.set(uuid, { resolve, reject, message, options }));
    run(cli.turns.add(uuid, options));
    queueMicrotask(() => {
      if (autoWarningDue) {
        warnAuto(autoWarningDue);
        autoWarningDue = false;
      }
    });
    return turn;
  }

  /** The name of the command of Claude Code's own that a text starts with; the person's own of a name takes its place. */
  function claudeCommand(text: string | undefined) {
    const name = /^\/(\S+)/.exec(text ?? "")?.[1];
    if (!name) return undefined;
    const row = commandList.find((c) => c.name === name) ?? commandList.find((c) => c.aliases?.includes(name));
    return (row ? row.builtin : OWN_TURN.includes(name)) ? name : undefined;
  }

  return {
    async start({ resume } = {}) {
      let notice: Omit<Notice, "seq"> | undefined;
      if (resume) {
        give({ t: "status", text: "Loading the previous session…" });
        const stored = await readStored(resume);
        if (closed) return;
        try {
          return await attempt({ resume }, stored);
        } catch (e) {
          if (closed) throw e;
          log("could not resume", (e as Error).message);
          notice = { t: "notice", text: `Could not resume the previous session (${reason(e)}). Started a new one.` };
        }
      }
      try {
        // A new id for each try: a claude that failed may have taken the last one.
        await attempt({ sessionId: randomUUID() }, undefined, notice);
      } catch (e) {
        throw Object.assign(new Error(reason(e)), { again: true });
      }
    },

    // Claude Code's own /clear, sent as a turn: it is held, stopped and failed like one.
    async clear({ mode, text = "/clear" }) {
      const old = sessionId;
      switching = old;
      death = undefined;
      let outcome: TurnResult, failure: unknown;
      try {
        outcome = await send([{ type: "text", text }], { awaited: true });
      } catch (e) {
        failure = e;
      }
      if (sessionId !== old) {
        const want = mode();
        if (want && want !== state!.modes.currentModeId && offered(want)) {
          await inOrder(() => selectMode(want)).catch((e) => log("could not keep the mode after /clear", e.message));
        }
      }
      // No await from here to the session event or the rejection: no frame is read in between.
      const ahead = kept ?? [];
      kept = null;
      switching = null;
      if (sessionId === old) {
        // The old conversation stays, and an end that no message told is said in it, before the refusal.
        if (death !== undefined && !failure) await give({ t: "work", work: "none", error: death });
        if (failure) throw Object.assign(failure as Error, { failed: true });
        throw new Error(outcome?.stopReason === "cancelled" ? "it was stopped before it ran" : "Claude Code did not start a new conversation");
      }
      // With a new conversation there, what became of the turn no longer counts. Claude Code may have ended after it
      // began it: that one is the session, and the end is said in it.
      const told = announce(death ?? (cli.gone ? (failure as Error | undefined)?.message : undefined));
      for (const later of ahead) later();
      // What was kept can ask something, which hc hears before the end: a work event behind it holds the end's word.
      if (cli.gone) give({ t: "work", work: "none" });
      await told;
    },

    async prompt(blocks) {
      if (closed) throw new Error("the session is closed");
      let first = true;
      const content = blocks.map((b): ContentBlock => {
        if (b.type === "image") return { type: "image", source: { type: "base64", media_type: b.mimeType as ImageType, data: b.data } };
        if (b.type !== "text") throw new Error(`cannot send a ${(b as { type: string }).type}`);
        const text = first ? rewritePrompt(b.text) : b.text;
        first = false;
        return { type: "text", text };
      });
      return send(content);
    },

    ownTurn: (text) => claudeCommand(text) !== undefined,
    clears: (text) => (NEW_CONVERSATION as (string | undefined)[]).includes(claudeCommand(text)),
    switching: () => switching !== null,
    workToCome: () => coming > 0,

    stop() {
      stops++;
      if (!cli.q || cli.gone || closed) return;
      run(cli.turns.stop());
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
        const mode = await selectMode(value as string);
        update({ sessionUpdate: "current_mode_update", currentModeId: mode });
        return options();
      }
      // Throws for an option or a value that is not listed.
      const flags = flagSettings(configId, value as string, state!);
      if (configId === "model") {
        await control(cli.q!.setModel(value as string));
        await modelChanged(value as string);
        return options();
      }
      for (const flag of flags) await control(cli.q!.applyFlagSettings(flag as Parameters<Query["applyFlagSettings"]>[0]));
      if (configId === "effort") {
        state!.effort = value as string;
        pinned = value === "default" ? undefined : value as string;
      } else if (configId === "fast") state!.fast = { ...state!.fast, enabled: value === "on" };
      else if (configId === "ultracode") state!.ultracode = { ...state!.ultracode, enabled: value === "on" };
      else if (configId === "agent") state!.agent = value as string;
      return options();
    }),

    close,
  };
}
