// node --test mods/acp-view/test/sdk-conversation.test.mjs
// The bridge with acpViewAgent "sdk", on the fake SDK: what belongs to which conversation and to which Claude Code, and
// the order of what the view gets, when things come close together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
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

const NOT_STARTED = "Claude has not started, so there is nothing to clear. Send a message to start it.";
const BUSY = "Claude is working. Stop the turn (or let it finish), then /clear.";
const AGAIN = "Claude Code could not be started again: no claude. Send a message to try again.";
const PNG = { name: "dot.png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==" };
/** What a view has of a conversation: the messages and the ends of their turns. */
const rows = (hello) => hello.history.filter((e) => e.t === "user" || e.t === "turn_end").map((e) => e.text ?? e.t);
const notices = (view) => messages(view).filter((m) => m.t === "notice").map((m) => m.text);
/** The bridge has read all the view sent before. */
const read = async (view, key) => {
  view.send({ t: "render", key, src: "" });
  await view.seen((m) => m.t === "asset" && m.key === key, key + " read");
};
const states = (w) => words(w.tty).map((s) => s.state);
/** assets.save() waits until the file `save-go` is in the bridge's folder. */
const heldSave = async () => {
  const source = await readFile(join(BRIDGE, "assets.mjs"), "utf8");
  const text = source.replace(/async save\(buf, hint = ""\) \{/, (head) => head + '\n    while (!(await exists("save-go"))) await new Promise((r) => setTimeout(r, 10));');
  assert.notEqual(text, source);
  return { "assets.mjs": { text } };
};
const save = (w) => writeFile(join(w.root, "save-go"), "");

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
  await w.sdk.frame(init(NEW), state("idle")); // Claude Code changes the conversation by itself
  await assert.rejects(call.returned, /aborted/);
  await view.seen((m) => m.t === "permit_done" && m.id === request.id && m.optionId === null, "the withdrawal");
  view.send({ t: "permit", id: request.id, optionId: "allow-once" });
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  await status(w, "idle");
  const hello = await fresh(w);
  assert.equal(hello.history.some((e) => e.t === "permission"), false);
});

for (const name of ["/reset", "/new"]) {
  test("a view's " + name + " with a request open is turned down, and the request can still be answered", async (t) => {
    const { w, view } = await start(t);
    await background(w, view);
    const call = await w.sdk.canUseTool("Bash", { command: "touch x" }, { toolUseID: "toolu_child", agentID: "t1" });
    const request = await view.next("permission");
    view.send({ t: "prompt", text: name });
    await read(view, "sent");
    assert.deepEqual(notices(view), [BUSY]);
    view.send({ t: "permit", id: request.id, optionId: "allow-once" });
    assert.equal((await call.returned).behavior, "allow");
    assert.equal(pushes(w), 1);
  });
}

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

/** A bridge whose first start failed, and whose next one will wait. */
async function noStart(t, options = {}) {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, sdkAnswers: { initializationResult: { error: "no claude" } }, ...options });
  t.after(() => w.stop());
  const view = await w.view();
  await view.seen((m) => m.t === "error" || (m.t === "hello" && m.history.some((e) => e.t === "error")), "the failed start");
  await w.sdk.hold("initializationResult");
  return { w, view };
}

/** noStart() with a message of the view that waits for the next start. */
async function failedStart(t, options = {}) {
  const { w, view } = await noStart(t, options);
  view.send({ t: "prompt", text: "do this" });
  await w.sdk.query(2);
  await read(view, "sent");
  return { w, view };
}

test("a message sent after a failed start is shown and goes once, when the start succeeds", async (t) => {
  const { w, view } = await failedStart(t);
  await w.sdk.answer("initializationResult", READY);
  const push = await w.sdk.pushed();
  assert.equal(push.message.content.at(-1).text, "do this");
  await w.sdk.frame(echo(push), result(push));
  await end(view);
  assert.deepEqual(users(view), ["do this"]);
});

test("the view learns of the session before the message that started it, and can save its id", async (t) => {
  const { w, view } = await failedStart(t);
  await w.sdk.answer("initializationResult", READY);
  await view.seen((m) => m.t === "user", "the message");
  assert.deepEqual(messages(view).filter((m) => m.t === "session" || m.t === "user").map((m) => m.t), ["session", "user"]);
});

test("Stop drops a message that waits for claude to start", async (t) => {
  const { w, view } = await failedStart(t);
  view.send({ t: "cancel" });
  await read(view, "stopped");
  await w.sdk.answer("initializationResult", READY);
  await view.seen((m) => m.t === "turn_end" && m.stopReason === "cancelled", "the end of the message");
  assert.deepEqual(users(view), ["do this"]);
  assert.equal(pushes(w), 0);
  const push = await turn(w, view, "next");
  assert.equal(push.message.content.at(-1).text, "next");
});

test("a message stays shown above the error when the start fails again", async (t) => {
  const { w, view } = await failedStart(t);
  await w.sdk.fail("initializationResult", "still no claude");
  await view.seen((m) => m.t === "error" && /still no claude/.test(m.text), "the second failure");
  const shown = (await fresh(w)).history.flatMap((e) => (e.t === "user" ? [e.text] : e.t === "error" ? ["error"] : []));
  assert.deepEqual(shown, ["error", "do this", "error"]);
  assert.equal(pushes(w), 0);
});

test("one start that fails fails all that waited for it, and only a message sent since goes with the next", async (t) => {
  const { w, view } = await noStart(t, terminal);
  view.send({ t: "prompt", text: "first" });
  await w.sdk.query(2);
  await read(view, "first");
  w.type("second");
  await queued(w, 2);
  await w.sdk.fail("initializationResult", "still no claude");
  await view.seen((m) => m.t === "error" && /still no claude/.test(m.text), "the second failure");
  await status(w, "error", /still no claude/);
  await w.sdk.answer("initializationResult", READY);
  view.send({ t: "prompt", text: "third" });
  assert.equal(await sentText(w, 1), "third");
  const shown = (await fresh(w)).history.flatMap((e) => (e.t === "user" ? [e.text] : e.t === "error" ? ["error"] : []));
  assert.deepEqual(shown, ["error", "first", "second", "error", "third"]);
  assert.equal(pushes(w), 1);
});

test("a message sent after a failed resume comes after the transcript that the next try shows", async (t) => {
  const stored = [{ type: "user", uuid: "u1", session_id: OLD, parent_tool_use_id: null, message: { role: "user", content: "earlier" } }];
  const { w, view } = await failedStart(t, { args: ["--resume", OLD], sdkAnswers: { initializationResult: { error: "no claude" }, getSessionMessages: { value: stored } } });
  await w.sdk.answer("initializationResult", READY);
  await w.sdk.pushed();
  const history = (await fresh(w)).history.flatMap((e) => (e.t === "user" ? [e.text] : e.update?.sessionUpdate === "user_message_chunk" ? [e.update.content.text] : []));
  assert.deepEqual(history, ["earlier", "do this"]);
  assert.equal(view.frames.filter((f) => JSON.parse(f).t === "hello").length, 1);
});

test("a /reset with no session is turned down, and the message behind it goes once in the session that starts", async (t) => {
  const { w, view } = await noStart(t);
  view.send({ t: "prompt", text: "/reset" });
  view.send({ t: "prompt", text: "important" });
  await w.sdk.query(2);
  await read(view, "sent");
  assert.deepEqual(notices(view), [NOT_STARTED]);
  await w.sdk.answer("initializationResult", READY);
  const push = await w.sdk.pushed();
  assert.equal(push.message.content.at(-1).text, "important");
  await w.sdk.frame(echo(push), result(push));
  await end(view);
  assert.deepEqual(rows(await fresh(w)), ["important", "turn_end"]);
  assert.deepEqual([pushes(w), w.sdk.queries.length], [1, 2]);
});

test("a /clear of the view with no session is turned down at once, and a Stop leaves nothing to run", async (t) => {
  const { w, view } = await failedStart(t);
  view.send({ t: "prompt", text: "/clear" });
  await read(view, "clear");
  assert.deepEqual(notices(view), [NOT_STARTED]);
  view.send({ t: "cancel" });
  await read(view, "stopped");
  await w.sdk.answer("initializationResult", READY);
  await view.seen((m) => m.t === "turn_end" && m.stopReason === "cancelled", "the end of the message");
  await read(view, "after");
  assert.deepEqual([pushes(w), count(view, "cleared")], [0, 0]);
});

for (const held of [false, true]) {
  test("a picture sent while a start is tried again starts no second claude" + (held ? ", also when it is saved slowly" : ""), async (t) => {
    const { w, view } = await noStart(t, held ? { replace: await heldSave() } : {});
    view.send({ t: "prompt", text: "first" });
    await w.sdk.query(2);
    view.send({ t: "prompt", text: "pic", images: [PNG] });
    await read(view, "sent");
    await w.sdk.answer("initializationResult", READY);
    const first = await w.sdk.pushed();
    if (held) await save(w);
    await view.seen((m) => m.t === "user" && m.text === "pic", "the picture");
    await w.sdk.frame(echo(first), result(first));
    const second = await w.sdk.pushed(2);
    assert.deepEqual([second.message.content.at(-1).text, second.session_id], ["pic", first.session_id]);
    await w.sdk.frame(echo(second), result(second));
    await until(() => count(view, "turn_end") === 2, "both ends");
    await until(() => workingNow(view) === 0, "ready");
    assert.deepEqual([w.sdk.queries.length, count(view, "cleared")], [2, 0]);
    assert.deepEqual(rows(await fresh(w)).filter((r) => r !== "turn_end"), ["first", "pic"]);
  });
}

test("a typed /clear that waits for a start is not overtaken by what the view sends after it", async (t) => {
  const { w, view } = await noStart(t, terminal);
  w.type("/clear");
  await queued(w, 1);
  await w.sdk.query(2);
  view.send({ t: "prompt", text: "secret" });
  await read(view, "secret");
  await w.sdk.answer("initializationResult", READY);
  const clear = await w.sdk.pushed();
  assert.equal(clear.message.content.at(-1).text, "/clear");
  await cleared(w, clear);
  const push = await w.sdk.pushed(2);
  assert.deepEqual([push.message.content.at(-1).text, push.session_id], ["secret", NEW]);
  await w.sdk.frame(echo(push), result(push, { session_id: NEW }));
  await end(view);
  assert.deepEqual(rows(await fresh(w)), ["secret", "turn_end"]);
});

test("text typed behind a picture that waits for the start goes after it", async (t) => {
  const { w, view } = await noStart(t, { ...terminal, replace: await heldSave() });
  view.send({ t: "prompt", text: "pic", images: [PNG] });
  await w.sdk.query(2);
  await read(view, "sent");
  w.type("typed");
  await queued(w, 2);
  await w.sdk.answer("initializationResult", READY);
  await view.next("session");
  await read(view, "started");
  await save(w);
  const push = await w.sdk.pushed();
  assert.equal(push.message.content.at(-1).text, "pic");
  await w.sdk.frame(echo(push), result(push));
  assert.equal(await sentText(w, 2), "typed");
});

test("a /clear typed behind a picture that waits for the start runs after its turn", async (t) => {
  const { w, view } = await noStart(t, { ...terminal, replace: await heldSave() });
  view.send({ t: "prompt", text: "pic", images: [PNG] });
  await w.sdk.query(2);
  await read(view, "sent");
  w.type("/clear");
  await queued(w, 2).catch(() => {});
  await w.sdk.answer("initializationResult", READY);
  await view.next("session");
  await read(view, "started");
  assert.equal(pushes(w), 0);
  await save(w);
  const push = await w.sdk.pushed();
  assert.equal(push.message.content.at(-1).text, "pic");
  await w.sdk.frame(echo(push), result(push));
  await end(view);
  assert.deepEqual([users(view), count(view, "cleared")], [["pic"], 0]);
  assert.equal(await sentText(w, 2), "/clear");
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

// --- a new conversation, and what waits for it -----------------------------------------------------------------------

test("what the new conversation asks before /clear has ended shows in it", async (t) => {
  const { w, view } = await start(t, terminal);
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(init(NEW), echo(push));
  const call = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_child", agentID: "t1" });
  await read(view, "asked");
  assert.equal(count(view, "permission"), 0);
  await w.sdk.frame(result(push, { session_id: NEW }), state("idle"));
  const request = await view.next("permission");
  const order = messages(view).flatMap((m) => (m.t === "cleared" || m.t === "permission" ? [m.t] : m.t === "session" && m.sessionId === NEW ? ["session"]
    : m.update?.toolCallId === "toolu_child" ? ["card"] : []));
  assert.deepEqual(order, ["cleared", "session", "card", "permission"]);
  await status(w, "blocked");
  assert.equal((await fresh(w)).history.some((e) => e.t === "permission"), true);
  view.send({ t: "permit", id: request.id, optionId: "allow-once" });
  assert.equal((await call.returned).behavior, "allow");
});

test("a request of the new conversation that is taken back before /clear has ended leaves nothing asked", async (t) => {
  const { w, view } = await start(t, terminal);
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(init(NEW), echo(push));
  const call = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_child", agentID: "t1" });
  await w.sdk.abort(call.n);
  await assert.rejects(call.returned, /aborted/);
  await w.sdk.frame(result(push, { session_id: NEW }), state("idle"));
  const request = await view.next("permission");
  await view.seen((m) => m.t === "permit_done" && m.id === request.id && m.optionId === null, "the withdrawal");
  await status(w, "idle");
  assert.deepEqual(messages(view).flatMap((m) => (["cleared", "permission", "permit_done"].includes(m.t) ? [m.t] : [])), ["cleared", "permission", "permit_done"]);
});

test("a claude that dies while the mode is set after a /clear says so in the new session", async (t) => {
  const { w, view } = await start(t, terminal);
  const sets = () => w.sdk.calls.filter((c) => c.called === "setPermissionMode").length;
  view.send({ t: "mode", modeId: "auto" });
  await view.seen((m) => m.update?.currentModeId === "auto", "auto");
  const before = sets();
  await w.sdk.hold("setPermissionMode");
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await cleared(w, push, NEW, { permissionMode: "default" });
  await w.sdk.called("setPermissionMode", before + 1);
  await w.sdk.crash(KILL);
  await status(w, "error", BETWEEN);
  await view.seen((m) => m.t === "error", "the error");
  assert.deepEqual(messages(view).flatMap((m) => (m.t === "cleared" || m.t === "error" ? [m.t] : m.t === "session" && m.sessionId === NEW ? ["session"] : [])), ["cleared", "session", "error"]);
  const history = (await fresh(w)).history;
  assert.deepEqual(history.filter((e) => e.t === "error").map((e) => e.text), [BETWEEN]);
  assert.equal(history.find((e) => e.t === "session").error, undefined);
});

test("a claude that dies during a /clear, after the new conversation has begun, never leaves hc idle before the error", async (t) => {
  const { w, view } = await start(t, terminal);
  await status(w, "idle");
  const before = states(w).length;
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(init(NEW), echo(push));
  await w.sdk.crash(KILL);
  await status(w, "error", DIED);
  assert.equal(states(w).slice(before).includes("idle"), false, states(w).join());
  assert.deepEqual((await fresh(w)).history.filter((e) => e.t !== "update").map((e) => (e.t === "session" ? e.sessionId : e.t)), ["cleared", NEW, "error"]);
});

test("a message behind a /reset that was stopped goes once, into the conversation that survived", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  view.send({ t: "prompt", text: "important" });
  await read(view, "sent");
  assert.equal(pushes(w), 1);
  await cleared(w, reset);
  const push = await w.sdk.pushed(2);
  assert.deepEqual([push.message.content.at(-1).text, push.session_id], ["important", NEW]);
  await w.sdk.frame(echo(push), result(push, { session_id: NEW }));
  await end(view);
  assert.deepEqual(rows(await fresh(w)), ["important", "turn_end"]);
});

for (const early of [false, true]) {
  test("a typed /clear behind a /reset runs, " + (early ? "before" : "after") + " the view's message that came " + (early ? "after" : "before") + " it", async (t) => {
    const { w, view } = await start(t, terminal);
    view.send({ t: "prompt", text: "/reset" });
    const reset = await w.sdk.pushed();
    if (early) {
      w.type("/clear");
      await queued(w, 1);
    }
    view.send({ t: "prompt", text: "important" });
    await read(view, "sent");
    if (!early) {
      w.type("/clear");
      await queued(w, 2);
      w.type("behind");
      await queued(w, 3);
    }
    const THIRD = "33333333-2222-3333-4444-555555555555";
    await cleared(w, reset);
    const one = await w.sdk.pushed(2);
    assert.equal(one.message.content.at(-1).text, early ? "/clear" : "important");
    if (early) await cleared(w, one, THIRD);
    else await w.sdk.frame(echo(one), result(one, { session_id: NEW }));
    const two = await w.sdk.pushed(3);
    assert.deepEqual([two.message.content.at(-1).text, two.session_id], early ? ["important", THIRD] : ["/clear", NEW]);
    if (early) {
      await view.seen((m) => m.t === "user" && m.text === "important", "its row");
      assert.deepEqual([(await fresh(w)).sessionId, rows(await fresh(w, "v3"))], [THIRD, ["important"]]);
    } else {
      await cleared(w, two, THIRD);
      const three = await w.sdk.pushed(4);
      assert.deepEqual([three.message.content.at(-1).text, three.session_id], ["behind", THIRD]);
    }
    assert.deepEqual(notices(view), []);
  });
}

test("a /clear of the view behind a /reset is turned down at once, and does not run after a Stop", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  await w.sdk.frame(echo(reset));
  await heard(w, view, "resetting");
  view.send({ t: "prompt", text: "/clear" });
  await read(view, "clear");
  assert.deepEqual(notices(view), [BUSY]);
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.frame(result(reset, { subtype: "error_during_execution", errors: [], terminal_reason: "aborted_streaming" }));
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  await read(view, "after");
  assert.equal(pushes(w), 1);
});

test("a /clear of the view and a message behind a /reset: one new conversation, and the message in it", async (t) => {
  const { w, view } = await start(t);
  for (const text of ["/reset", "/clear", "important"]) view.send({ t: "prompt", text });
  await read(view, "sent");
  assert.deepEqual(notices(view), [BUSY]);
  await cleared(w, await w.sdk.pushed());
  const push = await w.sdk.pushed(2);
  assert.deepEqual([push.message.content.at(-1).text, push.session_id], ["important", NEW]);
  await w.sdk.frame(echo(push), result(push, { session_id: NEW }));
  await end(view);
  assert.equal(count(view, "cleared"), 1);
  assert.deepEqual(rows(await fresh(w)), ["important", "turn_end"]);
});

test("hc is not idle between a /reset and the message the view sent behind it", async (t) => {
  const { w, view } = await start(t, terminal);
  await status(w, "idle");
  const before = states(w).length;
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  view.send({ t: "prompt", text: "important" });
  await read(view, "sent");
  await cleared(w, reset);
  const push = await w.sdk.pushed(2);
  await w.sdk.frame(echo(push), result(push, { session_id: NEW }));
  await end(view);
  await status(w, "idle");
  const said = states(w).slice(before);
  assert.equal(said.indexOf("idle"), said.length - 1, said.join());
});

for (const echoed of [false, true]) {
  test("a result of a /clear that is tagged with the session it leaves ends it" + (echoed ? ", after its echo" : ""), async (t) => {
    const { w, view, session } = await start(t);
    view.send({ t: "prompt", text: echoed ? "/reset" : "/clear" });
    const push = await w.sdk.pushed();
    await w.sdk.frame(init(NEW), ...(echoed ? [echo(push)] : []), result(push, { uuid: "its-own", session_id: session.sessionId }), state("idle"));
    await view.seen((m) => m.t === "session" && m.sessionId === NEW, "the new session");
    await view.seen((m) => m.t === "working" && m.working === 0, "ready");
    const hello = await fresh(w);
    assert.deepEqual([hello.sessionId, hello.working, errors(view)], [NEW, 0, []]);
  });
}

// --- what a turn that ends badly still asks --------------------------------------------------------------------------

/** A turn of Claude's own that asks for a host of the network. */
async function asksForHost(w, view) {
  await w.sdk.frame(state("running"));
  const call = await w.sdk.canUseTool("SandboxNetworkAccess", { host: "example.com" }, { toolUseID: "toolu_net" });
  return { call, request: await view.next("permission") };
}

test("a failed turn of Claude's own takes back what it asks of the network", async (t) => {
  const { w, view } = await start(t, terminal);
  const { call, request } = await asksForHost(w, view);
  await w.sdk.frame(ownResult({ subtype: "error_during_execution", is_error: true, errors: ["boom"] }), state("idle"));
  await view.seen((m) => m.t === "permit_done" && m.id === request.id && m.optionId === null, "the withdrawal");
  await view.seen((m) => m.update?.toolCallId === "toolu_net" && m.update.status === "failed", "the end of the card");
  view.send({ t: "permit", id: request.id, optionId: "allow-once" });
  await assert.rejects(call.returned, /aborted/);
  await status(w, "error");
});

test("a Stop of Claude's own turn that only an idle answers ends what it asked of the network", async (t) => {
  const { w, view } = await start(t);
  await asksForHost(w, view);
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.frame(state("idle"));
  await view.seen((m) => m.update?.toolCallId === "toolu_net" && m.update.status === "failed", "the end of the card");
});

test("a failed turn of Claude's own leaves a background subagent's request, which can still be allowed", async (t) => {
  const { w, view, session } = await start(t);
  await background(w, view);
  const call = await w.sdk.canUseTool("Bash", { command: "touch x" }, { toolUseID: "toolu_child", agentID: "t1" });
  const request = await view.next("permission");
  await w.sdk.frame(init(session.sessionId), ownResult({ session_id: session.sessionId, subtype: "error_during_execution", is_error: true, errors: ["boom"] }));
  await view.seen((m) => m.t === "error", "the failure");
  view.send({ t: "permit", id: request.id, optionId: "allow-once" });
  assert.equal((await call.returned).behavior, "allow");
  assert.equal(count(view, "permit_done"), 1);
});

test("a turn that ends without the results it owes takes back its question", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(toolUse("toolu_b", "Bash", { command: "ls" }));
  const call = await w.sdk.canUseTool("AskUserQuestion", { questions: [{ question: "Go on?", options: [{ label: "Yes" }] }] }, { toolUseID: "confirm_1" });
  const question = await view.next("question");
  await w.sdk.frame(result(push));
  await view.seen((m) => m.t === "question_done" && m.id === question.id && m.action === "cancel", "the withdrawal");
  await assert.rejects(call.returned, /aborted/);
  assert.equal(card(view, "confirm_1").status, "failed");
});

// --- a claude that can't be started again ----------------------------------------------------------------------------

test("a restart that fails fails what waits from hc with it, and starts no further claude", async (t) => {
  const { w, view } = await waiting(t);
  await w.sdk.fail("initializationResult", "no claude");
  await w.sdk.crash(KILL);
  await status(w, "error", /could not be started again/);
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  const shown = (await fresh(w)).history.flatMap((e) => (e.t === "user" || e.t === "error" ? [e.text] : []));
  assert.deepEqual(shown, ["one", "two", DIED, "three", AGAIN]);
  await w.sdk.query(2);
  assert.deepEqual([w.sdk.queries.length, pushes(w)], [2, 1]);
  await w.sdk.answer("initializationResult", READY);
  view.send({ t: "prompt", text: "again" });
  assert.equal(await sentText(w, 2), "again");
});

// --- hc's word and the queue while the agent still has work to tell --------------------------------------------------

/** What hc was told after `from`, once the views have all: it ends in this, and was never idle before it. */
async function lastWord(w, view, from, state) {
  await read(view, "all said");
  await new Promise((r) => setTimeout(r, 200)); // the terminal's output comes on another channel than the view's
  await status(w, state);
  assert.equal(states(w).slice(from, -1).includes("idle"), false, states(w).join());
}

/** A /clear whose new session is there while its mode is still being set. */
async function settingMode(w, view, ...more) {
  view.send({ t: "mode", modeId: "auto" });
  await view.seen((m) => m.update?.currentModeId === "auto", "auto");
  const sets = w.sdk.calls.filter((c) => c.called === "setPermissionMode").length;
  await w.sdk.hold("setPermissionMode");
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  const [reset, begun, echoed, done] = [{ type: "conversation_reset", new_conversation_id: "not-the-id", session_id: push.session_id },
    init(NEW, { permissionMode: "default" }), echo(push), result(push, { session_id: NEW })];
  await w.sdk.frame(...(more.length ? [state("running"), reset, begun, echoed, done, state("idle")] : [reset, begun, echoed, done]));
  await w.sdk.called("setPermissionMode", sets + 1);
}

test("hc ends in the error when claude dies during a /clear that has work events still to come", async (t) => {
  const { w, view } = await start(t, terminal);
  await status(w, "idle");
  const from = states(w).length;
  await settingMode(w, view, "with states");
  await w.sdk.crash(KILL);
  await view.seen((m) => m.t === "error", "the error");
  await lastWord(w, view, from, "error");
});

test("hc ends in the error when the new conversation asked something and claude dies before the /clear's result", async (t) => {
  const { w, view } = await start(t, terminal);
  await status(w, "idle");
  const from = states(w).length;
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(init(NEW), echo(push));
  await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_child", agentID: "t1" });
  await w.sdk.crash(KILL);
  await view.seen((m) => m.t === "permit_done", "the withdrawal");
  await lastWord(w, view, from, "error");
});

test("what was typed goes when claude dies while the mode is set after a /clear", async (t) => {
  const { w, view } = await start(t, terminal);
  await settingMode(w, view);
  w.type("waiting");
  await queued(w, 1);
  await w.sdk.crash(KILL);
  assert.equal(await sentText(w, 2), "waiting");
});

test("hc is not idle between a /reset and the typed text behind it, with Claude Code's states around it", async (t) => {
  const { w, view } = await start(t, terminal);
  await status(w, "idle");
  const from = states(w).length;
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  w.type("next");
  await queued(w, 1);
  await w.sdk.frame(state("running"), init(NEW), echo(reset), result(reset, { session_id: NEW }), state("idle"));
  const push = await w.sdk.pushed(2);
  await w.sdk.frame(echo(push), result(push, { session_id: NEW }));
  await end(view);
  await lastWord(w, view, from, "idle");
});

// --- what goes behind what -------------------------------------------------------------------------------------------

test("a message of the view goes behind one of the view that still waits", async (t) => {
  const { w, view } = await start(t, terminal);
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  view.send({ t: "prompt", text: "first" });
  await read(view, "first");
  w.type("hc");
  await queued(w, 2);
  view.send({ t: "prompt", text: "second" });
  await read(view, "second");
  await cleared(w, reset);
  let push = await w.sdk.pushed(2);
  await view.seen((m) => m.t === "user" && m.text === "first", "first");
  view.send({ t: "prompt", text: "third" });
  await read(view, "third");
  const sent = [push.message.content.at(-1).text];
  for (const n of [3, 4, 5]) {
    await w.sdk.frame(echo(push), result(push, { session_id: NEW }));
    push = await w.sdk.pushed(n);
    sent.push(push.message.content.at(-1).text);
  }
  assert.deepEqual(sent, ["first", "hc", "second", "third"]);
  assert.deepEqual(users(view), ["first", "hc", "second", "third"]);
});

test("text typed behind a /clear that waits for a picture stays behind it", async (t) => {
  const { w, view } = await start(t, { ...terminal, replace: await heldSave() });
  view.send({ t: "prompt", text: "pic", images: [PNG] });
  await read(view, "sent");
  w.type("/clear");
  await queued(w, 1);
  w.type("after");
  await queued(w, 2);
  await save(w);
  const pic = await w.sdk.pushed();
  assert.equal(pic.message.content.at(-1).text, "pic");
  await w.sdk.frame(echo(pic), result(pic));
  const clear = await w.sdk.pushed(2);
  assert.equal(clear.message.content.at(-1).text, "/clear");
  await cleared(w, clear);
  const after = await w.sdk.pushed(3);
  assert.deepEqual([after.message.content.at(-1).text, after.session_id], ["after", NEW]);
});

for (const how of ["answered", "stopped"]) {
  test("typed text that waits for a request outside a turn goes once it is " + how, async (t) => {
    const { w, view } = await start(t, terminal);
    await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_b" });
    const request = await view.next("permission");
    w.type("next");
    await queued(w, 1);
    view.send(how === "answered" ? { t: "permit", id: request.id, optionId: "allow-once" } : { t: "cancel" });
    assert.equal(await sentText(w, 1), "next");
  });
}

test("a message of which nothing is left to send still ends the handoff for hc", async (t) => {
  const { w, view } = await start(t, terminal);
  await status(w, "idle");
  view.send({ t: "prompt", text: "/reset" });
  const reset = await w.sdk.pushed();
  view.send({ t: "prompt", text: "", images: ["/nowhere/gone.png"] });
  await read(view, "sent");
  await cleared(w, reset);
  await view.seen((m) => m.t === "notice" && /Could not attach/.test(m.text), "the notice");
  await status(w, "idle");
});

test("while a message of the view waits for a start that is tried again, something runs and no row is shown", async (t) => {
  const { w, view } = await noStart(t, terminal);
  view.send({ t: "prompt", text: "do this" });
  await w.sdk.query(2);
  await read(view, "sent");
  assert.equal(workingNow(view), 1);
  assert.equal((await fresh(w)).working, 1);
  assert.deepEqual(users(view), []);
  await status(w, "working");
  await w.sdk.fail("initializationResult", "still no claude");
  await view.seen((m) => m.t === "error" && /still no claude/.test(m.text), "the second failure");
  await status(w, "error", /still no claude/);
  await read(view, "failed");
  assert.equal(workingNow(view), 0);
});

test("hc is not idle between a start that is tried again and the view's message that waited for it", async (t) => {
  const { w, view } = await noStart(t, terminal);
  await status(w, "error", /no claude/);
  const from = states(w).length;
  view.send({ t: "prompt", text: "do this" });
  await w.sdk.query(2);
  await w.sdk.answer("initializationResult", READY);
  const push = await w.sdk.pushed();
  await w.sdk.frame(echo(push), result(push));
  await end(view);
  await lastWord(w, view, from, "idle");
});
