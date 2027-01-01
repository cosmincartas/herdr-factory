// node --test mods/acp-view/test/sdk-conversation.test.mjs
// The bridge with acpViewAgent "sdk", on the fake SDK: what belongs to which conversation and to which Claude Code, and
// the order of what the view gets, when things come close together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRIDGE, makeWorld, until } from "./world.mjs";
import { NEW, card, cleared, count, echo, end, ends, errors, heard, init, messages, ownResult, pushes, queued, result, said, sentText, start, state,
  status, system, texts, toolResult, toolUse, turn, usage, workingNow, words } from "./sdk-world.mjs";

const OLD = "99999999-8888-7777-6666-555555555555";
const KILL = "Claude Code process terminated by signal SIGKILL";
const DIED = "Claude Code ended unexpectedly (signal SIGKILL) in the middle of this turn. The conversation is saved: send a message to go on in it.";
const BETWEEN = "Claude Code ended unexpectedly (signal SIGKILL). The conversation is saved: send a message to go on in it.";
const terminal = { pty: true, hc: true };
const users = (view) => messages(view).filter((m) => m.t === "user").map((m) => m.text);
/** What a view that connects now gets. */
const fresh = async (w, id = "v2") => (await (await w.view(id)).next("hello"));
const short = async () => ({ "sdk-turns.mjs": { text: (await readFile(join(BRIDGE, "sdk-turns.mjs"), "utf8")).replace("STOP_MS = 30_000", "STOP_MS = 100") } });
const READY = { commands: [], agents: [], models: [{ value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default" }], claude_code_version: "1" };

/** A turn that launched a subagent in the background, which holds Claude Code running. */
async function background(w, view) {
  const push = await turn(w, view, "launch");
  await w.sdk.frame(state("running"), toolUse("toolu_agent", "Agent", { description: "d", prompt: "p", run_in_background: true }),
    system("task_started", { task_id: "t1", tool_use_id: "toolu_agent", task_type: "local_agent", is_backgrounded: true }),
    toolResult("toolu_agent", [{ type: "text", text: "Async agent launched successfully." }]), result(push));
  await end(view);
  return push;
}

// --- the order of what the view gets ---------------------------------------------------------------------------------

test("a subagent's call that comes with its subagent's nests in its card", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(toolUse("toolu_agent", "Agent", { description: "d", prompt: "look around" }),
    { ...toolUse("toolu_child", "Read", { file_path: "/x" }), parent_tool_use_id: "toolu_agent" },
    { ...toolResult("toolu_child", "ok"), parent_tool_use_id: "toolu_agent" }, toolResult("toolu_agent", [{ type: "text", text: "done" }]), result(push));
  await end(view);
  const calls = messages(view).filter((m) => m.update?.sessionUpdate === "tool_call").map((m) => m.update.toolCallId);
  assert.deepEqual(calls, ["toolu_agent", "toolu_child"]);
});

test("a subagent that was stopped does not come back to life by its launch's result", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(toolUse("toolu_agent", "Agent", { description: "d", prompt: "p", run_in_background: true }),
    system("task_started", { task_id: "t1", tool_use_id: "toolu_agent", task_type: "local_agent", is_backgrounded: true }),
    toolResult("toolu_agent", [{ type: "text", text: "launched" }]),
    system("task_notification", { task_id: "t1", tool_use_id: "toolu_agent", status: "stopped" }), result(push));
  await end(view);
  assert.equal(card(view, "toolu_agent").status, "failed");
});

test("a message queued in the terminal comes after the answer of Claude's own turn", async (t) => {
  const { w, view } = await start(t, terminal);
  await w.sdk.frame(state("running"));
  await view.seen((m) => m.t === "working" && m.working === 1, "working");
  w.type("NEXT");
  await queued(w, 1);
  await w.sdk.frame(said("the last words"), ownResult(), state("idle"));
  await view.seen((m) => m.t === "user", "the queued message");
  const order = messages(view).flatMap((m) => (m.t === "user" ? [m.text] : m.update?.sessionUpdate === "agent_message_chunk" ? [m.update.content.text] : []));
  assert.deepEqual(order, ["the last words", "NEXT"]);
});

test("a message typed while a resumed Claude Code is at work of its own waits for its end", async (t) => {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, args: ["--resume", OLD], sdkAnswers: { getSettings: { hold: true } }, ...terminal });
  t.after(() => w.stop());
  const view = await w.view();
  await w.sdk.called("getSettings");
  w.type("waiting");
  await queued(w, 1);
  await w.sdk.frame(state("running"), init(OLD));
  await w.sdk.answer("getSettings", {});
  await view.seen((m) => m.t === "working" && m.working === 1, "working");
  await heard(w, view, "still-busy");
  assert.equal(pushes(w), 0);
  await w.sdk.frame(ownResult({ session_id: OLD }), state("idle"));
  assert.equal(await sentText(w, 1), "waiting");
});

// --- what belongs to which conversation ------------------------------------------------------------------------------

test("a request of the conversation that was left is withdrawn, and a late yes allows nothing", async (t) => {
  const { w, view } = await start(t, terminal);
  await background(w, view);
  const call = await w.sdk.canUseTool("Bash", { command: "touch x" }, { toolUseID: "toolu_child", agentID: "t1" });
  const request = await view.next("permission");
  await status(w, "blocked");
  view.send({ t: "prompt", text: "/reset" });
  await cleared(w, await w.sdk.pushed(2));
  await w.sdk.frame(state("idle"));
  await assert.rejects(call.returned, /aborted/);
  await view.seen((m) => m.t === "permit_done" && m.id === request.id && m.optionId === null, "the withdrawal");
  view.send({ t: "permit", id: request.id, optionId: "allow-once" });
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  await status(w, "idle");
  const hello = await fresh(w);
  assert.equal(hello.history.some((e) => e.t === "permission"), false);
});

test("a Write whose preview is read while the conversation changes asks nothing", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/reset" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(echo(push));
  const call = await w.sdk.canUseToolAhead([init(NEW)], "Write", { file_path: join(w.cwd, "f"), content: "x" }, { toolUseID: "toolu_w" });
  await assert.rejects(call.returned, /aborted/);
  assert.equal(count(view, "permission"), 0);
});

test("a message behind a /reset goes to the new conversation, shown there once with the end of its turn", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  view.send({ t: "prompt", text: "important" });
  view.send({ t: "render", key: "read", src: "" });
  await view.seen((m) => m.t === "asset", "the message read");
  assert.equal(pushes(w), 1);
  await cleared(w, reset);
  const push = await w.sdk.pushed(2);
  assert.equal(push.session_id, NEW);
  await w.sdk.frame(echo(push), result(push, { session_id: NEW }));
  await end(view);
  const hello = await fresh(w);
  assert.deepEqual(hello.history.filter((e) => e.t === "user" || e.t === "turn_end").map((e) => e.text ?? e.t), ["important", "turn_end"]);
});

test("a late frame of the conversation that was left changes nothing of the new one", async (t) => {
  const { w, view, session } = await start(t);
  view.send({ t: "prompt", text: "/clear" });
  await cleared(w, await w.sdk.pushed());
  await view.seen((m) => m.t === "session" && m.sessionId === NEW, "the new session");
  await w.sdk.frame(state("running"), init(NEW));
  await view.seen((m) => m.t === "working" && m.working === 1, "working");
  view.send({ t: "prompt", text: "meanwhile" });
  await view.seen((m) => m.t === "user" && m.text === "meanwhile", "the message");
  await w.sdk.frame(init(session.sessionId, { permissionMode: "plan" }), result({ uuid: "late" }, { session_id: session.sessionId, origin: { kind: "task-notification" } }));
  await heard(w, view, "own-words");
  assert.equal(pushes(w), 1);
  assert.equal(messages(view).some((m) => m.update?.currentModeId === "plan"), false);
  await w.sdk.frame(ownResult({ session_id: NEW }), state("idle"));
  assert.equal(await sentText(w, 2), "meanwhile");
});

for (const [when, frames, id] of [
  ["before the new conversation is there", [], undefined],
  ["after the new conversation has begun", [init(NEW)], NEW],
]) {
  test("a claude that dies during a /clear " + when + " is said once, to hc too", async (t) => {
    const { w, view, session } = await start(t, terminal);
    view.send({ t: "prompt", text: "/clear" });
    const push = await w.sdk.pushed();
    await w.sdk.frame(...frames, echo(push));
    await w.sdk.crash(KILL);
    await status(w, "error", /ended unexpectedly \(signal SIGKILL\)/);
    await view.seen((m) => m.t === "working" && m.working === 0, "ready");
    assert.deepEqual(errors(view), [id ? DIED : "Could not clear the session: " + DIED]);
    assert.equal((await fresh(w)).sessionId, id ?? session.sessionId);
    assert.equal(pushes(w), 1);
  });
}

test("a /clear that has gone to Claude Code says what Claude Code did, not that a Stop kept it from running", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await cleared(w, push);
  await view.seen((m) => m.t === "session" && m.sessionId === NEW, "the new session");
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  assert.deepEqual(errors(view), []);
});

test("a /clear that was stopped and that Claude Code says nothing about ends when the stop's time is up", async (t) => {
  const { w, view } = await start(t, { replace: await short() });
  view.send({ t: "prompt", text: "/clear" });
  await w.sdk.pushed();
  view.send({ t: "cancel" });
  await view.seen((m) => m.t === "error", "the error");
  assert.deepEqual(errors(view), ["Could not clear the session: it was stopped before it ran"]);
});

test("Stop drops a message that waits behind a /reset, which stays shown", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  await w.sdk.frame(echo(reset));
  await heard(w, view, "resetting");
  view.send({ t: "prompt", text: "important" });
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await cleared(w, reset);
  await view.seen((m) => m.t === "turn_end" && m.stopReason === "cancelled", "the end of the message");
  assert.deepEqual(users(view).slice(-1), ["important"]);
  const push = await turn(w, view, "next", 2);
  assert.equal(push.message.content.at(-1).text, "next");
});

// --- messages that wait ----------------------------------------------------------------------------------------------

test("the terminal keeps Claude Code's own commands as turns of their own", async (t) => {
  const { w, view } = await start(t, terminal);
  const first = await turn(w, view, "one");
  for (const [i, text] of ["two", "/reset", "three", "/compact", "/context", "four", "five"].entries()) {
    w.type(text);
    await queued(w, i + 1);
  }
  await w.sdk.frame(result(first));
  let session = first.session_id;
  for (const [i, expected] of ["two", "/reset", "three", "/compact", "/context", "four\n\nfive"].entries()) {
    const push = await w.sdk.pushed(i + 2);
    assert.equal(push.message.content.at(-1).text, expected);
    if (expected === "/reset") await cleared(w, push, (session = NEW));
    else await w.sdk.frame(echo(push), result(push, { session_id: session }));
  }
});

test("the terminal joins a command of the person's own like any text, though Claude Code has one of that name", async (t) => {
  const commands = [{ name: "context", description: "mine", argumentHint: "" }];
  const { w, view } = await start(t, { ...terminal, sdkAnswers: { initializationResult: { value: { ...READY, commands } }, supportedCommands: { value: commands } } });
  const first = await turn(w, view, "one");
  for (const [i, text] of ["/context", "two"].entries()) {
    w.type(text);
    await queued(w, i + 1);
  }
  await w.sdk.frame(result(first));
  assert.equal(await sentText(w, 2), "/context\n\ntwo");
});

test("a /clear typed while only background work runs keeps its place, and what is behind it goes to the new session", async (t) => {
  const { w, view } = await start(t, terminal);
  await background(w, view);
  w.type("/clear");
  await queued(w, 1);
  w.type("behind");
  await queued(w, 2);
  assert.equal(pushes(w), 1);
  assert.equal(count(view, "notice"), 0);
  await w.sdk.frame(state("idle"));
  const clear = await w.sdk.pushed(2);
  assert.equal(clear.message.content.at(-1).text, "/clear");
  await cleared(w, clear);
  const push = await w.sdk.pushed(3);
  assert.deepEqual([push.message.content.at(-1).text, push.session_id], ["behind", NEW]);
});

/** A turn, a message of the pane that Claude Code has not got yet, and one of hc behind it. */
async function waiting(t) {
  const { w, view, session } = await start(t, terminal);
  await turn(w, view, "one");
  view.send({ t: "prompt", text: "two" });
  await view.seen((m) => m.t === "user" && m.text === "two", "the second message");
  w.type("three");
  await queued(w, 1);
  return { w, view, session };
}

test("a message that waited when claude died goes to the restarted one, before what waits from hc", async (t) => {
  const { w, view, session } = await waiting(t);
  await w.sdk.crash(KILL);
  const query = await w.sdk.query(2);
  assert.equal(query.options.resume, session.sessionId);
  const two = await w.sdk.pushed(2);
  assert.deepEqual([two.message.content.at(-1).text, two.session_id], ["two", session.sessionId]);
  await w.sdk.frame(echo(two), result(two));
  assert.equal(await sentText(w, 3), "three");
  assert.deepEqual(errors(view), [DIED]);
});

test("when claude can't be started again, what waited is turned down and the reason is shown once", async (t) => {
  const { w, view } = await start(t);
  await turn(w, view, "one");
  for (const text of ["two", "three"]) view.send({ t: "prompt", text });
  await view.seen((m) => m.t === "user" && m.text === "three", "the third message");
  await w.sdk.fail("initializationResult", "no claude");
  await w.sdk.crash(KILL);
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  assert.deepEqual(errors(view), [DIED, "Claude Code could not be started again: no claude. Send a message to try again."]);
  assert.equal(pushes(w), 1);
});

test("a claude that dies while it asks in a turn of its own leaves what hc sent to the next one", async (t) => {
  const { w, view } = await start(t, terminal);
  await w.sdk.frame(state("running"));
  await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_b" });
  await view.next("permission");
  w.type("next");
  await queued(w, 1);
  await w.sdk.crash(KILL);
  await w.sdk.query(2);
  assert.equal(await sentText(w, 1), "next");
});

test("a claude that dies while it asks in a turn of its own leaves hc with the error", async (t) => {
  const { w, view } = await start(t, terminal);
  await w.sdk.frame(state("running"));
  await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_b" });
  await view.next("permission");
  await w.sdk.crash(KILL);
  await view.seen((m) => m.t === "permit_done", "the withdrawal");
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  view.send({ t: "render", key: "after", src: "" });
  await view.seen((m) => m.t === "asset", "all said");
  await status(w, "error", DIED);
});

for (const [what, before] of [["with only a background subagent at work", background], ["with nothing running", async (w, view) => { const push = await turn(w, view); await w.sdk.frame(result(push)); await end(view); }]]) {
  test("a claude that ends between turns " + what + " says so once, and hc shows error", async (t) => {
    const { w, view } = await start(t, terminal);
    await before(w, view);
    await w.sdk.crash(KILL);
    await status(w, "error", BETWEEN);
    await view.seen((m) => m.t === "working" && m.working === 0, "ready");
    assert.deepEqual(errors(view), [BETWEEN]);
  });
}

// --- a start that failed ---------------------------------------------------------------------------------------------

async function failedStart(t, options = {}) {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, sdkAnswers: { initializationResult: { error: "no claude" } }, ...options });
  t.after(() => w.stop());
  const view = await w.view();
  await view.seen((m) => m.t === "error" || (m.t === "hello" && m.history.some((e) => e.t === "error")), "the failed start");
  await w.sdk.hold("initializationResult");
  view.send({ t: "prompt", text: "do this" });
  await view.seen((m) => m.t === "user" && m.text === "do this", "the message, before claude has started");
  await w.sdk.query(2);
  return { w, view };
}

test("a message sent after a failed start shows at once and goes when the start succeeds", async (t) => {
  const { w, view } = await failedStart(t);
  await w.sdk.answer("initializationResult", READY);
  const push = await w.sdk.pushed();
  assert.equal(push.message.content.at(-1).text, "do this");
  await w.sdk.frame(echo(push), result(push));
  await end(view);
  assert.deepEqual(users(view), ["do this"]);
});

test("Stop drops a message that waits for claude to start", async (t) => {
  const { w, view } = await failedStart(t);
  view.send({ t: "cancel" });
  view.send({ t: "render", key: "stopped", src: "" });
  await view.seen((m) => m.t === "asset", "the Stop read");
  await w.sdk.answer("initializationResult", READY);
  await view.seen((m) => m.t === "turn_end" && m.stopReason === "cancelled", "the end of the message");
  const push = await turn(w, view, "next");
  assert.equal(push.message.content.at(-1).text, "next");
  assert.equal(pushes(w), 1);
});

test("a message stays shown above the error when the start fails again", async (t) => {
  const { w, view } = await failedStart(t);
  await w.sdk.fail("initializationResult", "still no claude");
  await view.seen((m) => m.t === "error" && /still no claude/.test(m.text), "the second failure");
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  const shown = (await fresh(w)).history.flatMap((e) => (e.t === "user" ? [e.text] : e.t === "error" ? ["error"] : []));
  assert.deepEqual(shown, ["error", "do this", "error"]);
  assert.equal(pushes(w), 0);
});

test("a message sent after a failed resume comes after the transcript that the next try shows", async (t) => {
  const stored = [{ type: "user", uuid: "u1", session_id: OLD, parent_tool_use_id: null, message: { role: "user", content: "earlier" } }];
  const { w, view } = await failedStart(t, { args: ["--resume", OLD], sdkAnswers: { initializationResult: { error: "no claude" }, getSessionMessages: { value: stored } } });
  await w.sdk.answer("initializationResult", READY);
  await w.sdk.pushed();
  const history = (await fresh(w)).history.flatMap((e) => (e.t === "user" ? [e.text] : e.update?.sessionUpdate === "user_message_chunk" ? [e.update.content.text] : []));
  assert.deepEqual(history, ["earlier", "do this"]);
});

test("a shutdown while the transcript is read starts no claude", async (t) => {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, args: ["--resume", OLD], sdkAnswers: { getSessionMessages: { hold: true } } });
  t.after(() => w.stop());
  const view = await w.view();
  await w.sdk.called("getSessionMessages");
  view.send({ t: "shutdown" });
  await view.closed;
  await w.sdk.answer("getSessionMessages", []).catch(() => {}); // the bridge may be gone already
  await w.ended;
  assert.equal(w.sdk.queries.length, 0);
});

// --- turns that end badly --------------------------------------------------------------------------------------------

test("after a Stop whose result never comes, Claude no longer shows as working and /clear goes", async (t) => {
  const { w, view } = await start(t, { replace: await short() });
  await turn(w, view);
  await w.sdk.frame(state("running"));
  await heard(w, view, "at-work");
  view.send({ t: "cancel" });
  await view.seen((m) => m.t === "turn_end" && m.stopReason === "cancelled", "the end of the stopped turn");
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  assert.equal((await fresh(w)).working, 0);
  view.send({ t: "prompt", text: "/clear" });
  assert.equal(await sentText(w, 2), "/clear");
});

test("a failed turn leaves no card running", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(toolUse("toolu_agent", "Agent", { description: "d", prompt: "p" }),
    { ...toolUse("toolu_child", "Bash", { command: "ls" }), parent_tool_use_id: "toolu_agent" },
    { type: "assistant", message: { id: "e", model: "<synthetic>", content: [], usage }, error: "server_error", is_api_error_message: true, uuid: "u-e" },
    result(push, { is_error: true, result: "API Error: Connection error.", api_error: "connection_failed" }), state("idle"));
  await end(view);
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  assert.deepEqual([card(view, "toolu_agent").status, card(view, "toolu_child").status], ["failed", "failed"]);
});

test("a Stop of Claude's own turn that only an idle answers ends its cards", async (t) => {
  const { w, view } = await start(t);
  await w.sdk.frame(state("running"), toolUse("toolu_own", "Bash", { command: "ls" }));
  await view.seen((m) => m.update?.toolCallId === "toolu_own", "the card");
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.frame(state("idle"));
  await view.seen((m) => m.update?.toolCallId === "toolu_own" && m.update.status === "failed", "the end of the card");
});

test("a failed turn of Claude's own takes back what it still asks", async (t) => {
  const { w, view } = await start(t);
  await w.sdk.frame(state("running"), toolUse("toolu_own", "Bash", { command: "ls" }));
  const call = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_own" });
  const request = await view.next("permission");
  await w.sdk.frame(ownResult({ subtype: "error_during_execution", is_error: true, errors: ["boom"] }), state("idle"));
  await assert.rejects(call.returned, /aborted/);
  await view.seen((m) => m.t === "permit_done" && m.id === request.id, "the withdrawal");
  await view.seen((m) => m.update?.toolCallId === "toolu_own" && m.update.status === "failed", "the end of the card");
});

for (const [what, compactError, hc] of [
  ["of a failed request", "Error during compaction: API Error: 529 Overloaded.", "error"],
  ["with nothing to compact", "Not enough messages to compact.", "idle"],
]) {
  test("a compaction that failed because " + what + " is said once, and hc shows " + hc, async (t) => {
    const { w, view } = await start(t, terminal);
    const push = await turn(w, view, "/compact");
    // As the real Claude Code sends it: the card's text again as a message of its own.
    await w.sdk.frame(system("status", { status: "compacting", uuid: "s1" }), system("status", { status: null, compact_result: "failed", compact_error: compactError, uuid: "s2" }),
      { type: "assistant", message: { id: "c", model: "<synthetic>", content: [{ type: "text", text: compactError }], usage }, uuid: "u-c" }, result(push));
    assert.equal((await end(view)).t, "turn_end");
    await status(w, hc);
    assert.deepEqual([texts(view), errors(view)], [[], []]);
    assert.equal(messages(view).filter((m) => m.update?.title === "Compact conversation").length, 1);
  });
}
