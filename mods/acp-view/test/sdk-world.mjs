// What the tests of the SDK agent's bridge share: Claude Code's messages as the fake SDK gives them, and what a view got.
import assert from "node:assert/strict";
import { makeWorld } from "./world.mjs";

export const usage = { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
export const echo = (push) => ({ ...push, isReplay: true });
export const result = (push, more = {}) => ({ type: "result", subtype: "success", is_error: false, result: "", stop_reason: "end_turn", usage, total_cost_usd: 0.01, modelUsage: {}, permission_denials: [], user_message_uuid: push.uuid, ...more });
export const system = (subtype, more) => ({ type: "system", subtype, ...more });
export const toolUse = (id, name, input) => ({ type: "assistant", message: { id: "msg_" + id, model: "claude-opus-5-6", content: [{ type: "tool_use", id, name, input }], usage }, uuid: "u-" + id });
export const said = (text, id = "msg_t") => ({ type: "assistant", message: { id, model: "claude-opus-5-6", content: [{ type: "text", text }], usage }, uuid: "u-" + id });
export const toolResult = (id, content) => ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
export const messages = (view) => view.frames.map((f) => JSON.parse(f)).flatMap((m) => (m.t === "hello" ? m.history : [m]));
export const updates = (view, kind) => messages(view).filter((m) => m.t === "update" && m.update.sessionUpdate === kind).map((m) => m.update);
export const card = (view, id) => Object.assign({}, ...messages(view).filter((m) => m.update?.toolCallId === id).map((m) => m.update));

export async function start(t, options = {}) {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, ...options });
  t.after(() => w.stop());
  const view = await w.view();
  const hello = await view.next("hello");
  const session = hello.history.find((m) => m.t === "session") ?? (await view.next("session"));
  return { w, view, session, query: await w.sdk.query() };
}
/** A prompt whose turn has started. */
export async function turn(w, view, text = "go", n = 1) {
  view.send({ t: "prompt", text });
  const push = await w.sdk.pushed(n);
  await w.sdk.frame(echo(push));
  return push;
}
export const end = (view) => view.next((m) => m.t === "turn_end" || m.t === "error", "end of a turn");
export const ends = (view) => messages(view).filter((m) => m.t === "turn_end" || m.t === "error").map((m) => m.stopReason ?? m.text);

export const NEW = "11111111-2222-3333-4444-555555555555";
export const init = (sessionId, more = {}) => system("init", { session_id: sessionId, capabilities: [], permissionMode: "auto", ...more });
/** What Claude Code sends for a /clear (probe p4-clear-plain). */
export const cleared = (w, push, sessionId = NEW, more = {}) => w.sdk.frame(
  { type: "conversation_reset", new_conversation_id: "not-the-id", session_id: push.session_id },
  init(sessionId, more), echo(push), result(push, { session_id: sessionId }));
export const errors = (view) => messages(view).filter((m) => m.t === "error").map((m) => m.text);
export const texts = (view, kind = "agent_message_chunk") => updates(view, kind).map((u) => u.content.text);

export const state = (s) => system("session_state_changed", { state: s });
export const pushes = (w) => w.sdk.calls.filter((c) => c.called === "push").length;
export const workingNow = (view) => view.frames.map((f) => JSON.parse(f)).flatMap((m) => (m.t === "hello" || m.t === "working" ? [m.working] : [])).at(-1);
/** What Claude Code sends when a turn it started itself is over: a result that names no message. */
export const ownResult = (more = {}) => { const { user_message_uuid, ...rest } = result({}, { origin: { kind: "task-notification" }, ...more }); return rest; };
export const count = (view, t) => messages(view).filter((m) => m.t === t).length;
/** The view has what Claude Code said, so the agent has read everything before it. */
export const heard = async (w, view, text) => { await w.sdk.frame(said(text, "msg_" + text)); await view.seen((m) => m.update?.content?.text === text, text); };

/** The hc status words (OSC 7501) the bridge wrote to its terminal. */
export const words = (tty) => [...tty.matchAll(/\x1b\]7501;([^\x07]*)\x07/g)].map(([, body]) => {
  const f = Object.fromEntries(body.split(":").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
  if (f.msg) f.msg = Buffer.from(f.msg, "base64").toString();
  return f;
});
/** Until hc is told that. */
export const status = (w, state, msg) => w.ttyUntil((tty) => { const last = words(tty).at(-1); return last?.state === state && (msg === undefined || (msg.test ? msg.test(last.msg ?? "") : last.msg === msg)); }, "status " + state + " " + (msg ?? ""));
export const queued = (w, n) => w.ttyUntil((tty) => tty.includes(`(queued: ${n} message`), "a queue of " + n);
/** The text of the nth message Claude Code got. */
export const sentText = async (w, n) => (await w.sdk.pushed(n)).message.content.at(-1).text;
