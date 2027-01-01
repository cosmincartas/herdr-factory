// The agent: what bridge.ts needs from the one that runs the session. Types only. acp-agent.ts is the
// implementation (Claude over ACP); the bridge knows nothing but this.
//
// One agent runs one session at a time. Its events come to `emit`, in the order things happen; each is one of the
// messages of shared/acp/contract.ts, without `seq` (the bridge numbers them), but for where the types below say
// otherwise: this is what the agent hands over, before the bridge turns pictures into files and diffs into patches.

import type {
  ConfigOption, Exit, FormSchema, Notice, OtherUpdate, PermissionOption, PermitDone, QuestionDone, Session, Status, ToolCall,
} from "../../../shared/acp/contract.ts";

// Node takes a timer that was never set (null), which its types leave out. Here for all of bridge/.
declare global {
  function clearTimeout(timer: NodeJS.Timeout | null): void;
}

/**
 * What the agent hands over differs from the contract's messages in what the bridge changes: a picture is a base64 block
 * (the bridge saves it as a file), a diff has the old and new text (the bridge makes the patch), a tool call's raw output
 * is anything (the bridge keeps a string), and a question's `message` is null when there is none. All else is written once,
 * in the contract.
 * `data` and `blob` are base64.
 */
export type AgentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string }
  | { type: "resource"; resource: { blob?: string; text?: string; mimeType?: string; uri?: string } }
  | { type: "resource_link"; uri: string; name?: string; title?: string };

export type AgentToolContent =
  | { type: "content"; content: AgentBlock }
  | { type: "diff"; path: string; oldText?: string | null; newText?: string | null }
  | { type: "terminal"; terminalId?: string };

export type AgentToolCall = Omit<ToolCall, "content" | "rawOutput"> & { content?: AgentToolContent[] | AgentBlock | string; rawOutput?: unknown };

export type AgentChunkUpdate = { sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk"; content: AgentBlock; messageId?: string | null };
export type AgentToolCallUpdate = { sessionUpdate: "tool_call" | "tool_call_update" } & AgentToolCall;
export type AgentSessionUpdate = AgentChunkUpdate | AgentToolCallUpdate | OtherUpdate;

/**
 * status, notice: while start() runs. session: the session the agent is in, at the end of start() and of
 *   clear(): the bridge switches to it there. Also when its Claude started a new conversation by itself (the SDK agent,
 *   as on leaving plan mode with a cleared context): another id than the last, without a clear(). exit: the agent's
 *   process ended; no method works after it. An agent that can start another process for the session (the SDK agent) sends none: its next prompt() does that.
 * question_done (action "cancel"), permit_done (optionId null): the agent withdrew a request the person has not
 *   answered. Never for one the bridge answered itself; the bridge ignores one it has none of.
 *   An agent withdraws what was asked in a conversation before the session event of the next one.
 *   `error` (only at the end of clear()): the agent's Claude ended while this session was made. The bridge shows it in the
 *   new session and tells hc; it is not sent to the views as part of the session message.
 */
export type AgentEvent =
  | Omit<Status, "seq">
  | Omit<Notice, "seq">
  | Omit<Exit, "seq">
  | (Omit<Session, "seq"> & { error?: string })
  | Omit<QuestionDone, "seq">
  | Omit<PermitDone, "seq">
  | AgentWork | AgentUpdate | AgentPermission | AgentQuestion;

/** What Claude Code does beyond the messages the bridge sent. Said at every change. */
export type AgentWork = {
  t: "work";
  /**
   * turn: a turn Claude Code started itself runs (after a background command or agent ended): messages wait for its end.
   * background: no turn runs, but Claude Code says it is not idle (a background agent holds it). none: neither, or a
   * message of the bridge's is under way, which the bridge counts itself.
   */
  work: "turn" | "background" | "none";
  /**
   * What to show when something failed that no message of the bridge's says: a turn of its own,
   * or a process that ended between turns. It is hc's error too.
   */
  error?: string;
};

/** An update of the session. Its session comes with it (see Emit). */
export type AgentUpdate = {
  t: "update";
  /**
   * The commands have their `kind` once the agent knows which are Claude Code's own: until then
   * they have none, and the agent says each session's list again, with the kinds, when it learns them. The bridge's own /clear is not in it.
   */
  update: AgentSessionUpdate;
};

/** A tool waits: answer with permit(id, …). `toolCall` is raw like an update's content. */
export type AgentPermission = {
  t: "permission";
  id: string;
  toolCall: AgentToolCall;
  options: PermissionOption[];
};

/** A form waits: answer with answer(id, …). Its `message` is null when the agent gave none. */
export type AgentQuestion = {
  t: "question";
  id: string;
  toolCallId: string | null;
  message: string | null;
  schema: FormSchema;
};

/**
 * Called as things happen, never before the call that causes it has returned; the events of one incoming message in the order
 * of its content. An update comes with the session it is from, always: the bridge drops the updates of a session that clear()
 * left, and holds those of the next one until clear() has made it. The bridge may keep and change the event object.
 * The bridge returns a promise of having taken the event. It handles them side by side, and one with a picture or a diff
 * takes it longer than the one behind it: an agent whose events' order counts gives each after the one before is taken.
 */
export type Emit =
  & ((event: AgentUpdate, sessionId: string) => void | Promise<void>)
  & ((event: Exclude<AgentEvent, AgentUpdate>) => void | Promise<void>);

export type AgentOptions = {
  /** The folder of the session. */
  cwd: string;
  emit: Emit;
  /** A line of the bridge's log. */
  log: (...parts: unknown[]) => void;
  /** The agent's own output, as it comes. */
  stderr: (chunk: Buffer | string) => void;
};

/** `data` is base64. */
export type PromptBlock = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };

/**
 * `stopReason` and `usage` as the contract's turn_end has them. `failed`: the turn failed and what it showed says why;
 * for hc.
 */
export type TurnResult = { stopReason?: string; usage?: object | null; failed?: string } | null | undefined;

/** An error of the agent, with what the bridge is to do about it (see clear and prompt below). */
export type Failure = Error & { again?: boolean; once?: boolean; shown?: boolean; failed?: boolean };

export type Agent = {
  /**
   * Once, and again after a rejection whose Error has `again: true`. Starts a session, or resumes the one of `resume`:
   * its transcript comes as updates (from that session) before the session event. A session that cannot be resumed is no error: the agent says so in a notice and starts
   * a new one. Resolves after the session event. Rejects when no session could be made; the message of its Error is shown.
   * The rejection comes one step after the failed reply, so an update that was read together with it may reach the bridge before it.
   */
  start: (options: { resume?: string }) => Promise<void>;
  /**
   * A new session in place of the current one; the old one stays resumable. The new one is in the mode `mode()` says
   * when it offers that mode, read as late as possible: the session event says which it is in. `text`: what the person
   * wrote, for an agent that has `clears`. Until the session event, prompt, stop, permit, answer, setMode and setConfig
   * mean the old session. The adapter's updates of the new one come already then; the SDK agent gives nothing of the new
   * conversation before the session event. The agent has asked to end the old session before it emits, so what the
   * bridge sends then goes to the new one. Resolves after the session event. Rejects when no new session could be made:
   * the old one is the current one still. An Error with `failed: true` is hc's error too; with `again: true`, the
   * agent's Claude was gone and could not be started for it (see prompt).
   * As with start(), an update that was read together with the failed reply may reach the bridge before the rejection.
   */
  clear: (options: { mode: () => string | null; text?: string }) => Promise<void>;
  /**
   * Sends a message. Resolves when its turn is over, also a stopped one (stopReason "cancelled"). May be called while a
   * turn runs (the SDK agent then sends it after that turn). Rejects when the turn failed or the agent ended. The
   * message of the Error is shown as it is: it says what happened and what to do. Several messages can be rejected with
   * one Error: with `once: true` on it, its text is shown once. An Error with `again: true`: the agent's Claude was gone
   * and could not be started, and nothing was sent; what waits in the bridge's queue fails with it, and the next message
   * tries again.
   */
  prompt: (blocks: PromptBlock[]) => Promise<TurnResult>;
  /**
   * Stops what runs in the current session. Answers no request: the bridge does that. Harmless without a turn.
   */
  stop: () => void;
  /** Answers a permission by one of its options, or turns it down (no option). Once per id. */
  permit: (id: string, optionId: string | null | undefined) => void;
  /** Answers a question. `content` only with accept. Once per id. */
  answer: (id: string, action: "accept" | "decline" | "cancel", content?: object) => void;
  /**
   * Resolves when the mode is set: with the mode now in effect when that can differ from the one asked for, else with
   * nothing. Rejects when refused.
   */
  setMode: (modeId: string) => Promise<string | void>;
  /**
   * Sets one of the session's config options (model, effort, …) by the id the agent listed. Resolves with all the
   * options, since one changes another (nothing when the agent does not say). Rejects when refused.
   */
  setConfig: (configId: string, value: unknown) => Promise<ConfigOption[] | null | undefined>;
  /** Ends the agent. Does not throw. An exit event may follow. */
  close: () => void;
  /**
   * (The SDK agent.) True for a text that must be a turn of its own, as one
   * that starts with a command of Claude Code's: the terminal's queue joins it with nothing.
   */
  ownTurn?: (text: string) => boolean;
  /**
   * (The SDK agent.) True for a text that is one of Claude Code's own
   * commands for a new conversation (/clear with a name, /reset, /new; not a command of the person's own of that name):
   * the bridge runs it as its /clear, through clear(), which gets the text.
   */
  clears?: (text: string) => boolean;
  /**
   * (The SDK agent.) True while clear() runs. A message given meanwhile goes to the
   * conversation that comes, so the bridge keeps a view's message in its queue until clear() has ended, and turns a
   * view's /clear down.
   */
  switching?: () => boolean;
  /**
   * (The SDK agent.) True while a work event is on its way to the bridge: typed text,
   * and hc's idle or error, wait for what it says.
   */
  workToCome?: () => boolean;
};
