// The messages between the bridge and the view, as sent today. Types only, no code: nothing here changes the wire.
//
//   view (link.ts, main.ts, views/, logic/transcript.ts)  <--JSON text, one per WebSocket message-->  bridge/bridge.ts
//
// On another machine the relay (bridge/relay.ts) sits between them. It passes every message on, with two changes:
// a prompt's images go from paths to { name, data } (the files are on the view's computer), and it sends a `notice`
// of its own, without `seq`, when it can't attach an image.
//
// To the view there are 17 kinds (ToView), from it 9 (FromView). Each has `t`, its kind. Every message that comes from
// the bridge's `emit` has `seq` as its last key (its number, from 1); `hello` and `asset` have none. The bridge keeps
// the history of what it sent, for `hello`: not `working`, and of `usage` only the last (it comes last in hello's
// history). A streamed chunk of text is merged into the previous one of the same kind and message: the history has the
// sum, with the later `seq`, while each chunk was sent as it came.
//
// The payloads that are raw session content (`update`, `permission.toolCall`, `question.schema`, `turn_end.usage`) stay
// as the agent made them, but for what the bridge turns into files or patches. They are described here by the fields
// the view reads (logic/transcript.ts, logic/questions.ts, logic/groups.ts, main.ts, views/): there are more.

// --- payloads ---------------------------------------------------------------------------

/** A picture the bridge saved as a file below the app home, or text when it could not. */
export type Block =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; path: string; width: number; height: number }
  /** A picture with no data (a resumed session can have one): passed on as it is, no file is made. */
  | { type: "image"; mimeType: string; data: string; path?: undefined; width?: undefined; height?: undefined }
  | { type: "resource_link"; uri: string; name?: string; title?: string }
  | { type: "resource"; resource: { text?: string } };

/**
 * What a tool call shows. A diff is a unified patch: the bridge makes it from the old and new text, clipped at 1500
 * lines (`added` and `removed` are counted before that).
 */
export type ToolContent =
  | { type: "content"; content: Block }
  | { type: "diff"; path: string; isNew: boolean; added: number; removed: number; unified: string }
  | { type: "terminal"; terminalId?: string };

/**
 * A tool call as the view reads it: in a `tool_call` or `tool_call_update` update (then only the fields that are new or
 * changed) and in a permission. `rawOutput` is only there when it is a string, cut at 20000 characters (but see
 * UncleanedToolCall).
 */
export type ToolCall = {
  toolCallId?: string;
  title?: string;
  /** read, edit, delete, move, search, execute, think, fetch, switch_mode, other. */
  kind?: string;
  /** pending, in_progress, completed, failed. */
  status?: string;
  /**
   * The tool's own name. A subagent's `SubagentHandback` with a `rawInput.message` is its report: the
   * view draws it as Markdown in the subagent's card. A card without a `title` shows the name.
   */
  name?: string;
  /** A list. What is none is not cleaned: it comes as the agent sent it. */
  content?: ToolContent[] | Block | string;
  rawInput?: Record<string, unknown> & { command?: string; file_path?: string; message?: string };
  rawOutput?: string;
  locations?: { path: string }[];
  /** `parentToolUseId` names the subagent's call this one belongs to. The raw `toolResponse` is left out, unless `content` is no list. */
  _meta?: { claudeCode?: { parentToolUseId?: string; toolName?: string; toolResponse?: unknown } };
};

/** `input`: takes arguments; the view shows the `hint`. */
export type Command = { name: string; description: string; input: { hint?: string } | null; kind?: "claude" | "mcp" | "skill" };

/** A setting of the session (model, effort, …). A select's options are flat or grouped. */
export type ConfigOption = {
  id: string;
  name?: string;
  /** "model", "thought_level", … */
  category?: string;
  /** "select" is the one the view draws. */
  type: string;
  currentValue: unknown;
  options?: ({ value: unknown; name?: string; description?: string } | { options: { value: unknown; name?: string; description?: string }[] })[];
};

export type Modes = { currentModeId: string; availableModes: { id: string; name: string; description?: string }[] };

/**
 * What a form (a question) asks, as logic/questions.ts reads it. A select has its choices in `oneOf` or `anyOf` (an array field:
 * in `items`) or in `enum`; a field named like another one and ending in `_custom` is that one's "Other" box.
 */
export type FormChoice = {
  const: unknown;
  title?: string;
  description?: string;
  /** `preview` is Markdown for that choice. */
  _meta?: { "_claude/askUserQuestionOption"?: { preview?: string } };
};

export type FormChoices = {
  oneOf?: FormChoice[];
  anyOf?: FormChoice[];
  enum?: unknown[];
  enumNames?: string[];
};

export type FormField = FormChoices & { type?: "string" | "number" | "integer" | "boolean" | "array"; title?: string; description?: string; default?: unknown; items?: FormChoices };

export type FormSchema = { type?: "object"; properties?: Record<string, FormField>; required?: string[] };

/** `kind` starts with "allow" or "reject". */
export type PermissionOption = { optionId: string; name: string; kind?: string };

// --- session updates, from the agent ---------------------------------------------------------

/** A chunk of the person's message, of Claude's, or of its thoughts. */
export type ChunkUpdate = {
  sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk";
  content: Block;
  /** Chunks of one message share it. */
  messageId?: string | null;
  /** The view reads `parentToolUseId` here: the call of the subagent that made the chunk. */
  _meta?: ToolCall["_meta"];
};

/** A call of an update whose `content` is no list: a block in it is made a file, and nothing else of the call is cleaned. */
export type UncleanedToolCall = Omit<ToolCall, "content" | "rawOutput"> & { content: Block | string; rawOutput?: unknown };

export type ToolCallUpdate = { sessionUpdate: "tool_call" | "tool_call_update" } & (ToolCall | UncleanedToolCall);

/** It goes as `usage`, not as `update`. */
export type UsageUpdate = { sessionUpdate: "usage_update"; used: number; size: number; cost?: { amount: number; currency?: string } };

/** The other updates, by `sessionUpdate`. The commands are the agent's, with /clear (the bridge's own) added unless the agent has one. */
export type OtherUpdate =
  | { sessionUpdate: "plan"; entries: { content: string; status: string; priority?: string }[] }
  | { sessionUpdate: "notice"; severity?: string; title?: string; description?: string }
  | { sessionUpdate: "prompt_suggestions_update"; suggestions: { prompt: Block[] }[] }
  | { sessionUpdate: "current_mode_update"; currentModeId: string }
  | { sessionUpdate: "config_option_update"; configOptions: ConfigOption[] }
  | { sessionUpdate: "session_info_update"; title?: string }
  | { sessionUpdate: "available_commands_update"; availableCommands: Command[] }
  | UsageUpdate;

export type SessionUpdate = ChunkUpdate | ToolCallUpdate | OtherUpdate;

// --- to the view ---------------------------------------------------------------------------

/** First message of every connection: everything that is kept, to replay. */
export type Hello = {
  t: "hello";
  /** Null until the agent has started a session. */
  sessionId: string | null;
  cwd: string;
  history: Kept[];
  /** Turns and clears that run, plus one while Claude Code works on its own. */
  working: number;
  /** The hc terminal the bridge runs in; null without one. */
  terminal: string | null;
};

/** A picture the view asked for with `render`, to the one who asked, never kept. */
export type Asset = {
  t: "asset";
  /** The one in the request. */
  key: string;
  /** Below the app home. Without `error`. */
  path?: string;
  width?: number;
  height?: number;
  /** Then there is no path. */
  error?: string;
};

export type Update = {
  t: "update";
  update: SessionUpdate;
  seq: number;
};

/** The context's fill and cost. Kept apart: only the last is in hello's history. */
export type Usage = {
  t: "usage";
  update: UsageUpdate;
  seq: number;
};

/** A tool waits for the person. The view answers with `permit`. */
export type Permission = {
  t: "permission";
  id: string;
  toolCall: ToolCall;
  options: PermissionOption[];
  seq: number;
};

/** A permission is answered: by the person (optionId), or turned down by Stop (null). */
export type PermitDone = {
  t: "permit_done";
  id: string;
  optionId: string | null;
  seq: number;
};

/** A form waits for the person. The view answers with `answer`. */
export type Question = {
  t: "question";
  id: string;
  toolCallId: string | null;
  /** Empty when the agent gave none. */
  message: string;
  schema: FormSchema;
  seq: number;
};

/** A question is over: answered (accept with its content, decline), or turned down (cancel) by Stop or by the agent. */
export type QuestionDone = {
  t: "question_done";
  id: string;
  action: "accept" | "decline" | "cancel";
  /** Only with accept. */
  content?: Record<string, unknown>;
  seq: number;
};

/** What the session is doing before it is there ("Starting Claude…"); the session message ends it. */
export type Status = {
  t: "status";
  text: string;
  seq: number;
};

/** Something to say that is not an error. The relay's own has no `seq`. */
export type Notice = {
  t: "notice";
  text: string;
  seq?: number;
};

/** The session the bridge is in: at the start, and after /clear. */
export type Session = {
  t: "session";
  sessionId: string;
  cwd: string;
  agent: { name?: string; version?: string; title?: string } | null;
  modes: Modes | null;
  models: object | null;
  configOptions: ConfigOption[] | null;
  seq: number;
};

/** /clear is done: a new session follows. The first message of the history from then on. */
export type Cleared = {
  t: "cleared";
  seq: number;
};

/** The person's message, as the bridge took it. The pictures are files, as Block says. */
export type User = {
  t: "user";
  text: string;
  images: { path: string; width: number; height: number }[];
  seq: number;
};

/** How many turns and clears run now. Not kept. */
export type Working = {
  t: "working";
  working: number;
  seq: number;
};

/** A turn is over. */
export type TurnEnd = {
  t: "turn_end";
  /** end_turn, cancelled, max_tokens, max_turn_requests, refusal. */
  stopReason: string;
  usage: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; cachedWriteTokens?: number } | null;
  /** How long the turn took. */
  ms: number;
  seq: number;
};

/** A turn, a clear or the start failed. */
export type ErrorMessage = {
  t: "error";
  text: string;
  seq: number;
};

/** The agent's process ended. The bridge follows soon. */
export type Exit = {
  t: "exit";
  code: number | null;
  signal: string | null;
  seq: number;
};

export type ToView = Hello | Asset | Update | Usage | Permission | PermitDone | Question | QuestionDone | Status | Notice | Session
  | Cleared | User | Working | TurnEnd | ErrorMessage | Exit;

/** What the bridge numbers and sends to every view: all but hello and asset. */
export type Numbered = Exclude<ToView, Hello | Asset>;

/** What hello's history holds: the numbered ones but working. */
export type Kept = Exclude<Numbered, Working>;

// --- from the view ---------------------------------------------------------------------------

/**
 * A message of the person. The view sends file paths for the pictures; the relay turns them into { name, data }
 * (data is base64) when the bridge is on another machine, and the bridge reads both.
 */
export type Prompt = {
  t: "prompt";
  text: string;
  images: (string | { name: string; data: string })[];
};

/** Stop: ends the turn and turns down the open permissions and questions. Sent also without a turn. */
export type Cancel = {
  t: "cancel";
};

/** The person's answer to a permission. Without an option it is turned down. */
export type Permit = {
  t: "permit";
  id: string;
  optionId?: string | null;
};

/** The person's answer to a question. Any other action counts as cancel. */
export type Answer = {
  t: "answer";
  id: string;
  action: "accept" | "decline" | "cancel";
  /** With accept. */
  content?: Record<string, unknown>;
};

/** Another permission mode, one of Modes.availableModes. */
export type Mode = {
  t: "mode";
  modeId: string;
};

/** Another value for one of the session's config options (model, effort, …), by the id the agent listed. */
export type Config = {
  t: "config";
  configId: string;
  value: unknown;
};

/**
 * A picture the view needs: a Mermaid diagram drawn, or a file, URL or data: URL of a Markdown image read. The answer is
 * an `asset` with the same key.
 */
export type Render = {
  t: "render";
  key: string;
  kind: "mermaid" | "file";
  /** The diagram's source, or the image's address. */
  src: string;
  /** For a diagram. */
  colors?: Record<string, string>;
};

/** End the session now (the person closed it): the bridge and the agent end. */
export type Shutdown = {
  t: "shutdown";
};

/** This view is going away: the bridge ends unless a view comes back soon. */
export type Closing = {
  t: "closing";
};

export type FromView = Prompt | Cancel | Permit | Answer | Mode | Config | Render | Shutdown | Closing;

// --- beside the socket ---------------------------------------------------------------------------

/** The info file of a bridge: the view and the relay find it by this. */
export type BridgeInfo = { port: number; token: string; pid: number; cwd: string; appHome: string };

/** The info file of a relay: where it listens and for which bridge, or why it could not start. */
export type RelayInfo =
  | { port: number; token: string; pid: number; machine: string; bridge: string }
  | { error: string; refused: boolean };

/** One session as bridge/sessions.ts prints it. `modified` is in ms; `terminal` is the hc terminal that last recorded it. */
export type ListedSession = { id: string; title: string; modified: number; terminal: string | null };
