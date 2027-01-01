// The messages between the bridge and the view, as sent today. Types only (JSDoc, no code): nothing here changes
// the wire. #60 makes this file shared/acp/contract.ts.
//
//   view (link.js, main.js, transcript.js)  <--JSON text, one per WebSocket message-->  bridge/bridge.mjs
//
// On another machine the relay (bridge/relay.mjs) sits between them. It passes every message on, with two changes:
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
// the view reads (transcript.js, questions.js, groups.js, main.js): there are more.

// --- payloads ---------------------------------------------------------------------------

/**
 * A picture the bridge saved as a file below the app home, or text when it could not.
 * @typedef {{ type: "text", text: string }
 *   | { type: "image", mimeType: string, path: string, width: number, height: number }
 *   | { type: "resource_link", uri: string, name?: string, title?: string }
 *   | { type: "resource", resource: { text?: string } }} Block
 */

/**
 * What a tool call shows. A diff is a unified patch: the bridge makes it from the old and new text, clipped at 1500
 * lines (`added` and `removed` are counted before that).
 * @typedef {{ type: "content", content: Block }
 *   | { type: "diff", path: string, isNew: boolean, added: number, removed: number, unified: string }
 *   | { type: "terminal", terminalId?: string }} ToolContent
 */

/**
 * A tool call as the view reads it: in a `tool_call` or `tool_call_update` update (then only the fields that are new or
 * changed) and in a permission. `rawOutput` is only there when it is a string, cut at 20000 characters.
 * @typedef {Object} ToolCall
 * @property {string} [toolCallId]
 * @property {string} [title]
 * @property {string} [kind]  read, edit, delete, move, search, execute, think, fetch, switch_mode, other.
 * @property {string} [status]  pending, in_progress, completed, failed.
 * @property {string} [name]  The tool's own name. A subagent's `SubagentHandback` with a `rawInput.message` is its report: the
 *   view draws it as Markdown in the subagent's card. A card without a `title` shows the name.
 * @property {ToolContent[] | Block | string} [content]  A list. What is none is not cleaned: it comes as the agent sent it.
 * @property {Record<string, unknown> & { command?: string, file_path?: string, message?: string }} [rawInput]
 * @property {string} [rawOutput]
 * @property {{ path: string }[]} [locations]
 * @property {{ claudeCode?: { parentToolUseId?: string, toolName?: string, toolResponse?: unknown } }} [_meta]
 *   `parentToolUseId` names the subagent's call this one belongs to. The raw `toolResponse` is left out, unless `content` is no list.
 */

/** @typedef {{ name: string, description: string, input: { hint?: string } | null, kind?: "claude" | "mcp" | "skill" }} Command  `input`: takes arguments; the view shows the `hint`. */

/**
 * @typedef {Object} ConfigOption  A setting of the session (model, effort, …). A select's options are flat or grouped.
 * @property {string} id
 * @property {string} [name]
 * @property {string} [category]  "model", "thought_level", …
 * @property {string} type  "select" is the one the view draws.
 * @property {unknown} currentValue
 * @property {({ value: unknown, name?: string, description?: string } | { options: { value: unknown, name?: string, description?: string }[] })[]} [options]
 */

/** @typedef {{ currentModeId: string, availableModes: { id: string, name: string, description?: string }[] }} Modes */

/**
 * What a form (a question) asks, as questions.js reads it. A select has its choices in `oneOf` or `anyOf` (an array field:
 * in `items`) or in `enum`; a field named like another one and ending in `_custom` is that one's "Other" box.
 * @typedef {Object} FormChoice
 * @property {unknown} const
 * @property {string} [title]
 * @property {string} [description]
 * @property {{ "_claude/askUserQuestionOption"?: { preview?: string } }} [_meta]  `preview` is Markdown for that choice.
 *
 * @typedef {Object} FormChoices
 * @property {FormChoice[]} [oneOf]
 * @property {FormChoice[]} [anyOf]
 * @property {unknown[]} [enum]
 * @property {string[]} [enumNames]
 *
 * @typedef {FormChoices & { type?: "string" | "number" | "integer" | "boolean" | "array", title?: string, description?: string, default?: unknown, items?: FormChoices }} FormField
 *
 * @typedef {{ type?: "object", properties?: Record<string, FormField>, required?: string[] }} FormSchema
 */

/** @typedef {{ optionId: string, name: string, kind?: string }} PermissionOption  `kind` starts with "allow" or "reject". */

// --- session updates, from the agent ---------------------------------------------------------

/**
 * A chunk of the person's message, of Claude's, or of its thoughts.
 * @typedef {Object} ChunkUpdate
 * @property {"user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk"} sessionUpdate
 * @property {Block} content
 * @property {string | null} [messageId]  Chunks of one message share it.
 */

/** @typedef {{ sessionUpdate: "tool_call" | "tool_call_update" } & ToolCall} ToolCallUpdate */

/** @typedef {{ sessionUpdate: "usage_update", used: number, size: number, cost?: { amount: number, currency?: string } }} UsageUpdate  It goes as `usage`, not as `update`. */

/**
 * The other updates, by `sessionUpdate`. The commands are the agent's, with /clear (the bridge's own) added unless the agent has one.
 * @typedef {{ sessionUpdate: "plan", entries: { content: string, status: string, priority?: string }[] }
 *   | { sessionUpdate: "notice", severity?: string, title?: string, description?: string }
 *   | { sessionUpdate: "prompt_suggestions_update", suggestions: { prompt: Block[] }[] }
 *   | { sessionUpdate: "current_mode_update", currentModeId: string }
 *   | { sessionUpdate: "config_option_update", configOptions: ConfigOption[] }
 *   | { sessionUpdate: "session_info_update", title?: string }
 *   | { sessionUpdate: "available_commands_update", availableCommands: Command[] }
 *   | UsageUpdate} OtherUpdate
 */

/** @typedef {ChunkUpdate | ToolCallUpdate | OtherUpdate} SessionUpdate */

// --- to the view ---------------------------------------------------------------------------

/**
 * First message of every connection: everything that is kept, to replay.
 * @typedef {Object} Hello
 * @property {"hello"} t
 * @property {string | null} sessionId  Null until the agent has started a session.
 * @property {string} cwd
 * @property {(Update | Usage | Permission | PermitDone | Question | QuestionDone | Status | Notice | Session | Cleared | User
 *   | TurnEnd | ErrorMessage | Exit)[]} history
 * @property {number} working  Turns and clears that run, plus one while Claude Code works on its own.
 * @property {string | null} terminal  The hc terminal the bridge runs in; null without one.
 */

/**
 * A picture the view asked for with `render`, to the one who asked, never kept.
 * @typedef {Object} Asset
 * @property {"asset"} t
 * @property {string} key  The one in the request.
 * @property {string} [path]  Below the app home. Without `error`.
 * @property {number} [width]
 * @property {number} [height]
 * @property {string} [error]  Then there is no path.
 */

/**
 * @typedef {Object} Update
 * @property {"update"} t
 * @property {SessionUpdate} update
 * @property {number} seq
 */

/**
 * The context's fill and cost. Kept apart: only the last is in hello's history.
 * @typedef {Object} Usage
 * @property {"usage"} t
 * @property {UsageUpdate} update
 * @property {number} seq
 */

/**
 * A tool waits for the person. The view answers with `permit`.
 * @typedef {Object} Permission
 * @property {"permission"} t
 * @property {string} id
 * @property {ToolCall} toolCall
 * @property {PermissionOption[]} options
 * @property {number} seq
 */

/**
 * A permission is answered: by the person (optionId), or turned down by Stop (null).
 * @typedef {Object} PermitDone
 * @property {"permit_done"} t
 * @property {string} id
 * @property {string | null} optionId
 * @property {number} seq
 */

/**
 * A form waits for the person. The view answers with `answer`.
 * @typedef {Object} Question
 * @property {"question"} t
 * @property {string} id
 * @property {string | null} toolCallId
 * @property {string} message  Empty when the agent gave none.
 * @property {FormSchema} schema
 * @property {number} seq
 */

/**
 * A question is over: answered (accept with its content, decline), or turned down (cancel) by Stop or by the agent.
 * @typedef {Object} QuestionDone
 * @property {"question_done"} t
 * @property {string} id
 * @property {"accept" | "decline" | "cancel"} action
 * @property {Record<string, unknown>} [content]  Only with accept.
 * @property {number} seq
 */

/**
 * @typedef {Object} Status  What the session is doing before it is there ("Starting Claude…"); the session message ends it.
 * @property {"status"} t
 * @property {string} text
 * @property {number} seq
 */

/**
 * @typedef {Object} Notice  Something to say that is not an error. The relay's own has no `seq`.
 * @property {"notice"} t
 * @property {string} text
 * @property {number} [seq]
 */

/**
 * The session the bridge is in: at the start, and after /clear.
 * @typedef {Object} Session
 * @property {"session"} t
 * @property {string} sessionId
 * @property {string} cwd
 * @property {{ name?: string, version?: string, title?: string } | null} agent
 * @property {Modes | null} modes
 * @property {object | null} models
 * @property {ConfigOption[] | null} configOptions
 * @property {number} seq
 */

/**
 * /clear is done: a new session follows. The first message of the history from then on.
 * @typedef {Object} Cleared
 * @property {"cleared"} t
 * @property {number} seq
 */

/**
 * The person's message, as the bridge took it. The pictures are files, as Block says.
 * @typedef {Object} User
 * @property {"user"} t
 * @property {string} text
 * @property {{ path: string, width: number, height: number }[]} images
 * @property {number} seq
 */

/**
 * How many turns and clears run now. Not kept.
 * @typedef {Object} Working
 * @property {"working"} t
 * @property {number} working
 * @property {number} seq
 */

/**
 * A turn is over.
 * @typedef {Object} TurnEnd
 * @property {"turn_end"} t
 * @property {string} stopReason  end_turn, cancelled, max_tokens, max_turn_requests, refusal.
 * @property {{ inputTokens?: number, outputTokens?: number, cachedReadTokens?: number, cachedWriteTokens?: number } | null} usage
 * @property {number} ms  How long the turn took.
 * @property {number} seq
 */

/**
 * @typedef {Object} ErrorMessage  A turn, a clear or the start failed.
 * @property {"error"} t
 * @property {string} text
 * @property {number} seq
 */

/**
 * The agent's process ended. The bridge follows soon.
 * @typedef {Object} Exit
 * @property {"exit"} t
 * @property {number | null} code
 * @property {string | null} signal
 * @property {number} seq
 */

/** @typedef {Hello | Asset | Update | Usage | Permission | PermitDone | Question | QuestionDone | Status | Notice | Session | Cleared | User | Working | TurnEnd | ErrorMessage | Exit} ToView */

// --- from the view ---------------------------------------------------------------------------

/**
 * A message of the person. The view sends file paths for the pictures; the relay turns them into { name, data }
 * (data is base64) when the bridge is on another machine, and the bridge reads both.
 * @typedef {Object} Prompt
 * @property {"prompt"} t
 * @property {string} text
 * @property {(string | { name: string, data: string })[]} images
 */

/**
 * Stop: ends the turn and turns down the open permissions and questions. Sent also without a turn.
 * @typedef {Object} Cancel
 * @property {"cancel"} t
 */

/**
 * The person's answer to a permission. Without an option it is turned down.
 * @typedef {Object} Permit
 * @property {"permit"} t
 * @property {string} id
 * @property {string | null} [optionId]
 */

/**
 * The person's answer to a question. Any other action counts as cancel.
 * @typedef {Object} Answer
 * @property {"answer"} t
 * @property {string} id
 * @property {"accept" | "decline" | "cancel"} action
 * @property {Record<string, unknown>} [content]  With accept.
 */

/**
 * Another permission mode, one of Modes.availableModes.
 * @typedef {Object} Mode
 * @property {"mode"} t
 * @property {string} modeId
 */

/**
 * Another value for one of the session's config options (model, effort, …), by the id the agent listed.
 * @typedef {Object} Config
 * @property {"config"} t
 * @property {string} configId
 * @property {unknown} value
 */

/**
 * A picture the view needs: a Mermaid diagram drawn, or a file, URL or data: URL of a Markdown image read. The answer is
 * an `asset` with the same key.
 * @typedef {Object} Render
 * @property {"render"} t
 * @property {string} key
 * @property {"mermaid" | "file"} kind
 * @property {string} src  The diagram's source, or the image's address.
 * @property {Record<string, string>} [colors]  For a diagram.
 */

/**
 * End the session now (the person closed it): the bridge and the agent end.
 * @typedef {Object} Shutdown
 * @property {"shutdown"} t
 */

/**
 * This view is going away: the bridge ends unless a view comes back soon.
 * @typedef {Object} Closing
 * @property {"closing"} t
 */

/** @typedef {Prompt | Cancel | Permit | Answer | Mode | Config | Render | Shutdown | Closing} FromView */

export {};
