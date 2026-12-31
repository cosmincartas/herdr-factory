// The agent: what bridge.mjs needs from the one that runs the session. JSDoc only. acp-agent.mjs is the
// implementation (Claude over ACP); the bridge knows nothing but this.
//
// One agent runs one session at a time. Its events come to `emit`, in the order things happen; each is one of the
// messages of ../contract.js, without `seq` (the bridge numbers them), but for where the typedefs below say
// otherwise: this is what the agent hands over, before the bridge turns pictures into files and diffs into patches.

/**
 * @typedef {Omit<import("../contract.js").Status, "seq">
 *   | Omit<import("../contract.js").Notice, "seq">
 *   | Omit<import("../contract.js").Exit, "seq">
 *   | Omit<import("../contract.js").Session, "seq">
 *   | Omit<import("../contract.js").QuestionDone, "seq">
 *   | Omit<import("../contract.js").PermitDone, "seq">
 *   | AgentUpdate | AgentPermission | AgentQuestion} AgentEvent
 *
 * status, notice: while start() runs. session: the session the agent is in, once, at the end of start() and of
 *   clear(): the bridge switches to it there. exit: the agent's process ended; no method works after it.
 * question_done (action "cancel"), permit_done (optionId null): the agent withdrew a request the person has not
 *   answered. Never for one the bridge answered itself; the bridge ignores one it has none of.
 *
 * @typedef {Object} AgentUpdate  An update of the session, raw: a picture is a base64 block, a diff has the old and new text.
 * @property {"update"} t
 * @property {object} update  A SessionUpdate of the contract. Commands come with their kind, without the bridge's own /clear.
 *
 * @typedef {Object} AgentPermission  A tool waits: answer with permit(id, …). `toolCall` is raw like an update's content.
 * @property {"permission"} t
 * @property {string} id
 * @property {object} toolCall
 * @property {object[]} options
 *
 * @typedef {Object} AgentQuestion  A form waits: answer with answer(id, …). Its `message` is null when the agent gave none.
 * @property {"question"} t
 * @property {string} id
 * @property {string | null} toolCallId
 * @property {string | null} message
 * @property {object} schema
 *
 * @callback Emit
 * @param {AgentEvent} event
 * @param {string} [sessionId]  With an update: the session it is from. The bridge drops the updates of a session that
 *   clear() left, and holds those of the next one until clear() has made it.
 * @returns {void}
 * Called as things happen, never before the call that causes it has returned; the events of one incoming message
 * in the order of its content. The bridge may keep and change the event object.
 *
 * @typedef {Object} AgentOptions
 * @property {string} cwd  The folder of the session.
 * @property {Emit} emit
 * @property {(...parts: unknown[]) => void} log  A line of the bridge's log.
 * @property {(chunk: Buffer | string) => void} stderr  The agent's own output, as it comes.
 *
 * @typedef {{ type: "text", text: string } | { type: "image", mimeType: string, data: string }} PromptBlock  `data` is base64.
 *
 * @typedef {{ stopReason?: string, usage?: object | null } | null | undefined} TurnResult  As the contract's turn_end has them.
 *
 * @typedef {Object} Agent
 * @property {(options: { resume?: string }) => Promise<void>} start
 *   Once. Starts a session, or resumes the one of `resume`: its transcript comes as updates (from that session)
 *   before the session event. A session that cannot be resumed is no error: the agent says so in a notice and starts
 *   a new one. Resolves after the session event. Rejects when no session could be made; the message of its Error is shown.
 * @property {(options: { mode: () => string | null }) => Promise<void>} clear
 *   A new session in place of the current one; the old one stays resumable. The new one is in the mode `mode()` says
 *   when it offers that mode, read as late as possible: the session event says which it is in. Until the session event,
 *   prompt, stop, permit, answer, setMode and setConfig mean the old session, while the new one's updates already come.
 *   The agent has asked to end the old session before it emits, so what the bridge sends then goes to the new one. Resolves after
 *   the session event. Rejects when no new session could be made: the old one is the current one still.
 * @property {(blocks: PromptBlock[]) => Promise<TurnResult>} prompt
 *   Sends a message. Resolves when its turn is over, also a stopped one (stopReason "cancelled"). May be called while a
 *   turn runs. Rejects when the turn failed or the agent ended.
 * @property {() => void} stop
 *   Stops what runs in the current session. Answers no request: the bridge does that. Harmless without a turn.
 * @property {(id: string, optionId: string | null | undefined) => void} permit
 *   Answers a permission by one of its options, or turns it down (no option). Once per id.
 * @property {(id: string, action: "accept" | "decline" | "cancel", content?: object) => void} answer
 *   Answers a question. `content` only with accept. Once per id.
 * @property {(modeId: string) => Promise<string | void>} setMode
 *   Resolves when the mode is set: with the mode now in effect when that can differ from the one asked for, else with
 *   nothing. Rejects when refused.
 * @property {(configId: string, value: unknown) => Promise<object[] | null | undefined>} setConfig
 *   Sets one of the session's config options (model, effort, …) by the id the agent listed. Resolves with all the
 *   options, since one changes another (nothing when the agent does not say). Rejects when refused.
 * @property {() => void} close
 *   Ends the agent. Does not throw. An exit event may follow.
 */

export {};
