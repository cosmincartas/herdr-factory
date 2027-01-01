// Claude Code's messages, as the SDK gives them, to the updates of the session. Pure. It keeps what streamed, which
// cards are out and the task list. Mode, model and command changes are not here. The rules are those of the Claude
// ACP adapter (Apache-2.0, Zed Industries).

import { isApiError } from "./sdk-failures.ts";
import { finalChange, isAgentTool, planEntries, textContent, toolCard, toolResult } from "./sdk-tools.ts";
import type { AgentChunkUpdate, AgentSessionUpdate, AgentToolCallUpdate, AgentToolContent } from "./agent.ts";
import type { ChangeResponse, ContentBlock, ResultContent, Source, Structured, ToolInput } from "./sdk-tools.ts";

type Update = AgentSessionUpdate;

// --- Claude Code's messages, by the fields that are read -------------------------------------------------------------

export type Block = ContentBlock & {
  id?: string;
  name?: string;
  input?: ToolInput;
  tool_use_id?: string;
  content?: ResultContent;
  is_error?: boolean;
  thinking?: string;
  signature?: string;
};
type ToolUse = Block & { id: string; name: string; input: ToolInput };

export type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number };
type PartialUsage = { [K in keyof Usage]?: number | null };

export type AssistantMessage = {
  id?: string;
  model?: string;
  content: Block[];
  usage?: PartialUsage;
  stop_reason?: string | null;
  stop_details?: { explanation?: string } | null;
};
export type UserMessage = { role?: string; model?: string; content: string | Block[] };

type StreamEvent =
  | { type: "message_start"; message: { id: string; model?: string; usage?: PartialUsage } }
  | { type: "message_delta"; usage: PartialUsage & { output_tokens: number } }
  | { type: "content_block_start"; index: number; content_block: Block }
  | { type: "content_block_delta"; index: number; delta: { type: string; text?: string; thinking?: string; signature?: string } }
  | { type: "content_block_stop" | "message_stop" };

type Base = {
  uuid?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  user_message_uuid?: string;
  user_message_uuids?: string[];
  error?: string;
};

type StreamFrame = Base & { type: "stream_event"; event: StreamEvent };
type AssistantFrame = Base & {
  type: "assistant";
  message: AssistantMessage;
  supersedes?: string[];
  is_api_error_message?: boolean;
  tool_use_result?: unknown;
};
type UserFrame = Base & { type: "user"; message: UserMessage; isReplay?: boolean; tool_use_result?: unknown };
export type ResultFrame = Base & {
  type: "result";
  subtype: string;
  result?: string;
  is_error?: boolean;
  stop_reason?: string | null;
  terminal_reason?: string;
  permission_denials?: { auto_mode_unchecked?: unknown }[];
  errors?: string[];
  usage?: Usage;
  modelUsage?: Record<string, { contextWindow?: number }>;
  total_cost_usd: number;
  origin?: { kind: string };
  api_error?: string;
  api_error_status?: number | null;
  fast_mode_state?: string;
  fast_mode_disabled_reason?: string;
};
/** A `system` message of any subtype: a field is there in the subtypes that have it. */
export type SystemFrame = Base & {
  type: "system";
  subtype: string;
  level?: string;
  content?: string;
  tool_use_id?: string;
  attempt?: number;
  max_retries?: number;
  error_status?: number | null;
  retracted_message_uuids?: string[];
  refused_user_message_uuid?: string | null;
  api_refusal_explanation?: string | null;
  api_refusal_category?: string | null;
  original_model?: string;
  fallback_model?: string;
  direction?: string;
  scope?: string;
  decision_reason?: string;
  message?: string;
  status?: string | null;
  compact_result?: string;
  compact_error?: string;
  compact_metadata?: { post_tokens?: number };
  task_type?: string;
  task_id?: string;
  is_backgrounded?: boolean;
  summary?: string;
  summary_is_report?: boolean;
  state?: string;
  capabilities?: string[];
  permissionMode?: string;
  terminal_slash_commands?: string[];
  commands?: { name: string; description?: string; argumentHint?: string | string[]; builtin?: boolean; aliases?: string[] }[];
  fast_mode_state?: string;
  fast_mode_disabled_reason?: string;
};
type PromptSuggestionFrame = Base & { type: "prompt_suggestion"; suggestion?: string };
type LifecycleFrame = Base & { type: "command_lifecycle"; command_uuid: string; state: string };

/** One message of the SDK. */
export type Frame = StreamFrame | AssistantFrame | UserFrame | ResultFrame | SystemFrame | PromptSuggestionFrame | LifecycleFrame;

/** The input of a PostToolUse, TaskCreated or TaskCompleted hook, by the fields that are read. */
export type HookReport = {
  hook_event_name: string;
  tool_use_id?: string;
  tool_name?: string;
  tool_response?: ChangeResponse;
  task_id?: string;
  task_subject?: string;
};

// --- what the translator keeps ---------------------------------------------------------------------------------------

/** The turn that opened a call: its message's uuid, null for Claude Code's own, SUBAGENT for a subagent's. */
type Turn = string | null | typeof SUBAGENT;
type Call = {
  name: string;
  input: ToolInput | undefined;
  shown: boolean;
  open: boolean;
  ran: boolean;
  pinned: boolean;
  turn: Turn;
  over: "closed" | "dropped" | null;
  denied?: boolean;
  background?: boolean;
  reported?: boolean;
  parent?: string;
};
type Task = { subject: string; status: string; activeForm?: string };
type ListedTask = { id: string; subject: string; status: string };
/** What a result of a task tool can say. */
type TaskData = { task?: { id?: string; subject?: string }; success?: boolean; taskId?: string; tasks?: ListedTask[] };
type Streamed = { index: number; type: "text" | "thinking"; text: string; held?: number };
type Compaction = { id: string; open: boolean };

/** The turn of a subagent's calls: no turn's end counts or closes them, their subagent's does. */
export const SUBAGENT = Symbol("subagent");

// The window Claude Code assumes for a model it does not know, until a result says the model's own.
const DEFAULT_WINDOW = 1_000_000;
// Thinking that takes longer than this is reasoning, not narration (see isNarration).
const NARRATION_MS = 250;
const NOT_RUN = "Claude stopped this tool call before it ran.";
const NO_RESULT = "Claude ended the turn without returning a result for this tool.";
const NOT_COMPACTED = "Compaction failed: the turn ended before it finished.";
const RETRACTED = "Claude Code replaced the response that made this tool call, and stopped the call. If it had started, some of its effects may have happened.";

const isToolUse = (block: Block): block is ToolUse => block.type === "tool_use" || block.type === "server_tool_use" || block.type === "mcp_tool_use";
const isTaskTool = (name: string) => name === "TaskCreate" || name === "TaskUpdate" || name === "TaskList" || name === "TaskGet";
// These are the plan, not cards.
const isPlanTool = (name: string) => name === "TodoWrite" || isTaskTool(name);
// Claude Code asks for these and runs nothing, so no result ends their card: the agent does.
const isPermissionOnly = (id: string, name: string) => name === "SandboxNetworkAccess" || id.startsWith("confirm_");

// Narration is the server's summary of the prose between tool calls, sent as a thinking block. Only the signature
// tells: protobuf field 2, its field 1, that one's field 8 names the kind.
function isNarration(signature: string | undefined) {
  let bytes: Buffer = Buffer.from(signature ?? "", "base64");
  for (const field of [2, 1, 8]) bytes = bytesField(bytes, field);
  return bytes.toString() === "narration";
}

function bytesField(message: Buffer, field: number) {
  let pos = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; pos < message.length; shift += 7) {
      const byte = message[pos++];
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) break;
    }
    return value;
  };
  while (pos < message.length) {
    const key = varint();
    if (key % 8 === 0) varint();
    else if (key % 8 === 2) {
      const length = varint();
      if (key >> 3 === field) return message.subarray(pos, pos + length);
      pos += length;
    } else break;
  }
  return message.subarray(0, 0);
}

// What a tool's result says in words, for when it comes without a structured one.
const texts = (values: unknown[]) => (values.flat(2) as (string | { text?: string } | undefined)[]).map((b) => (typeof b === "string" ? b : b?.text)).filter((t) => typeof t === "string").map((t) => t.trim());

/** The tasks of a TaskList's text, or undefined when it is something else. */
function listedTasks(text: string): ListedTask[] | undefined {
  if (text === "No tasks found") return [];
  const tasks: ListedTask[] = [];
  for (const line of text.split("\n")) {
    const match = /^#(\S+) \[(pending|in_progress|completed)\] (.+)$/.exec(line);
    if (!match) return undefined;
    let subject = match[3].replace(/(?<=.) \[blocked by #[^\],]+(?:, #[^\],]+)*\]$/, "");
    subject = subject.replace(/(?<=.) \([^()]*\)$/, ""); // the owner
    tasks.push({ id: match[1], subject, status: match[2] });
  }
  return tasks;
}

function noticeText(text: string, fallback: string): { title: string; description?: string } {
  const plain = text
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(?<![\w`])`([^`\n]+)`(?![\w`])/g, "$1")
    .trim();
  if (!plain) return { title: fallback };
  const end = plain.search(/\r?\n/);
  const first = end === -1 ? plain : plain.slice(0, end).trimEnd();
  const rest = end === -1 ? "" : plain.slice(end).trim();
  if (first.length > 256) return { title: fallback, description: plain };
  return rest ? { title: first, description: rest } : { title: first };
}

const sameText = (text: string) => text.trim().replace(/\s+/g, " ");

function fallbackNotice(msg: SystemFrame) {
  const local = msg.scope === "local";
  const outcome = msg.direction !== "revert" && !local ? `The session will continue on ${msg.fallback_model}.`
    : local ? `Only that response came from ${msg.fallback_model}; the session stays on ${msg.original_model}.`
      : `The session stays on ${msg.original_model}.`;
  const category = msg.api_refusal_category ? ` (${msg.api_refusal_category})` : "";
  const summary = `${msg.original_model} declined this request${category}; retried with ${msg.fallback_model}. ${outcome}`;
  const why = msg.api_refusal_explanation || undefined;
  if (summary.length > 256) return { title: "Model fallback", description: why ? `${summary}\n\n${why}` : summary };
  return { title: summary, ...(why ? { description: why } : {}) };
}

const counts = (usage?: PartialUsage): Usage => ({
  input_tokens: usage?.input_tokens ?? 0,
  output_tokens: usage?.output_tokens ?? 0,
  cache_read_input_tokens: usage?.cache_read_input_tokens ?? 0,
  cache_creation_input_tokens: usage?.cache_creation_input_tokens ?? 0,
});
const total = (u: Usage) => u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;

// The key of `modelUsage` is the resolved id, such as "name[1m]" for the message's "name": the longest common start.
function windowOf(modelUsage: ResultFrame["modelUsage"], model: string) {
  let best: { contextWindow?: number } | undefined, length = 0;
  for (const [key, usage] of Object.entries(modelUsage ?? {})) {
    let n = 0;
    while (n < key.length && n < model.length && key[n] === model[n]) n++;
    if (n > length) [best, length] = [usage, n];
  }
  return best?.contextWindow;
}

// A tool result is structured, or JSON in its text.
function parsed(value: unknown, fits: (v: TaskData) => unknown): TaskData | undefined {
  const parse = (text: string) => { try { return JSON.parse(text); } catch { return undefined; } };
  const texts = typeof value === "string" ? [value] : Array.isArray(value) ? value.map((b) => b?.text) : [];
  return [value as TaskData, ...texts.map(parse)].find((v) => v && typeof v === "object" && fits(v));
}

export function createTranslator({ cwd, currentTurn = () => null }: { cwd?: string; currentTurn?: () => string | null } = {}) {
  // Every tool call of the session by id: { name, input, shown, open, ran, pinned, turn, over }. `turn`: the one that
  // opened it. `open`: its card waits for a result. `over`: "closed", ended for good without one, or "dropped", made by
  // stopped work and never shown. `parent`: the call of the subagent that made it. A subagent's own call can have
  // `background`: launched, its end comes as a notification of its task; `reported`: that end came.
  // `compaction`: the card of the turn's last compaction, { id, open }.
  let compaction: Compaction | undefined, compactError: string | undefined;
  const agents = new Map<string | undefined, string | undefined>(); // a subagent's id -> the id of the call that launched it
  let calls: Map<string, Call>, tasks: Map<string, Task>, streamed: Streamed[], messageId: string | undefined, usage: Usage | null,
    used: number | null, size: number, model: string | null, suggestion: string | null, expecting: boolean, delivered: boolean,
    notices: string[], noticed: Set<string | undefined>, explanation: string | undefined, retrying: boolean;
  const made = new Map<string, string[]>(); // uuid of an assistant message -> the ids of its calls, for when Claude Code takes it back
  const windows = new Map<string | null | undefined, number>(); // model -> the window its results reported

  function reset() {
    calls = new Map();
    tasks = new Map();
    streamed = [];
    messageId = undefined;
    usage = null;
    used = null;
    size = DEFAULT_WINDOW;
    model = null;
    suggestion = null;
    expecting = false;
    noticed = new Set();
    made.clear();
    agents.clear();
    compaction = compactError = undefined;
    turnOver();
  }
  function turnOver() {
    delivered = false;
    compactError = undefined;
    notices = [];
    explanation = undefined;
    retrying = false;
  }
  reset();

  function chunk(sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk", content: AgentChunkUpdate["content"], id: string | undefined): Update {
    if (sessionUpdate === "agent_message_chunk") delivered = true;
    return { sessionUpdate, content, ...(id ? { messageId: id } : {}) };
  }
  const say = (text: string, id: string | undefined) => chunk("agent_message_chunk", { type: "text", text }, id);
  const thought = (text: string, narration: boolean, id: string | undefined) => chunk(narration ? "agent_message_chunk" : "agent_thought_chunk", { type: "text", text }, id);
  const notice = (severity: string, rest: { title: string; description?: string }): Update => ({ sessionUpdate: "notice", severity, ...rest });

  function suggest(text: string | null): Update[] {
    if (text === suggestion) return [];
    suggestion = text;
    return [{ sessionUpdate: "prompt_suggestions_update", suggestions: text === null ? [] : [{ prompt: [{ type: "text", text }] }] }];
  }

  /** A prompt goes out or a turn starts: the suggestion is spent. */
  function promptSent() {
    expecting = false;
    return suggest(null);
  }

  function plan(): Update {
    return {
      sessionUpdate: "plan",
      entries: [...tasks.values()].map((t) => ({
        content: t.status === "in_progress" && t.activeForm ? t.activeForm : t.subject, status: t.status, priority: "medium",
      })),
    };
  }

  function entry(id: string, name: string, input: ToolInput | undefined, turn: Turn = currentTurn()) {
    let call = calls.get(id);
    if (!call) calls.set(id, (call = { name, input, shown: false, open: false, ran: false, pinned: false, turn, over: null }));
    else call.input = input;
    return call;
  }

  function newCard(id: string, call: Call, content?: AgentToolContent[]): Update {
    const card = toolCard(call.name, call.input!, { cwd });
    call.shown = true;
    call.open = true;
    return { sessionUpdate: "tool_call", toolCallId: id, name: call.name, status: "pending", rawInput: call.input, ...card, ...(content ? { content } : {}) };
  }

  /** The complete block of a tool use. */
  function toolUse(block: ToolUse): Update[] {
    const call = entry(block.id, block.name, block.input);
    // A server tool has run or not by itself: nothing of it can be missing.
    call.ran ||= block.type !== "server_tool_use";
    // Streamed by stopped work, completed after its window: shown, and of this turn, but it still may not run.
    if (call.over === "dropped") Object.assign(call, { over: null, denied: true, turn: currentTurn() });
    if (block.name === "TodoWrite") return Array.isArray(block.input?.todos) ? [{ sessionUpdate: "plan", entries: planEntries(block.input.todos) }] : [];
    if (isTaskTool(block.name)) return [];
    if (!call.shown) return [newCard(block.id, call)];
    const { content, ...card } = toolCard(call.name, call.input!, { cwd });
    // The preview of a permission stays the content.
    return [{ sessionUpdate: "tool_call_update", toolCallId: block.id, rawInput: block.input, ...card, ...(call.pinned ? {} : { content }) }];
  }

  // `values`: the structured result, and the content for when there is none.
  function applyTask(call: Call, values: unknown[]) {
    const { name, input } = call;
    const found = (fits: (v: TaskData) => unknown) => values.map((v) => parsed(v, fits)).find(Boolean);
    if (name === "TaskCreate") {
      let task: TaskData["task"] = found((v) => typeof v.task?.id === "string")?.task;
      if (!task) {
        const line = texts(values).map((t) => /^Task #(\S+) created successfully: (.+)$/.exec(t)).find(Boolean);
        if (line) task = { id: line[1], subject: line[2] };
      }
      if (!task || !input) return false;
      tasks.set(task.id!, { subject: task.subject ?? input.subject!, status: "pending", activeForm: input.activeForm });
      return true;
    }
    if (name === "TaskUpdate") {
      const out = found((v) => typeof v.success === "boolean" && typeof v.taskId === "string");
      if (out && !(out.success && out.taskId === input?.taskId)) return false;
      if (!out && texts(values).some((t) => /^Task #\S+ not found$/.test(t) || (t === "Failed to delete task" && input?.taskId))) return false;
      if (!input?.taskId) return true;
      if (input.status === "deleted") tasks.delete(input.taskId);
      else {
        const old = tasks.get(input.taskId);
        const subject = input.subject ?? old?.subject;
        if (subject) tasks.set(input.taskId, { subject, status: input.status ?? old?.status ?? "pending", activeForm: input.activeForm ?? old?.activeForm });
      }
      return true;
    }
    if (name === "TaskList") {
      const list = found((v) => Array.isArray(v.tasks))?.tasks ?? texts(values).map(listedTasks).find(Boolean);
      if (!list) return false;
      const old = new Map(tasks);
      tasks.clear();
      for (const t of list) tasks.set(t.id, { subject: t.subject, status: t.status, activeForm: old.get(t.id)?.activeForm });
      return true;
    }
    return false;
  }

  function results(msg: AssistantFrame | UserFrame): Update[] {
    const blocks = Array.isArray(msg.message.content) ? msg.message.content.filter((b) => b.tool_use_id) : [];
    // `tool_use_result` has no id: it describes the one result of its message.
    const structured = blocks.length === 1 ? msg.tool_use_result as Structured | undefined : undefined;
    const out: Update[] = [];
    for (const block of blocks) {
      const id = block.tool_use_id!;
      const call = calls.get(id);
      if (!call || call.over || call.reported) continue;
      call.open = false;
      const status = block.is_error ? "failed" : "completed";
      // A permission made a card for a tool that is the plan.
      if (isPlanTool(call.name)) {
        if (call.shown) out.push({ sessionUpdate: "tool_call_update", toolCallId: id, status, rawOutput: block.content });
        // A subagent's tasks are not the plan.
        if (isTaskTool(call.name) && !block.is_error && call.turn !== SUBAGENT && applyTask(call, [structured, block.content])) out.push(plan());
      } else if (call.shown) {
        // The result of a subagent in the background says that it was launched, not that it ended.
        call.background = isAgentTool(call.name) && !block.is_error && (call.background || structured?.isAsync === true);
        out.push({ sessionUpdate: "tool_call_update", toolCallId: id, ...toolResult(call.name, call.input, block, structured), ...(call.background ? { status: "in_progress" } : {}) });
        if (!call.background) out.push(...closeChildren(id, NO_RESULT));
      }
      // A late hook needs the name only.
      call.input = undefined;
    }
    return out;
  }

  // The calls of a subagent that still wait end with its card: nothing more comes for them.
  const closeChildren = (parent: string, text: string): Update[] => [...calls]
    .filter(([, call]) => call.parent === parent && call.open)
    .flatMap(([id, call]) => close(id, call, call.ran ? text : NOT_RUN));

  function close(id: string, call: Call, text: string): Update[] {
    call.open = call.background = false;
    call.over = "closed";
    return [{ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed", content: [textContent(text)] }, ...closeChildren(id, text)];
  }

  /** The end of a subagent, as its task tells it: the card of a background one ends here, with the report. */
  function taskEnded(msg: SystemFrame): Update[] {
    const id = msg.tool_use_id!;
    const call = calls.get(id);
    // A foreground one's own result follows.
    if (!call?.shown || call.over || !isAgentTool(call.name) || (call.open && !call.background)) return [];
    call.open = call.background = false;
    call.reported = true;
    const report = msg.summary_is_report && msg.summary ? { content: [textContent(msg.summary)] } : {};
    return [{ sessionUpdate: "tool_call_update", toolCallId: id, status: msg.status === "completed" ? "completed" : "failed", ...report }, ...closeChildren(id, NO_RESULT)];
  }

  function startCompaction(msg: SystemFrame): Update[] {
    // It says so again while it runs.
    if (compaction?.open) return [];
    compaction = { id: "compact-" + msg.uuid, open: true };
    delivered = true;
    return [{ sessionUpdate: "tool_call", toolCallId: compaction.id, title: "Compact conversation", kind: "think", status: "in_progress" }];
  }

  // A compaction can tell its end alone, and then again with its boundary.
  function endCompaction(msg: Frame | undefined, status: string, text?: string): Update[] {
    const content = text ? { content: [textContent(text)] } : {};
    if (!compaction) {
      compaction = { id: "compact-" + msg!.uuid, open: false };
      delivered = true;
      return [{ sessionUpdate: "tool_call", toolCallId: compaction.id, title: "Compact conversation", kind: "think", status, ...content }];
    }
    if (!compaction.open) return [];
    compaction.open = false;
    return [{ sessionUpdate: "tool_call_update", toolCallId: compaction.id, status, ...content }];
  }

  /** Ends every card that has no result, so none stays running. */
  function closeOpen(text: string) {
    const out: Update[] = compaction?.open ? endCompaction(undefined, "failed", text) : [];
    // A subagent comes before its calls, and closes them with itself.
    for (const [id, call] of calls) if (call.open || call.background) out.push(...close(id, call, call.ran ? text : NOT_RUN));
    streamed = [];
    turnOver();
    return out;
  }

  /** The end of a permission-only card (see isPermissionOnly). */
  function endCard(id: string, allowed: boolean): Update[] {
    const call = calls.get(id);
    if (!call?.open) return [];
    call.open = false;
    return [{ sessionUpdate: "tool_call_update", toolCallId: id, status: allowed ? "completed" : "failed" }];
  }

  // The open calls of a turn that a result has to end.
  const owed = (turn: Turn) => [...calls].filter(([id, call]) => call.open && call.turn === turn && !isPermissionOnly(id, call.name));

  /** The ids of the calls of a turn that Claude Code ran and has given no result for. */
  const unfinished = (turn: Turn) => owed(turn).filter(([, call]) => call.ran).map(([id]) => id);

  /**
   * Ends the cards of a turn that has ended: none of them gets a result now. `failed`: the turn ended badly, and the
   * cards that only ask end with it.
   */
  const closeTurn = (turn: Turn, failed = false): Update[] => [
    ...(compaction?.open ? endCompaction(undefined, "failed", NOT_COMPACTED) : []),
    ...[...calls]
      .filter(([id, call]) => call.open && call.turn === turn && (failed || !isPermissionOnly(id, call.name)))
      .flatMap(([id, call]) => close(id, call, call.ran ? NO_RESULT : NOT_RUN)),
  ];

  /** Ends the cards of the calls that were streamed and never made: no later message completes them. */
  const closeAbandoned = () => [...calls]
    .filter(([id, call]) => call.open && !call.ran && typeof call.turn !== "symbol" && !isPermissionOnly(id, call.name))
    .flatMap(([id, call]) => close(id, call, NOT_RUN));

  /** A message of stopped work, which is not shown: its calls are not to run. */
  function drop(msg: StreamFrame | AssistantFrame) {
    const blocks = msg.type === "stream_event"
      ? (msg.event.type === "content_block_start" ? [msg.event.content_block] : [])
      : (Array.isArray(msg.message?.content) ? msg.message.content : []);
    for (const block of blocks) {
      if (isToolUse(block) && !calls.has(block.id)) entry(block.id, block.name, undefined).over = "dropped";
    }
  }

  /** True for a call that may not run: its card has ended for good, or stopped work made it. */
  const refused = (id: string) => !!(calls.get(id)?.over || calls.get(id)?.denied);
  /** True for a call whose card takes nothing more. */
  const over = (id: string) => !!calls.get(id)?.over;

  // The calls of the messages that Claude Code takes back get no result. `own`: those the message makes again.
  function retract(uuids: string[] | undefined, own: string[] = []) {
    const out: Update[] = [];
    for (const uuid of uuids ?? []) {
      for (const id of made.get(uuid) ?? []) {
        const call = calls.get(id);
        if (call?.open && !own.includes(id)) out.push(...close(id, call, RETRACTED));
      }
      made.delete(uuid);
    }
    return out;
  }

  function context(next: Usage): Update[] {
    usage = next;
    const sum = total(usage);
    if (sum === used) return [];
    used = sum;
    return [{ sessionUpdate: "usage_update", used, size }];
  }

  // Thinking is held while it can be narration: that goes out as the reply, which only the signature at its end tells.
  function delta(event: Extract<StreamEvent, { type: "content_block_delta" }>): Update[] {
    const { index, delta: d } = event;
    const last = streamed.at(-1);
    if (d.type === "signature_delta") {
      if (last?.type !== "thinking" || last.index !== index || !last.text) return [];
      const narration = isNarration(d.signature);
      // Narration that came too slowly went out as a thought: it goes out again, as the reply.
      if (last.held === undefined && !narration) return [];
      last.held = undefined;
      return [thought(last.text, narration, messageId)];
    }
    const type = d.type === "text_delta" ? "text" : d.type === "thinking_delta" ? "thinking" : null;
    const text = type === "text" ? d.text : d.thinking;
    if (!type || !text) return [];
    let block = last;
    if (block?.index === index && block.type === type) block.text += text;
    else streamed.push((block = { index, type, text: text! }));
    if (type === "text") return [say(text, messageId)];
    if (block.held === undefined) return [thought(text, false, messageId)];
    if (performance.now() - block.held < NARRATION_MS) return [];
    block.held = undefined;
    return [thought(block.text, false, messageId)];
  }

  function stream({ event }: StreamFrame): Update[] {
    switch (event.type) {
      case "message_start": {
        streamed = [];
        messageId = event.message.id;
        if (event.message.model && event.message.model !== "<synthetic>") model = event.message.model;
        expecting = false;
        return context(counts(event.message.usage));
      }
      case "message_delta": {
        // Cumulative; only the output count is always there.
        const before = usage ?? counts();
        const now = event.usage;
        return context({
          input_tokens: now.input_tokens ?? before.input_tokens,
          output_tokens: now.output_tokens,
          cache_read_input_tokens: now.cache_read_input_tokens ?? before.cache_read_input_tokens,
          cache_creation_input_tokens: now.cache_creation_input_tokens ?? before.cache_creation_input_tokens,
        });
      }
      case "content_block_start": {
        const block = event.content_block;
        if (block.type === "thinking") streamed.push({ index: event.index, type: "thinking", text: "", held: performance.now() });
        if (!isToolUse(block) || isPlanTool(block.name)) return [];
        const call = entry(block.id, block.name, block.input);
        return call.shown ? [] : [newCard(block.id, call)];
      }
      case "content_block_delta":
        return delta(event);
      default:
        return [];
    }
  }

  const saysCompactError = (content: Block[] | undefined) => content?.length === 1 && content[0].text?.trim().replace(/^Error: /, "") === compactError!.trim();

  // The complete message repeats what streamed: only what did not goes out, and all of it when nothing streamed.
  function assistant(msg: AssistantFrame): Update[] {
    if (isApiError(msg)) return retract(msg.supersedes);
    const { message } = msg;
    // Claude Code says a failed compaction once more as a message of its own.
    if (compactError && saysCompactError(message.content)) {
      compactError = undefined;
      return [];
    }
    if (message.model && message.model !== "<synthetic>") {
      usage = counts(message.usage);
      used = total(usage);
      model = message.model;
    }
    if (message.stop_reason === "refusal") explanation = message.stop_details?.explanation ?? explanation;
    const id = message.id || msg.uuid;
    const shown = streamed.filter((b) => b.held === undefined);
    const sameMessage = message.id && message.id === messageId;
    const uses = (Array.isArray(message.content) ? message.content : []).filter(isToolUse);
    const ids = uses.map((b) => b.id);
    const out = retract(msg.supersedes, ids);
    if (msg.uuid && ids.length) made.set(msg.uuid, ids);
    let pos = 0;
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "text" || block.type === "thinking") {
        let text = block[block.type] ?? "";
        if (!text) continue;
        const sent = shown[pos];
        // Claude Code can rewrite a block after it streamed; with the same message id it is the same block.
        const starts = sent && text.startsWith(sent.text);
        if (sent?.type === block.type && (starts || sameMessage)) {
          pos++;
          text = starts ? text.slice(sent.text.length) : "";
          if (!text) continue;
        }
        out.push(block.type === "text" ? say(text, id) : thought(text, isNarration(block.signature), id));
      } else if (block.type === "image") {
        const { source } = block as Block & { source: Source };
        out.push(chunk("agent_message_chunk", { type: "image", data: source.data ?? "", mimeType: source.media_type ?? "" }, id));
      } else if (isToolUse(block)) out.push(...toolUse(block));
    }
    streamed = [];
    return [...out, ...results(msg)];
  }

  // A subagent's messages come whole, never streamed. Only its calls and their results show: its text, its usage,
  // its model and its tasks are not Claude's.
  function nested(msg: Frame): Update[] {
    if (msg.type === "user") return results(msg);
    const parent = calls.get(msg.parent_tool_use_id!);
    // Without the card of its subagent the view would take a call for Claude's own.
    if (msg.type !== "assistant" || !parent?.shown) return [];
    if (parent.over) {
      drop(msg);
      return [];
    }
    const uses = (Array.isArray(msg.message.content) ? msg.message.content : []).filter((b): b is ToolUse => isToolUse(b) && !isPlanTool(b.name!));
    const ids = uses.map((b) => b.id);
    const out = retract(msg.supersedes, ids);
    if (msg.uuid && ids.length) made.set(msg.uuid, ids);
    for (const block of uses) {
      const call = entry(block.id, block.name, block.input, SUBAGENT);
      call.parent = msg.parent_tool_use_id!;
      out.push(...toolUse(block));
      call.turn = SUBAGENT;
    }
    return out;
  }

  // `foreign`: not the result of the turn that runs, so it ends nothing of it.
  function result(msg: ResultFrame, foreign: boolean): Update[] {
    const out: Update[] = compaction?.open ? endCompaction(msg, "failed", NOT_COMPACTED) : [];
    compaction = undefined;
    // Auto mode's refusals of what it could not check set the error flag of a turn that ran to its end.
    const failed = msg.is_error && !(msg.terminal_reason === "completed" && msg.permission_denials?.some((d) => d.auto_mode_unchecked !== undefined));
    const ok = msg.subtype === "success" && !failed && msg.stop_reason !== "max_tokens" && msg.stop_reason !== "refusal";
    if (used !== null) {
      // Each window is kept under the id it is of. A foreign result can be of another model than the one in use.
      for (const [key, u] of Object.entries(msg.modelUsage ?? {})) if (u.contextWindow! > 0) windows.set(key, u.contextWindow!);
      const window = (!foreign && model && windowOf(msg.modelUsage, model));
      // @ts-expect-error: false for a foreign result, and with no model it is the model itself: neither is above 0.
      if (window > 0) {
        size = window as number;
        windows.set(model, window as number);
      }
      out.push({ sessionUpdate: "usage_update", used, size, cost: { amount: msg.total_cost_usd, currency: "USD" } });
    }
    if (msg.stop_reason === "refusal") {
      if (explanation) out.push(say(explanation, msg.uuid));
    } else if (ok && !foreign && !delivered && (msg.usage?.output_tokens ?? 0) === 0 && msg.result && !notices.includes(sameText(msg.result))) {
      // A local command such as /context answers in the result alone.
      out.push(say(msg.result, msg.uuid));
    }
    expecting = true;
    if (foreign) return out;
    turnOver();
    streamed = [];
    return out;
  }

  /** The person or Claude Code moved to another model: its window, as far as a result has said it. */
  function modelSwitched(row: { resolvedModel?: string; value?: string } | undefined) {
    size = windows.get(row?.resolvedModel) ?? windows.get(row?.value) ?? DEFAULT_WINDOW;
  }

  function system(msg: SystemFrame): Update[] {
    switch (msg.subtype) {
      case "informational": {
        if (msg.level === "info" || noticed.has(msg.tool_use_id)) return [];
        if (msg.tool_use_id) noticed.add(msg.tool_use_id);
        notices.push(sameText(msg.content!));
        const severity = msg.level === "warning" ? "warning" : "info";
        return [notice(severity, noticeText(msg.content!, severity === "warning" ? "Claude reported a warning" : "Claude reported a notice"))];
      }
      case "api_retry": {
        // Two quick tries, as after a refused login, are not worth saying.
        if (retrying || msg.attempt! < 3) return [];
        retrying = true;
        const busy = msg.error_status === 429 || msg.error_status === 529 ? "Anthropic is busy" : "No answer from Anthropic yet";
        return [notice("warning", {
          title: `${busy}. Claude Code is trying again (attempt ${msg.attempt} of ${msg.max_retries}).`,
          description: "It keeps trying for about three minutes. Stop ends the wait.",
        })];
      }
      case "model_refusal_fallback":
        return [...retract(msg.retracted_message_uuids), notice("warning", fallbackNotice(msg))];
      case "model_refusal_no_fallback":
        if (!explanation && msg.refused_user_message_uuid !== null) explanation = msg.api_refusal_explanation ?? msg.content;
        return [];
      case "permission_denied":
        // A rule or the classifier turned the call down. Its result follows.
        if (!calls.get(msg.tool_use_id!)?.shown || over(msg.tool_use_id!)) return [];
        return [{
          sessionUpdate: "tool_call_update", toolCallId: msg.tool_use_id, status: "failed",
          content: [textContent("Permission denied: " + (msg.decision_reason ?? msg.message))],
        }];
      case "local_command_output":
        // A failed compaction's card has said it already.
        if (msg.content!.trim() === compactError?.trim()) {
          compactError = undefined;
          return [];
        }
        return [say(msg.content!, msg.uuid)];
      case "status":
        if (msg.status === "compacting") return startCompaction(msg);
        if (msg.compact_result === "success") return endCompaction(msg, "completed");
        if (msg.compact_result !== "failed") return [];
        compactError = msg.compact_error;
        return endCompaction(msg, "failed", compactError && "Compaction failed: " + compactError);
      case "compact_boundary": {
        const out = endCompaction(msg, "completed");
        // What the context held before is gone, and the next request says what it holds now.
        usage = null;
        used = msg.compact_metadata?.post_tokens ?? 0;
        return [...out, { sessionUpdate: "usage_update", used, size }];
      }
      case "task_started": {
        if (msg.task_type !== "local_agent") return [];
        agents.set(msg.task_id, msg.tool_use_id);
        const call = calls.get(msg.tool_use_id!);
        if (call && msg.is_backgrounded) call.background = true;
        return [];
      }
      case "task_notification":
        return taskEnded(msg);
      default:
        return [];
    }
  }

  /** The updates of one message of the SDK, in order. */
  function message(msg: Frame, { foreign = false }: { foreign?: boolean } = {}): Update[] {
    if (msg.parent_tool_use_id) return nested(msg);
    switch (msg.type) {
      case "stream_event":
        return stream(msg);
      case "assistant":
        return assistant(msg);
      case "user":
        return msg.isReplay ? promptSent() : results(msg);
      case "result":
        return result(msg, foreign);
      case "system":
        return system(msg);
      case "prompt_suggestion": {
        // Only the one that follows the last result, not one that new work outran.
        if (!expecting) return [];
        expecting = false;
        return suggest(msg.suggestion?.trim() || null);
      }
      default:
        return [];
    }
  }

  /** The updates of a PostToolUse, TaskCreated or TaskCompleted hook input. */
  function hook(input: HookReport): Update[] {
    if (input.hook_event_name === "PostToolUse") {
      // The diff of a finished call may come after its result; a call that was closed for good takes nothing more.
      const change = calls.get(input.tool_use_id!)?.shown && !over(input.tool_use_id!) && finalChange(input.tool_name!, input.tool_response);
      return change ? [{ sessionUpdate: "tool_call_update", toolCallId: input.tool_use_id, ...change }] : [];
    }
    const task = (tasks as Map<string | undefined, Task>).get(input.task_id);
    if (input.hook_event_name === "TaskCreated") {
      if (!input.task_id || !input.task_subject || task) return [];
      tasks.set(input.task_id, { subject: input.task_subject, status: "pending" });
      return [plan()];
    }
    if (input.hook_event_name === "TaskCompleted" && task && task.status !== "completed") {
      task.status = "completed";
      return [plan()];
    }
    return [];
  }

  /**
   * The card that a permission or a question is about, sent before the request when it is not out yet. `preview` is
   * the content the request shows: it stays until the result or the hook. `agentId`: the subagent that asks.
   */
  function permissionCard(id: string, name: string, input: ToolInput, preview: AgentToolContent[] | undefined, turn: Turn | undefined, agentId?: string): Update[] {
    const call = entry(id, name, input, agentId ? SUBAGENT : turn);
    // The view places a card when it first sees it.
    const parent = agents.get(agentId);
    if ((calls as Map<string | undefined, Call>).get(parent)?.shown) call.parent = parent;
    call.ran = true;
    if (preview) call.pinned = true;
    return call.shown ? [] : [newCard(id, call, preview)];
  }

  // The view's field for a subagent's call. Every update of such a call has it.
  const stamped = (update: Update): Update => {
    // Not every update is of a call: a chunk of text has no `toolCallId`.
    const parent = (calls as Map<string | undefined, Call>).get((update as Update & { toolCallId?: string }).toolCallId)?.parent;
    return parent ? { ...(update as AgentToolCallUpdate), _meta: { claudeCode: { parentToolUseId: parent } } } : update;
  };
  const stamping = <A extends unknown[]>(fn: (...args: A) => Update[]) => (...args: A) => fn(...args).map(stamped);

  return {
    message: stamping(message), hook: stamping(hook), permissionCard: stamping(permissionCard), endCard: stamping(endCard),
    closeTurn: stamping(closeTurn), closeAbandoned: stamping(closeAbandoned), closeOpen: stamping(closeOpen),
    unfinished, drop, refused, modelSwitched, promptSent, reset,
  };
}
