// A stored session to the updates a view gets when it is resumed, through the translator of the live messages, so the
// cards are the live ones. Pure. The rules are those of the Claude ACP adapter (Apache-2.0, Zed Industries).

import { isAgentTool } from "./sdk-tools.ts";
import type { AgentBlock, AgentSessionUpdate } from "./agent.ts";
import type { AssistantMessage, Block, Frame, UserMessage } from "./sdk-messages.ts";

type Update = AgentSessionUpdate;

type Origin = { kind?: string; subkind?: string };
type Stored = { uuid: string; parent_tool_use_id?: string | null; parent_agent_id?: string | null; is_meta?: boolean; origin?: Origin; isCompactSummary?: boolean };
type StoredAssistant = Stored & { type: "assistant"; message: AssistantMessage };
type StoredUser = Stored & { type: "user"; message: UserMessage };
/** A message of the transcript, as `getSessionMessages` gives it. */
export type StoredMessage = StoredAssistant | StoredUser | (Stored & { type: "system"; message: UserMessage });

/** A line of the transcript's file, by the fields that are read. */
export type StoredRecord = {
  type: string;
  uuid?: string;
  subtype?: string;
  parentUuid?: string | null;
  logicalParentUuid?: unknown;
  compactMetadata?: { preservedSegment?: { tailUuid?: string }; preservedMessages?: unknown };
  isSidechain?: boolean;
  permissionMode?: string;
  attachment?: { type?: string };
  origin?: Origin;
};

const CUT_OFF = "The session ended before this tool call returned a result.";

// --- a compacted transcript ------------------------------------------------------------------------------------------

/** `getSessionMessages` starts at the summary after a compaction: Claude Code writes the boundary without a parent. */
export const startsAtSummary = (messages: StoredMessage[]) => messages[0]?.type === "user" && messages[0].isCompactSummary === true;

/** The records with each compaction boundary linked to the message before it, so that reading them gives all. */
export function relinked(records: StoredRecord[]): StoredRecord[] {
  const positions = new Map(records.flatMap((r, i): [string | undefined, number][] => (typeof r.uuid === "string" ? [[r.uuid, i]] : [])));
  return records.map((record) => {
    const { logicalParentUuid: logical, compactMetadata = {} } = record;
    if (record.type !== "system" || record.subtype !== "compact_boundary" || typeof logical !== "string") return record;
    // With them the kept messages move behind the summary, and the chain loops.
    const { preservedSegment, preservedMessages, ...metadata } = compactMetadata;
    // The message it names is not always written; the last one it kept is then what it follows.
    const tail = preservedSegment?.tailUuid;
    // @ts-expect-error: there may be no preservedSegment, and no record at a tail: the comparison is then false.
    const written = positions.has(logical) || !(positions.get(tail) < positions.get(record.uuid));
    return { ...record, parentUuid: written ? logical : tail, compactMetadata: metadata };
  });
}

/** The history up to where the chain ends; the chain itself when the history does not reach there. */
export function upTo<M extends { uuid?: string }>(history: M[], chain: M[]): M[] {
  const end = history.findIndex((m) => m.uuid === chain.at(-1)?.uuid);
  return end < 0 ? chain : history.slice(0, end + 1);
}

// --- what the session was in -----------------------------------------------------------------------------------------

/**
 * The permission mode of the last user message, whoever wrote it: the end of a background command can be the only record
 * of a switch. A person's message without one ends the search, as an older one says nothing about the session now.
 */
export function lastMode(records: StoredRecord[]) {
  let left = false;
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    if (record.isSidechain) continue;
    const mode = record.type === "user" ? record.permissionMode : undefined;
    // Leaving plan mode writes no message with the new mode.
    if (mode) return left && mode === "plan" ? undefined : mode;
    if (record.type === "attachment" && record.attachment?.type === "plan_mode_exit") left = true;
    else if (record.type === "user" && record.origin?.kind === "human") return undefined;
  }
  return undefined;
}

/** The model of Claude's last answer that a model gave. */
export function lastModel(messages: StoredMessage[]) {
  const real = (m: StoredMessage): m is StoredAssistant => m.type === "assistant" && !m.parent_tool_use_id && !m.parent_agent_id && /^[^<]/.test(m.message?.model ?? "");
  return messages.findLast(real)?.message.model;
}

// --- the messages ----------------------------------------------------------------------------------------------------

// What Claude Code adds to a person's message, and its record of a slash command.
const MARKERS = /<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|task-notification)>[\s\S]*?<\/\1>/g;
const HIDDEN_COMMANDS = new Set(["/context", "/heapdump", "/extra-usage", "/compact", "/model", "/mcp", "/status", "/usage"]);
// Messages of other agents, sessions and channels, which nobody typed here.
const HIDDEN_ORIGINS = new Set<string | undefined>(["peer", "channel", "observer", "observer-activity", "slack-ping", "voice-call"]);

const tagged = (text: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1];

// The text without the markers, the command as typed when nothing else is left of it, or null.
function spoken(text: string) {
  const rest = text.replace(MARKERS, "");
  if (rest.trim()) return rest;
  if (tagged(text, "local-command-stdout") !== undefined || tagged(text, "local-command-stderr") !== undefined) return null;
  const name = tagged(text, "command-name")?.trim();
  if (!name?.startsWith("/") || HIDDEN_COMMANDS.has(name.split(" ", 1)[0])) return null;
  const args = tagged(text, "command-args")?.trim();
  return args ? `${name} ${args}` : name;
}

const blocksOf = (content: string | Block[] | undefined): Block[] => (typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []);

// The ends of background tasks, as Claude Code stored them for its model.
function notifications(content: string | Block[]) {
  return blocksOf(content).flatMap((b) => (b.type === "text" ? b.text!.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? [] : [])).flatMap((note): Frame[] => {
    // The report is Claude's text, which can quote any tag.
    const head = note.split("<result>", 1)[0];
    const field = (tag: string) => tagged(head, tag)?.trim();
    const report = /<result>([\s\S]*)<\/result>/.exec(note)?.[1];
    const [id, status] = [field("tool-use-id"), field("status")];
    return id && status ? [{ type: "system", subtype: "task_notification", task_id: field("task-id"), tool_use_id: id, status, summary: report, summary_is_report: !!report }] : [];
  });
}

// The message about a refused login names a command of the terminal, and stays in the file after the next login.
function isLoginMessage({ model, content }: AssistantMessage, limitPrefixes: readonly string[]) {
  const text = Array.isArray(content) && content.length === 1 ? content[0].text : undefined;
  return model === "<synthetic>" && typeof text === "string" && /\brun \/login\b/i.test(text) && !limitPrefixes.some((p) => text.startsWith(p));
}

/**
 * The updates of a stored session, in order.
 * `subagents`: the id of the call that launched one -> its messages. `translator`: that of the live messages
 * (sdk-messages.ts): it keeps the calls and tasks for what comes afterwards. `limitPrefixes`: how Claude Code's messages
 * about a used-up limit start.
 */
export function replay(
  { messages, subagents = new Map() }: { messages: StoredMessage[]; subagents?: Map<string, StoredMessage[]> },
  translator: { message: (msg: Frame) => Update[]; closeOpen: (text: string) => Update[] },
  { limitPrefixes = [] }: { limitPrefixes?: readonly string[] } = {},
): Update[] {
  const out: Update[] = [];
  const launched = new Set<string>();

  function assistant({ uuid, message, parent_tool_use_id: parent = null }: StoredAssistant) {
    if (!parent && isLoginMessage(message, limitPrefixes)) return;
    // Without its model and usage: a past request says nothing about the context now.
    const { model, usage, ...said } = message;
    out.push(...translator.message({ type: "assistant", uuid, message: said, parent_tool_use_id: parent }));
    for (const block of blocksOf(message.content)) {
      if (!isAgentTool(block.name) || !subagents.has(block.id!) || launched.has(block.id!)) continue;
      launched.add(block.id!);
      for (const step of subagents.get(block.id!)!) record({ ...step, parent_tool_use_id: block.id });
    }
  }

  function user({ uuid, message, parent_tool_use_id: parent = null, origin }: StoredUser) {
    for (const end of notifications(message.content)) out.push(...translator.message(end));
    // One with a subkind is a prompt that was delivered this way.
    if (origin?.kind === "task-notification" && origin.subkind === undefined) return;
    for (const block of blocksOf(message.content)) {
      if (block.tool_use_id) {
        out.push(...translator.message({ type: "user", message: { role: "user", content: [block] }, parent_tool_use_id: parent }));
        continue;
      }
      // A subagent's prompt is not the person's.
      if (parent) continue;
      const text = block.type === "text" ? spoken(block.text!) : null;
      const content: AgentBlock | null = block.type === "image" ? { type: "image", data: block.source!.data ?? "", mimeType: block.source!.media_type ?? "" }
        : text ? { type: "text", text } : null;
      if (content) out.push({ sessionUpdate: "user_message_chunk", content, messageId: uuid });
    }
  }

  function record(m: StoredMessage) {
    if (m.type === "assistant") assistant(m);
    else if (m.type === "user" && !(m.is_meta && HIDDEN_ORIGINS.has(m.origin?.kind))) user(m);
  }

  messages.forEach(record);
  // A call that was cut off has no result to wait for.
  return [...out, ...translator.closeOpen(CUT_OFF)];
}
