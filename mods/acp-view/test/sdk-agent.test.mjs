// node --test mods/acp-view/test/sdk-agent.test.mjs
// The bridge with acpViewAgent "sdk", on the fake SDK: what the view gets and what Claude Code is answered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { userInfo } from "node:os";
import { AGENT_METHODS, BRIDGE, makeWorld, until } from "./world.mjs";

const usage = { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const echo = (push) => ({ ...push, isReplay: true });
const result = (push, more = {}) => ({ type: "result", subtype: "success", is_error: false, result: "", stop_reason: "end_turn", usage, total_cost_usd: 0.01, modelUsage: {}, permission_denials: [], user_message_uuid: push.uuid, ...more });
const aborted = (push) => result(push, { subtype: "error_during_execution", is_error: true, errors: ["aborted"], terminal_reason: "aborted_tools" });
const system = (subtype, more) => ({ type: "system", subtype, ...more });
const toolUse = (id, name, input) => ({ type: "assistant", message: { id: "msg_" + id, model: "claude-opus-5-6", content: [{ type: "tool_use", id, name, input }], usage }, uuid: "u-" + id });
const said = (text, id = "msg_t") => ({ type: "assistant", message: { id, model: "claude-opus-5-6", content: [{ type: "text", text }], usage }, uuid: "u-" + id });
const toolResult = (id, content) => ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const messages = (view) => view.frames.map((f) => JSON.parse(f)).flatMap((m) => (m.t === "hello" ? m.history : [m]));
const updates = (view, kind) => messages(view).filter((m) => m.t === "update" && m.update.sessionUpdate === kind).map((m) => m.update);
const card = (view, id) => Object.assign({}, ...messages(view).filter((m) => m.update?.toolCallId === id).map((m) => m.update));

async function start(t, options = {}) {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, ...options });
  t.after(() => w.stop());
  const view = await w.view();
  const hello = await view.next("hello");
  const session = hello.history.find((m) => m.t === "session") ?? (await view.next("session"));
  return { w, view, session, query: await w.sdk.query() };
}
/** A prompt whose turn has started. */
async function turn(w, view, text = "go", n = 1) {
  view.send({ t: "prompt", text });
  const push = await w.sdk.pushed(n);
  await w.sdk.frame(echo(push));
  return push;
}
const end = (view) => view.next((m) => m.t === "turn_end" || m.t === "error", "end of a turn");

test("starts Claude Code as installed, with HC_TERMINAL_ID, and says which agent", async (t) => {
  const { w, view, session, query } = await start(t, { env: { HC_TERMINAL_ID: "term-7" } });
  assert.equal(session.agent.name, "claude-agent-sdk");
  assert.equal(session.sessionId, query.options.sessionId);
  assert.equal(query.options.env.HC_TERMINAL_ID, "term-7");
  assert.equal(query.options.env.HERDR_ACP_VIEW_BRIDGE, "1");
  assert.equal(query.options.cwd, w.cwd);
  assert.ok(query.options.pathToClaudeCodeExecutable);
  assert.equal(query.options.permissionMode, "auto");
  assert.match(await readFile(w.log, "utf8"), /agent: sdk/);
  await view.seen((m) => (m.t === "hello" ? m.history : [m]).some((e) => e.update?.availableCommands?.some((c) => c.name === "clear")), "the commands");
});

test("has the methods of agent.mjs", async () => {
  // As interface.test.mjs does for the adapter's: read from the source, since creating one needs the SDK.
  const source = await readFile(join(BRIDGE, "sdk-agent.mjs"), "utf8");
  const body = source.slice(source.lastIndexOf("  return {\n"));
  const names = [...body.matchAll(/^    (?:async )?([a-zA-Z]+)(?:\(|:|,)/gm)].map((m) => m[1]);
  assert.deepEqual(names.sort(), [...AGENT_METHODS].sort());
});

for (const [name, setup, message] of [
  ["a claude that refuses to start", { sdkAnswers: { initializationResult: { error: "Claude Code returned an error result: Invalid proxy URL" } } }, /^Could not start Claude: Invalid proxy URL\. Send a message to try again\.$/],
  ["a settings file Claude Code skipped", { sdkAnswers: { getSettings: { value: { errors: [{ file: "/h/.claude/settings.json", path: "", message: "Invalid JSON" }] } } } }, /settings\.json.*would not apply/],
]) {
  test("no session with " + name, async (t) => {
    const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, ...setup });
    t.after(() => w.stop());
    const view = await w.view();
    const error = await view.seen((m) => m.t === "error" || (m.t === "hello" && m.history.some((e) => e.t === "error")), "the error");
    assert.match((error.history?.find((e) => e.t === "error") ?? error).text, message);
    assert.equal(messages(view).some((m) => m.t === "session"), false);
  });
}

test("a claude that dies before it answers fails the start instead of hanging", async (t) => {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, sdkAnswers: { initializationResult: { hold: true } } });
  t.after(() => w.stop());
  const view = await w.view();
  await w.sdk.query();
  await w.sdk.crash("Claude Code process exited with code 1");
  const error = await view.seen((m) => m.t === "error" || (m.t === "hello" && m.history.some((e) => e.t === "error")), "the error");
  assert.match((error.history?.find((e) => e.t === "error") ?? error).text, /^Could not start Claude: .*code 1/);
});

const died = (how) => `Claude Code ended unexpectedly (${how}) in the middle of this turn. The conversation is saved: send a message to go on in it.`;
const ends = (view) => messages(view).filter((m) => m.t === "turn_end" || m.t === "error").map((m) => m.stopReason ?? m.text);
/** The query that got the nth message. */
const pushedTo = (w, n) => w.sdk.calls.filter((c) => c.called === "push")[n - 1].q;
/** The next message after claude ended: a new query that resumes, and its turn. */
async function goOn(w, view, sessionId, n) {
  view.send({ t: "prompt", text: "go on" });
  const query = await w.sdk.query(2);
  assert.equal(query.options.resume, sessionId);
  assert.equal(query.options.sessionId, undefined);
  const push = await w.sdk.pushed(n);
  assert.equal(pushedTo(w, n), query.q);
  assert.equal(push.session_id, sessionId);
  await w.sdk.frame(echo(push), said("back", "msg_back"), result(push));
  assert.equal((await end(view)).stopReason, "end_turn");
  return query;
}

test("a claude killed in a turn ends it once with plain words, and the next message goes on in the same session", async (t) => {
  const { w, view, session } = await start(t);
  view.send({ t: "mode", modeId: "plan" });
  view.send({ t: "config", configId: "model", value: "haiku" });
  view.send({ t: "config", configId: "effort", value: "high" });
  await w.sdk.called("applyFlagSettings");
  await turn(w, view);
  await w.sdk.frame(said("Looking"), toolUse("toolu_a", "Bash", { command: "ls" }));
  const call = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_a" });
  const ask = await view.next("permission");
  await w.sdk.crash("Claude Code process terminated by signal SIGKILL");
  await assert.rejects(call.returned, /aborted/);
  await view.seen((m) => m.t === "permit_done" && m.id === ask.id && m.optionId === null);
  assert.equal((await end(view)).text, died("signal SIGKILL"));
  assert.equal(card(view, "toolu_a").status, "failed");

  const again = await goOn(w, view, session.sessionId, 2);
  assert.equal(again.options.permissionMode, "plan");
  assert.deepEqual((await w.sdk.called("setModel", 2)).args, ["haiku"]);
  assert.deepEqual((await w.sdk.called("applyFlagSettings", 2)).args, [{ effortLevel: "high" }]);
  assert.deepEqual(ends(view), [died("signal SIGKILL"), "end_turn"]);
  const count = (type) => messages(view).filter((m) => m.t === type).length;
  assert.deepEqual([count("session"), count("exit"), count("permit_done")], [1, 0, 1]);
  assert.ok(w.running());
});

test("a kill while a question is open, text streams and a message waits settles each once", async (t) => {
  const { w, view, session } = await start(t);
  await turn(w, view, "one");
  view.send({ t: "prompt", text: "two" });
  await view.seen((m) => m.t === "user" && m.text === "two", "the second message");
  const stream = (event) => ({ type: "stream_event", parent_tool_use_id: null, uuid: "s", event });
  await w.sdk.frame(stream({ type: "message_start", message: { id: "m", model: "claude-opus-5-6", usage } }),
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Half a" } }));
  const question = await w.sdk.canUseTool("AskUserQuestion", { questions: [{ question: "Which?", options: [{ label: "A" }] }] }, { toolUseID: "toolu_q" });
  await view.next("question");
  await w.sdk.crash("Claude Code process exited with code 137");
  await assert.rejects(question.returned, /aborted/);
  await end(view);
  await end(view);
  assert.deepEqual(ends(view), [died("exit code 137"), died("exit code 137")]);
  assert.equal(card(view, "toolu_q").status, "failed");
  assert.equal(messages(view).filter((m) => m.t === "question_done").length, 1);
  await goOn(w, view, session.sessionId, 2);
  assert.equal(ends(view).length, 3);
});

test("a claude that ends between turns is started again by the next message, without a word", async (t) => {
  const { w, view, session } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(result(push));
  await end(view);
  await w.sdk.crash("Claude Code process exited with code 1");
  await goOn(w, view, session.sessionId, 2);
  assert.deepEqual(ends(view), ["end_turn", "end_turn"]);
});

test("a restart that fails says why, and the next message tries again", async (t) => {
  const { w, view, session } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(result(push));
  await end(view);
  await w.sdk.answer("getSettings", { errors: [{ file: "/h/s.json", path: "", message: "Invalid JSON" }] });
  await w.sdk.crash("Claude Code process exited with code 1");
  view.send({ t: "prompt", text: "anyone?" });
  assert.match((await end(view)).text, /^Claude Code could not be started again: Claude Code skipped \/h\/s\.json .*would not apply.*Send a message to try again\.$/);
  await w.sdk.answer("getSettings", { effective: {}, sources: [], applied: {} });
  view.send({ t: "prompt", text: "now?" });
  const query = await w.sdk.query(3);
  assert.equal(query.options.resume, session.sessionId);
  const sent = await w.sdk.pushed(2);
  assert.equal(sent.message.content[0].text, "now?");
  await w.sdk.frame(echo(sent), result(sent));
  assert.equal((await end(view)).stopReason, "end_turn");
});

test("Stop while claude is started again drops the message that waits for it", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(result(push));
  await end(view);
  await w.sdk.crash("Claude Code process exited with code 1");
  await w.sdk.hold("getSettings");
  view.send({ t: "prompt", text: "no, wait" });
  await w.sdk.called("getSettings", 2);
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.answer("getSettings", { effective: {}, sources: [], applied: {} });
  assert.equal((await end(view)).stopReason, "cancelled");
  view.send({ t: "prompt", text: "now" });
  assert.equal((await w.sdk.pushed(2)).message.content[0].text, "now");
});

// A claude that ended before it answered anything may have left no transcript to resume.
test("a session that never got an answer is started under its id when there is nothing to resume", async (t) => {
  const { w, view, session } = await start(t);
  await w.sdk.fail("initializationResult", `Claude Code returned an error result: No conversation found with session ID: x`);
  await w.sdk.crash("Claude Code process exited with code 1");
  view.send({ t: "prompt", text: "hello" });
  assert.equal((await w.sdk.query(2)).options.resume, session.sessionId);
  assert.equal((await w.sdk.query(3)).options.sessionId, session.sessionId);
  assert.match((await end(view)).text, /^Claude Code could not be started again: No conversation found/);
});

test("a start that failed is tried again by the next message", async (t) => {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, sdkAnswers: { getSettings: { value: { errors: [{ file: "/h/s.json", path: "", message: "Invalid JSON" }] } } } });
  t.after(() => w.stop());
  const view = await w.view();
  await view.seen((m) => (m.t === "hello" ? m.history : [m]).some((e) => e.t === "error"), "the error");
  await w.sdk.answer("getSettings", { effective: {}, sources: [], applied: {} });
  view.send({ t: "prompt", text: "hello" });
  const session = await view.next("session");
  const query = await w.sdk.query(2);
  assert.equal(session.sessionId, query.options.sessionId);
  const push = await w.sdk.pushed();
  assert.equal(pushedTo(w, 1), query.q);
  await w.sdk.frame(echo(push), result(push));
  assert.equal((await end(view)).stopReason, "end_turn");
});

// Claude Code's own message about a failed request and the result that says the same, as measured on the real SDK.
test("a failed request is said once, in plain words, and the next message goes to the same claude", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  const words = "Not logged in · Please run /login";
  await w.sdk.frame({ type: "assistant", parent_tool_use_id: null, uuid: "u-e", error: "authentication_failed", is_api_error_message: true, api_error: "no_credential",
    message: { id: "e", model: "<synthetic>", content: [{ type: "text", text: words }], usage } },
    result(push, { is_error: true, result: words, api_error: "no_credential", terminal_reason: "api_error" }));
  assert.equal((await end(view)).text, "Claude Code is not logged in. Run claude in a terminal and log in with /login, then send your message again.");
  assert.deepEqual(updates(view, "agent_message_chunk"), []);
  const next = await turn(w, view, "again", 2);
  assert.equal(pushedTo(w, 2), pushedTo(w, 1));
  await w.sdk.frame(result(next));
  assert.equal((await end(view)).stopReason, "end_turn");
});

test("what a subagent asks for before its frames shows inside its card", async (t) => {
  const { w, view } = await start(t);
  await turn(w, view);
  await w.sdk.frame(toolUse("toolu_agent", "Agent", { description: "d", prompt: "p" }), system("task_started", { task_id: "ag1", tool_use_id: "toolu_agent", task_type: "local_agent" }));
  await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_sub", agentID: "ag1" });
  await view.next("permission");
  await w.sdk.canUseTool("AskUserQuestion", { questions: [{ question: "Which?", options: [{ label: "A" }] }] }, { toolUseID: "toolu_ask", agentID: "ag1" });
  await view.next("question");
  for (const id of ["toolu_sub", "toolu_ask"]) {
    await view.seen((m) => m.update?.toolCallId === id, "the card of " + id);
    assert.equal(card(view, id)._meta?.claudeCode?.parentToolUseId, "toolu_agent", id);
  }
});

test("text and thinking, streamed and repeated, arrive once", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  const event = (e) => ({ type: "stream_event", event: e });
  await w.sdk.frame(
    event({ type: "message_start", message: { id: "msg_t", model: "claude-opus-5-6", usage } }),
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } }),
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo." } }),
    said("Hello."),
    result(push),
  );
  const done = await end(view);
  assert.deepEqual([done.stopReason, done.usage.outputTokens], ["end_turn", 2]);
  assert.equal(updates(view, "agent_message_chunk").map((u) => u.content.text).join(""), "Hello.");
});

test("an allow follows only a chosen allow option of that request", async (t) => {
  const { w, view } = await start(t);
  await turn(w, view);
  const ask = async (id) => {
    const call = await w.sdk.canUseTool("Bash", { command: "rm -r x" }, { toolUseID: id });
    return { call, request: await view.next("permission") };
  };
  const yes = await ask("toolu_1");
  assert.deepEqual(yes.request.options.map((o) => [o.optionId, o.name]), [["allow-once", "Yes"], ["reject", "No"]]);
  view.send({ t: "permit", id: yes.request.id, optionId: "allow-once" });
  assert.equal((await yes.call.returned).behavior, "allow");

  const no = await ask("toolu_2");
  view.send({ t: "permit", id: no.request.id, optionId: "reject" });
  assert.equal((await no.call.returned).behavior, "deny");

  // Not offered: no "always" without a suggested rule.
  const forged = await ask("toolu_3");
  view.send({ t: "permit", id: forged.request.id, optionId: "allow-with-updates" });
  await assert.rejects(forged.call.returned, /not offered/);

  const empty = await ask("toolu_4");
  view.send({ t: "permit", id: empty.request.id });
  await assert.rejects(empty.call.returned, /aborted/);

  const withdrawn = await ask("toolu_5");
  await w.sdk.abort(withdrawn.call.n);
  await assert.rejects(withdrawn.call.returned, /aborted/);
  await view.seen((m) => m.t === "permit_done" && m.id === withdrawn.request.id && m.optionId === null);

  // An answer to a request that is over, or to one that never was, answers nothing.
  const waiting = await ask("toolu_6");
  view.send({ t: "permit", id: withdrawn.request.id, optionId: "allow-once" });
  view.send({ t: "permit", id: "p99", optionId: "allow-once" });
  view.send({ t: "cancel" });
  await assert.rejects(waiting.call.returned, /aborted/);

  // What stopped work still asks for is denied, unseen.
  const late = await w.sdk.canUseTool("Bash", { command: "rm -r y" }, { toolUseID: "toolu_7" });
  assert.equal((await late.returned).behavior, "deny");
  assert.equal(messages(view).filter((m) => m.t === "permission").length, 6);
});

test("a Write's request shows what it overwrites", async (t) => {
  const { w, view } = await start(t);
  await writeFile(join(w.cwd, "a.txt"), "old\n");
  await turn(w, view);
  await w.sdk.canUseTool("Write", { file_path: join(w.cwd, "a.txt"), content: "new\n" }, { toolUseID: "toolu_w" });
  const request = await view.next("permission");
  assert.match(request.toolCall.content[0].unified, /-old\n\+new/);
});

// The agent's own order, so without bridge.mjs, which can send a request ahead of an update that came before it.
test("the agent sends the card before the request", async (t) => {
  const driver = `import { createAgent } from "./sdk-agent.mjs";
const cwd = process.argv[process.argv.indexOf("--cwd") + 1];
const agent = createAgent({ cwd, emit: (ev) => process.stdout.write(JSON.stringify(ev) + "\\n"), log() {}, stderr() {} });
setInterval(() => {}, 1000);
await agent.start({});
await agent.prompt([{ type: "text", text: "go" }]);
`;
  const w = await makeWorld({ replace: { "bridge.mjs": { text: driver } }, noInfo: true });
  t.after(() => w.stop());
  await w.sdk.pushed();
  await w.sdk.canUseTool("Write", { file_path: join(w.cwd, "a.txt"), content: "new\n" }, { toolUseID: "toolu_w" });
  const events = () => w.stdout.split("\n").slice(0, -1).map((l) => JSON.parse(l));
  await until(() => events().some((e) => e.t === "permission") && events().some((e) => e.update?.toolCallId === "toolu_w"), "the card and the request");
  const order = events().filter((e) => e.t === "permission" || e.update?.toolCallId === "toolu_w").map((e) => e.update?.sessionUpdate ?? e.t);
  assert.deepEqual(order, ["tool_call", "permission"]);
});

test("stop ends a turn that streams, runs a tool or waits, no card stays running, and the next message works", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "cancel" }); // without a turn: harmless
  const streaming = await turn(w, view);
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt", 2);
  await w.sdk.frame(said("too late"), aborted(streaming));
  assert.equal((await end(view)).stopReason, "cancelled");
  assert.deepEqual(updates(view, "agent_message_chunk"), []);

  const tool = await turn(w, view, "run", 2);
  await w.sdk.frame(toolUse("toolu_run", "Bash", { command: "sleep 9" }));
  await view.seen((m) => m.update?.toolCallId === "toolu_run");
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt", 3);
  await w.sdk.frame(aborted(tool));
  assert.equal((await end(view)).stopReason, "cancelled");
  assert.equal(card(view, "toolu_run").status, "failed");

  const waiting = await turn(w, view, "ask", 3);
  const question = await w.sdk.canUseTool("AskUserQuestion", { questions: [{ question: "Which?", options: [{ label: "A" }] }] }, { toolUseID: "toolu_q" });
  await view.next("question");
  view.send({ t: "cancel" });
  await assert.rejects(question.returned, /aborted/);
  await view.seen((m) => m.t === "question_done" && m.action === "cancel");
  await w.sdk.frame(aborted(waiting));
  assert.equal((await end(view)).stopReason, "cancelled");
  assert.equal(card(view, "toolu_q").status, "failed");

  const next = await turn(w, view, "again", 4);
  await w.sdk.frame(said("back"), result(next));
  assert.equal((await end(view)).stopReason, "end_turn");
  assert.equal(updates(view, "agent_message_chunk").at(-1).content.text, "back");
});

test("a stopped turn whose result never comes still ends", async (t) => {
  const source = await readFile(join(BRIDGE, "sdk-turns.mjs"), "utf8");
  assert.ok(source.includes("STOP_MS = 30_000"));
  const { w, view } = await start(t, { replace: { "sdk-turns.mjs": { text: source.replace("STOP_MS = 30_000", "STOP_MS = 100") } } });
  const stuck = await turn(w, view);
  view.send({ t: "cancel" });
  assert.equal((await end(view)).stopReason, "cancelled");

  // The next message is heard and may ask to run a tool, also with the stopped turn's result still to come.
  const next = await turn(w, view, "again", 2);
  const call = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_next" });
  view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "allow-once" });
  assert.equal((await call.returned).behavior, "allow");
  await w.sdk.frame(aborted(stuck), said("heard"));
  await view.seen((m) => m.update?.content?.text === "heard");
  assert.notEqual(card(view, "toolu_next").status, "failed", "the late result closes nothing of the next turn");
  await w.sdk.frame(toolResult("toolu_next", "ok"), result(next));
  assert.equal((await end(view)).stopReason, "end_turn");
  assert.equal(card(view, "toolu_next").status, "completed");
});

test("a second message while a turn runs: each is answered once", async (t) => {
  const { w, view } = await start(t);
  const first = await turn(w, view, "one");
  view.send({ t: "prompt", text: "two" });
  await view.seen((m) => m.t === "user" && m.text === "two", "the second message");
  await w.sdk.frame(result(first));
  const second = await w.sdk.pushed(2);
  await w.sdk.frame(echo(second), result(second));
  await end(view);
  await end(view);
  assert.deepEqual(messages(view).filter((m) => m.t === "turn_end" || m.t === "error").map((m) => m.stopReason ?? m.text), ["end_turn", "end_turn"]);
});

test("questions and MCP forms get their answers back; a URL form is refused unseen", async (t) => {
  const { w, view } = await start(t);
  await turn(w, view);
  const input = { questions: [{ question: "Which?", header: "Pick", options: [{ label: "A" }, { label: "B" }] }] };
  const ask = async (id, action, content) => {
    const call = await w.sdk.canUseTool("AskUserQuestion", input, { toolUseID: id });
    const question = await view.next("question");
    assert.equal(question.toolCallId, id);
    view.send({ t: "answer", id: question.id, action, content });
    return call.returned;
  };
  assert.deepEqual((await ask("toolu_1", "accept", { question_0: "B" })).updatedInput.answers, { "Which?": "B" });
  assert.deepEqual((await ask("toolu_2", "decline")).updatedInput.answers, {});
  await assert.rejects(ask("toolu_3", "cancel"), /aborted/);

  const form = { serverName: "s", message: "Name?", mode: "form", requestedSchema: { type: "object", properties: { name: { type: "string" } } } };
  const filled = await w.sdk.elicit(form);
  view.send({ t: "answer", id: (await view.next("question")).id, action: "accept", content: { name: "n" } });
  assert.deepEqual(await filled.returned, { action: "accept", content: { name: "n" } });

  const gone = await w.sdk.elicit(form);
  const shown = await view.next("question");
  await w.sdk.abort(gone.n);
  assert.deepEqual(await gone.returned, { action: "cancel" });
  await view.seen((m) => m.t === "question_done" && m.id === shown.id);

  const url = await w.sdk.elicit({ serverName: "s", message: "Open", mode: "url", url: "https://example.com" });
  assert.deepEqual(await url.returned, { action: "cancel" });
  assert.equal(messages(view).filter((m) => m.t === "question").length, 5);

  const dialog = await w.sdk.dialog({ dialogKind: "refusal_fallback_prompt", payload: { originalModel: "a", fallbackModel: "b" } });
  view.send({ t: "answer", id: (await view.next("question")).id, action: "decline" });
  assert.deepEqual(await dialog.returned, { behavior: "completed", result: "cancelled" });
});

test("approving a plan sets the mode it names; keeping to plan stops the turn", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  const approve = await w.sdk.canUseTool("ExitPlanMode", { plan: "p" }, { toolUseID: "toolu_p" });
  view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "exit-plan-accept-edits" });
  await assert.rejects(approve.returned, /not offered/); // this session offers auto and bypass instead
  const again = await w.sdk.canUseTool("ExitPlanMode", { plan: "p" }, { toolUseID: "toolu_p2" });
  view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "exit-plan-default" });
  assert.deepEqual((await again.returned).updatedPermissions, [{ type: "setMode", mode: "default", destination: "session" }]);
  await view.seen((m) => m.update?.sessionUpdate === "current_mode_update" && m.update.currentModeId === "default");

  const keep = await w.sdk.canUseTool("ExitPlanMode", { plan: "p" }, { toolUseID: "toolu_p3" });
  view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "reject" });
  assert.deepEqual([(await keep.returned).behavior, (await keep.returned).interrupt], ["deny", true]);
  await w.sdk.frame(aborted(push));
  assert.equal((await end(view)).stopReason, "cancelled");
});

test("mode, model and effort are set on Claude Code, and its own changes are reported", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "mode", modeId: "plan" });
  assert.deepEqual((await w.sdk.called("setPermissionMode")).args, ["plan"]);
  await view.seen((m) => m.update?.currentModeId === "plan");

  view.send({ t: "config", configId: "model", value: "haiku" });
  assert.deepEqual((await w.sdk.called("setModel")).args, ["haiku"]);
  view.send({ t: "config", configId: "effort", value: "high" });
  assert.deepEqual((await w.sdk.called("applyFlagSettings")).args, [{ effortLevel: "high" }]);
  const value = (m, id) => m.update?.configOptions?.find((o) => o.id === id)?.currentValue;
  await view.seen((m) => value(m, "model") === "haiku" && value(m, "effort") === "high", "the options");

  view.send({ t: "config", configId: "model", value: "nope" });
  await view.seen((m) => m.t === "notice" && /Invalid value/.test(m.text));
  view.send({ t: "mode", modeId: "dontAsk" });
  await view.seen((m) => m.t === "notice" && /not available/.test(m.text));

  await w.sdk.frame(system("status", { permissionMode: "acceptEdits" }));
  await view.seen((m) => m.update?.currentModeId === "acceptEdits");
  await (await w.sdk.hook("PostToolUse", { tool_name: "EnterPlanMode", tool_input: {}, tool_response: {}, tool_use_id: "toolu_e" }, "toolu_e")).returned;
  await until(() => updates(view, "current_mode_update").at(-1)?.currentModeId === "plan", "plan mode");
  await (await w.sdk.hook("PostModelSwitch", { source: "slash", to_model: "claude-opus-5-6" }, undefined)).returned;
  await view.seen((m) => ["default", "opus"].includes(value(m, "model")), "the other model");
  await w.sdk.frame(system("commands_changed", { commands: [{ name: "new-skill", description: "d", argumentHint: "" }] }));
  await view.seen((m) => m.update?.availableCommands?.some((c) => c.name === "new-skill"), "the commands");
});

test("images and MCP commands reach Claude as it reads them", async (t) => {
  const { w, view } = await start(t);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  view.send({ t: "prompt", text: "/mcp:srv:do it", images: [{ name: "a.png", data: png }] });
  const push = await w.sdk.pushed();
  assert.deepEqual(push.message.content, [
    { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
    { type: "text", text: "/srv:do (MCP) it" },
  ]);
});

// --- /clear: Claude Code's own, in the stream ------------------------------------------------------------------------

const NEW = "11111111-2222-3333-4444-555555555555";
const init = (sessionId, more = {}) => system("init", { session_id: sessionId, capabilities: [], permissionMode: "auto", ...more });
/** What Claude Code sends for a /clear (probe p4-clear-plain). */
const cleared = (w, push, sessionId = NEW, more = {}) => w.sdk.frame(
  { type: "conversation_reset", new_conversation_id: "not-the-id", session_id: push.session_id },
  init(sessionId, more), echo(push), result(push, { session_id: sessionId }));
const sessions = (view) => messages(view).filter((m) => m.t === "session").map((m) => m.sessionId);
const errors = (view) => messages(view).filter((m) => m.t === "error").map((m) => m.text);
const texts = (view, kind = "agent_message_chunk") => updates(view, kind).map((u) => u.content.text);
const notCleared = async (w, view, why, pushes) => {
  await view.seen((m) => m.t === "error", "the error");
  assert.equal(errors(view).at(-1), "Could not clear the session: " + why);
  assert.equal(messages(view).some((m) => m.t === "cleared"), false);
  const push = await turn(w, view, "still here", pushes);
  assert.equal(push.message.content.at(-1).text, "still here");
  return push;
};

test("/clear is Claude Code's own: the same process goes on under a new id, in the same mode", async (t) => {
  const { w, view, session } = await start(t);
  view.send({ t: "mode", modeId: "plan" });
  await view.seen((m) => m.update?.currentModeId === "plan", "the mode");
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  assert.deepEqual(push.message.content, [{ type: "text", text: "/clear" }]);
  assert.equal(push.session_id, session.sessionId);
  await cleared(w, push, NEW, { permissionMode: "default" });
  await view.seen((m) => m.t === "cleared");
  const next = await view.next((m) => m.t === "session" && m.sessionId === NEW);
  assert.equal(next.modes.currentModeId, "plan");
  await view.next((m) => m.update?.sessionUpdate === "available_commands_update", "the commands of the new session");
  await view.seen((m) => m.t === "working" && m.working === 0);
  assert.deepEqual((await w.sdk.called("setPermissionMode", 2)).args, ["plan"]);
  assert.equal(messages(view).filter((m) => m.update?.sessionUpdate === "current_mode_update").at(-1).update.currentModeId, "plan");
  assert.equal(w.sdk.queries.length, 1);
  const after = await turn(w, view, "hello again", 2);
  assert.equal(after.session_id, NEW);
  await w.sdk.frame(said("fresh"), result(after, { session_id: NEW }));
  assert.equal((await end(view)).stopReason, "end_turn");
  assert.deepEqual(texts(view), ["fresh"]);
  assert.deepEqual(errors(view), []);
});

test("a /clear that gives no new session says so, and the old one goes on", async (t) => {
  const { w, view, session } = await start(t);
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(echo(push), result(push, { session_id: session.sessionId }));
  assert.equal((await notCleared(w, view, "Claude Code did not start a new conversation", 2)).session_id, session.sessionId);
});

test("a /clear that is stopped before it ran says so", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/clear" });
  await w.sdk.pushed();
  view.send({ t: "cancel" });
  await notCleared(w, view, "it was stopped before it ran", 2);
});

test("a /clear that Claude Code fails says why", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(echo(push), result(push, { is_error: true, result: "no room" }));
  await notCleared(w, view, "no room", 2);
});

for (const name of ["/reset", "/new x"]) {
  test(name + " is Claude Code's to run, and the pane follows the new session", async (t) => {
    const { w, view } = await start(t);
    view.send({ t: "prompt", text: name });
    const push = await w.sdk.pushed();
    assert.equal(push.message.content.at(-1).text, name);
    await cleared(w, push);
    await view.seen((m) => m.t === "cleared");
    await view.next((m) => m.t === "session" && m.sessionId === NEW);
    await view.seen((m) => m.t === "working" && m.working === 0);
    const after = await turn(w, view, "after", 2);
    assert.equal(after.session_id, NEW);
    await w.sdk.frame(result(after, { session_id: NEW }));
    assert.equal((await end(view)).stopReason, "end_turn");
    assert.deepEqual(ends(view), ["end_turn"]);
    assert.deepEqual(sessions(view).slice(-1), [NEW]);
    const v2 = await w.view("v2");
    assert.deepEqual((await v2.next("hello")).history.filter((m) => m.t === "user").map((m) => m.text), ["after"]);
  });
}

test("the person's own /clear runs, and the session stays", async (t) => {
  const commands = [{ name: "clear", description: "mine", argumentHint: "" }];
  const { w, view, session } = await start(t, { sdkAnswers: { initializationResult: { value: { commands, agents: [], models: [{ value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default" }] } }, supportedCommands: { value: commands } } });
  view.send({ t: "prompt", text: "/clear" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(echo(push), said("cleared my things"), result(push, { session_id: session.sessionId }));
  assert.equal((await end(view)).stopReason, "end_turn");
  assert.equal(messages(view).some((m) => m.t === "cleared"), false);
});

test("a background command that outlives /clear reports into the new session, and a late frame of the old one moves nothing back", async (t) => {
  const { w, view, session } = await start(t);
  view.send({ t: "prompt", text: "/clear" });
  await cleared(w, await w.sdk.pushed());
  await view.seen((m) => m.t === "session" && m.sessionId === NEW);
  await view.seen((m) => m.t === "working" && m.working === 0);
  await w.sdk.frame(system("task_notification", { session_id: NEW, task_id: "b", tool_use_id: "toolu_old", status: "completed" }),
    system("session_state_changed", { state: "running" }), init(NEW), said("the command ended"),
    result({}, { session_id: NEW, user_message_uuid: undefined, origin: { kind: "task-notification" } }),
    result({ uuid: "late" }, { session_id: session.sessionId, origin: { kind: "task-notification" } }),
    system("session_state_changed", { state: "idle" }));
  await until(() => texts(view).includes("the command ended"), "the report");
  const v2 = await w.view("v2");
  const hello = await v2.next("hello");
  assert.equal(hello.sessionId, NEW);
  assert.equal(hello.history.filter((m) => m.t === "cleared").length, 1);
});

test("the terminal: a queued /clear runs on its own, and what is behind it goes to the new session", async (t) => {
  const { w, view } = await start(t, { pty: true, hc: true });
  const first = await turn(w, view, "one");
  w.type("/clear");
  await w.ttyUntil((tty) => tty.includes("(queued: 1 message"), "the queue");
  w.type("after");
  await w.ttyUntil((tty) => tty.includes("(queued: 2 message"), "the queue");
  await w.sdk.frame(result(first));
  const clear = await w.sdk.pushed(2);
  assert.deepEqual(clear.message.content, [{ type: "text", text: "/clear" }]);
  await cleared(w, clear);
  const after = await w.sdk.pushed(3);
  assert.deepEqual(after.message.content, [{ type: "text", text: "after" }]);
  assert.equal(after.session_id, NEW);
});

// --- resume ----------------------------------------------------------------------------------------------------------

const OLD = "99999999-8888-7777-6666-555555555555";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const stored = (type, uuid, content, more = {}) => ({ type, uuid, session_id: OLD, parent_tool_use_id: null, message: { role: type, content, ...(type === "assistant" ? { id: "msg_" + uuid, model: "claude-haiku-5-5", usage } : {}) }, ...more });
const CHAIN = [
  stored("user", "u1", [{ type: "text", text: "look at this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: png } }, { type: "text", text: "please" }]),
  stored("assistant", "a1", [{ type: "text", text: "a picture" }]),
];
const RECORDS = [{ type: "user", uuid: "u1", origin: { kind: "human" }, permissionMode: "acceptEdits" }];
const answers = (more = {}) => ({ getSessionMessages: { value: CHAIN }, importSessionToStore: { value: RECORDS }, ...more });
const resume = async (t, sdkAnswers = answers(), options = {}) => {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, args: ["--resume", OLD], sdkAnswers, ...options });
  t.after(() => w.stop());
  return { w, view: await w.view() };
};
const sessionOf = async (view) => {
  const hello = await view.next("hello");
  return hello.history.find((m) => m.t === "session") ?? view.next("session");
};
/** What a view has of the conversation: the kinds up to the session, and the words of each side. */
const transcript = (view) => messages(view).filter((m) => m.t === "session" || m.t === "notice" || m.update?.sessionUpdate?.endsWith("_chunk"))
  .map((m) => (m.t === "session" ? "session" : m.t === "notice" ? "notice" : m.update.content.text ?? m.update.content.type));
const EARLIER = ["look at this", "image", "please", "a picture", "session"];
/** What a fresh Claude Code says of itself, for a query whose first answer was held. */
const READY = { commands: [], agents: [], models: [{ value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default" }], claude_code_version: "1" };

test("a resumed session shows its messages, each once and in order, before the session, and goes on under its id", async (t) => {
  const { w, view } = await resume(t, answers({ getContextUsage: { value: { totalTokens: 1234, rawMaxTokens: 200000 } } }));
  const session = await sessionOf(view);
  assert.equal(session.sessionId, OLD);
  const query = await w.sdk.query();
  assert.equal(query.options.resume, OLD);
  assert.equal(query.options.sessionId, undefined);
  assert.equal(query.options.permissionMode, "acceptEdits");
  assert.equal(session.modes.currentModeId, "acceptEdits");
  assert.equal(session.configOptions.find((o) => o.id === "model").currentValue, "haiku");
  assert.deepEqual(transcript(view), EARLIER);
  const usageNow = () => messages(view).find((m) => m.t === "usage")?.update;
  await until(usageNow, "the context");
  assert.deepEqual([usageNow().used, usageNow().size], [1234, 200000]);
  const push = await turn(w, view, "next");
  assert.equal(push.session_id, OLD);
  await w.sdk.frame(said("sure"), result(push, { session_id: OLD }));
  assert.equal((await end(view)).stopReason, "end_turn");
  // A view that comes again, as after a reload of the mod.
  const v2 = await w.view("v2");
  await v2.next("hello");
  assert.deepEqual(transcript(v2), [...EARLIER, "sure"]);
  assert.equal(w.sdk.queries.length, 1);
});

test("a compacted session shows what came before the compaction too", async (t) => {
  const summary = stored("user", "s1", "the summary", { isCompactSummary: true, is_meta: true });
  const after = stored("assistant", "a2", [{ type: "text", text: "after" }]);
  const records = [...RECORDS, { type: "assistant", uuid: "a1", parentUuid: "u1" },
    { type: "system", subtype: "compact_boundary", uuid: "b", parentUuid: null, logicalParentUuid: "a1", compactMetadata: {} }];
  const { w, view } = await resume(t, { getSessionMessages: { value: [summary, after] }, importSessionToStore: { value: records },
    getSessionMessagesFromStore: { value: [...CHAIN, summary, after, stored("assistant", "z", [{ type: "text", text: "a branch" }])] } });
  await sessionOf(view);
  assert.deepEqual(transcript(view), ["look at this", "image", "please", "a picture", "the summary", "after", "session"]);
  const [, read] = (await w.sdk.called("getSessionMessagesFromStore")).args;
  assert.equal(read.at(-1).parentUuid, "a1");
});

test("the steps of a subagent are in its card after a resume", async (t) => {
  const call = { type: "tool_use", id: "t_agent", name: "Agent", input: { description: "Look", prompt: "look" } };
  const chain = [stored("user", "u1", "go"), stored("assistant", "a1", [call]), stored("user", "u2", [{ type: "tool_result", tool_use_id: "t_agent", content: "report" }])];
  const steps = [stored("assistant", "s1", [{ type: "tool_use", id: "t_ls", name: "Bash", input: { command: "ls" } }], { parent_tool_use_id: "t_agent" }),
    stored("user", "s2", [{ type: "tool_result", tool_use_id: "t_ls", content: "files" }], { parent_tool_use_id: "t_agent" })];
  const { w, view } = await resume(t, { getSessionMessages: { value: chain }, listSubagents: { value: ["ag1"] }, getSubagentMessages: { value: steps } });
  await sessionOf(view);
  assert.equal(card(view, "t_ls")._meta.claudeCode.parentToolUseId, "t_agent");
  assert.equal(card(view, "t_ls").status, "completed");
  assert.equal(card(view, "t_agent").status, "completed");
  assert.deepEqual((await w.sdk.called("getSubagentMessages")).args, [OLD, "ag1"]);
});

for (const [name, sdkAnswers] of [
  ["an empty transcript", {}],
  ["a transcript that cannot be read", { getSessionMessages: { error: "EIO" }, listSubagents: { error: "EIO" }, importSessionToStore: { error: "EIO" } }],
]) {
  test(name + " still resumes the session, with nothing drawn", async (t) => {
    const { w, view } = await resume(t, sdkAnswers);
    assert.equal((await sessionOf(view)).sessionId, OLD);
    assert.deepEqual(transcript(view), ["session"]);
    assert.equal((await w.sdk.query()).options.resume, OLD);
  });
}

for (const [name, held, message] of [
  ["an id Claude Code does not know", "initializationResult", "No conversation found with session ID: " + OLD],
  ["a claude that dies while resuming", "getSettings", "Claude Code process terminated by signal SIGKILL"],
]) {
  test(name + " gives a notice and a new session, and no transcript above it", async (t) => {
    const { w, view } = await resume(t, answers({ [held]: { hold: true } }));
    await w.sdk.query();
    await w.sdk.called(held);
    await w.sdk.crash(message);
    const query = await w.sdk.query(2);
    assert.equal(query.options.resume, undefined);
    await w.sdk.answer(held, held === "getSettings" ? {} : READY);
    const session = await sessionOf(view);
    assert.equal(session.sessionId, query.options.sessionId);
    assert.notEqual(session.sessionId, OLD);
    assert.deepEqual(transcript(view), ["notice", "session"]);
    assert.equal(messages(view).find((m) => m.t === "notice").text, `Could not resume the previous session (${message}). Started a new one.`);
    const push = await turn(w, view, "hello");
    assert.equal(push.session_id, session.sessionId);
  });
}

test("the round that unfinished background work gives on resume comes after the session, and ends by itself", async (t) => {
  const { w, view } = await resume(t, answers({ getSettings: { hold: true } }));
  await w.sdk.called("getSettings");
  await w.sdk.frame(system("task_notification", { task_id: "b", tool_use_id: "toolu_b", status: "stopped" }),
    system("session_state_changed", { state: "running" }), init(OLD, { permissionMode: "acceptEdits" }),
    result({}, { session_id: OLD, user_message_uuid: undefined, num_turns: 0, origin: { kind: "task-notification" } }),
    system("session_state_changed", { state: "idle" }));
  await w.sdk.answer("getSettings", {});
  await sessionOf(view);
  await view.seen((m) => m.t === "working" && m.working === 0, "the end of the round");
  const order = messages(view).filter((m) => m.t === "session" || m.t === "working").map((m) => m.t === "session" ? "session" : m.working);
  // The count is said again at each change of what Claude does.
  assert.deepEqual(order.filter((x, i) => x !== order[i - 1]), ["session", 1, 0]);
  const push = await turn(w, view, "next");
  await w.sdk.frame(result(push, { session_id: OLD }));
  assert.equal((await end(view)).stopReason, "end_turn");
  assert.deepEqual(ends(view), ["end_turn"]);
});

test("a resumed session whose claude ends is resumed again, never started anew under its id", async (t) => {
  const { w, view } = await resume(t);
  await sessionOf(view);
  await w.sdk.crash("Claude Code process exited with code 1");
  await w.sdk.fail("initializationResult", "No conversation found with session ID: " + OLD);
  view.send({ t: "prompt", text: "go on" });
  assert.match((await end(view)).text, /could not be started again/);
  assert.equal((await w.sdk.query(2)).options.resume, OLD);
  assert.equal(w.sdk.queries.length, 2);
});

test("a failure while the request is built allows nothing", async (t) => {
  const source = await readFile(join(BRIDGE, "sdk-permissions.mjs"), "utf8");
  const broken = source.replace("export function permissionRequest(", 'export function permissionRequest() { throw new Error("broken"); }\nfunction unused(');
  assert.notEqual(broken, source);
  const { w, view } = await start(t, { replace: { "sdk-permissions.mjs": { text: broken } } });
  await turn(w, view);
  const call = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_b" });
  await assert.rejects(call.returned, /broken/);
  assert.deepEqual(messages(view).filter((m) => m.t === "permission"), []);
});

test("the SDK agent's bridge has a process that names its packages' folder", async (t) => {
  // The world's node_modules is no link of packages.sh, which packages-hold.mjs otherwise leaves alone.
  const source = await readFile(join(BRIDGE, "packages-hold.mjs"), "utf8");
  const any = source.replace(/^  if \(!.*\.test\(modules.*$/m, "");
  assert.notEqual(any, source);
  const held = async (w) => {
    const pids = (await readFile(`/proc/${w.proc.pid}/task/${w.proc.pid}/children`, "utf8")).split(" ").filter(Boolean);
    const lines = await Promise.all(pids.map((pid) => readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")));
    return lines.some((line) => line.includes("acp-view-packages") && line.includes("/node_modules/"));
  };
  const { w } = await start(t, { replace: { "packages-hold.mjs": { text: any } } });
  assert.equal(await held(w), true);
  const off = await makeWorld({ replace: { "packages-hold.mjs": { text: any } } });
  t.after(() => off.stop());
  await (await off.view()).next("hello");
  assert.equal(await held(off), false);
});

test("a claude that dies while its settings are read gives no session", async (t) => {
  const w = await makeWorld({ factory: { acpViewAgent: "sdk" }, sdkAnswers: { getSettings: { hold: true } } });
  t.after(() => w.stop());
  const view = await w.view();
  await w.sdk.called("getSettings");
  await w.sdk.crash("Claude Code process exited with code 1");
  const error = await view.seen((m) => m.t === "error" || (m.t === "hello" && m.history.some((e) => e.t === "error")), "the error");
  assert.match((error.history?.find((e) => e.t === "error") ?? error).text, /^Could not start Claude: .*code 1/);
  assert.equal(messages(view).some((m) => m.t === "session"), false);
});

test("a permission-only request that is withdrawn without a stop ends its card once", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  for (const [name, input, id, kind] of [["SandboxNetworkAccess", { host: "example.com" }, "toolu_net", "permission"],
    ["AskUserQuestion", { questions: [{ question: "Go on?", options: [{ label: "Yes" }] }] }, "confirm_1", "question"]]) {
    const call = await w.sdk.canUseTool(name, input, { toolUseID: id });
    await view.next(kind);
    await w.sdk.abort(call.n);
    await assert.rejects(call.returned, /aborted/);
    await view.seen((m) => m.update?.toolCallId === id && m.update.status === "failed", "the end of the card");
  }
  await w.sdk.frame(result(push));
  assert.equal((await end(view)).stopReason, "end_turn");
  for (const id of ["toolu_net", "confirm_1"]) assert.equal(messages(view).filter((m) => m.update?.toolCallId === id && m.update.status === "failed").length, 1, id);
});

test("Claude's own settings are not opened for the whole session, also without HOME", async (t) => {
  // HOME goes after the bridge has read its setting; what Claude's settings are is then the account's home. The paths
  // are only compared: Edit's request reads no file.
  const source = await readFile(join(BRIDGE, "claude-cli.mjs"), "utf8");
  const without = source.replace(/export function installedClaude\([^)]*\) \{/, (head) => head + "\n  delete process.env.HOME;");
  assert.notEqual(without, source);
  const { w, view } = await start(t, { replace: { "claude-cli.mjs": { text: without } } });
  await turn(w, view);
  const input = { file_path: join(userInfo().homedir, ".claude", "settings.json"), old_string: "a", new_string: "b" };
  await w.sdk.canUseTool("Edit", input, { toolUseID: "toolu_s", suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });
  assert.deepEqual((await view.next("permission")).options.map((o) => o.optionId), ["allow-once", "reject"]);
});

test("auto on a model Claude's list says nothing about gives way to Manual, not to accepting edits", async (t) => {
  const effective = { availableModels: ["my-own-model"] };
  const { w, view } = await start(t, { sdkAnswers: { resolveSettings: { value: { effective, provenance: {}, sources: [] } } } });
  view.send({ t: "config", configId: "model", value: "my-own-model" });
  assert.deepEqual((await w.sdk.called("setPermissionMode")).args, ["default"]);
  await view.seen((m) => m.update?.sessionUpdate === "notice" && /using Manual instead/.test(m.update.description), "the warning");
});

// Claude Code's request comes on another channel than its messages, so it can be here before they are read.
test("a request of a cancelled message that arrives before its messages are read is denied", async (t) => {
  const { w, view } = await start(t);
  view.send({ t: "prompt", text: "one" });
  const push = await w.sdk.pushed(1);
  view.send({ t: "cancel" });
  await end(view);
  const call = await w.sdk.canUseToolAhead([echo(push), toolUse("toolu_q", "Bash", { command: "rm q" })], "Bash", { command: "rm q" }, { toolUseID: "toolu_q" });
  // Denied, or withdrawn by the interrupt that goes out as the cancelled message runs; either way it is never asked.
  assert.equal(await call.returned.then((r) => r.behavior, (e) => e.message), "Tool use aborted");
  assert.equal(messages(view).some((m) => m.t === "permission"), false);
});

test("a permission answered after its turn ended without it allows nothing", async (t) => {
  const { w, view } = await start(t);
  const push = await turn(w, view);
  await w.sdk.frame(toolUse("toolu_p", "Bash", { command: "rm p" }));
  const call = await w.sdk.canUseTool("Bash", { command: "rm p" }, { toolUseID: "toolu_p" });
  const request = await view.next("permission");
  await w.sdk.frame(result(push));
  await end(view);
  view.send({ t: "permit", id: request.id, optionId: "allow-once" });
  assert.equal((await call.returned).behavior, "deny");
});

test("Claude dying while a switch of model waits publishes nothing more", async (t) => {
  const { w, view } = await start(t);
  await turn(w, view);
  await w.sdk.hold("setPermissionMode");
  view.send({ t: "config", configId: "mode", value: "plan" });
  await w.sdk.called("setPermissionMode");
  await w.sdk.frame({ type: "system", subtype: "model_refusal_fallback", direction: "retry", scope: "session", original_model: "claude-opus-5-6", fallback_model: "claude-haiku-5-5", content: "x", uuid: "f" });
  await w.sdk.crash("Claude Code process exited with code 1");
  await end(view);
  view.send({ t: "render", key: "after", src: "" });
  await view.seen((m) => m.t === "asset" && m.key === "after");
  const after = messages(view);
  assert.equal(after.slice(after.findIndex((m) => m.t === "error")).some((m) => m.update?.sessionUpdate === "config_option_update"), false);
});

// --- messages during a turn, and the turns Claude starts itself -----------------------------------------------------

const state = (s) => system("session_state_changed", { state: s });
const pushes = (w) => w.sdk.calls.filter((c) => c.called === "push").length;
const workingNow = (view) => messages(view).concat(view.frames.map((f) => JSON.parse(f))).filter((m) => m.t === "working").at(-1)?.working;
/** What Claude Code sends when a turn it started itself is over: a result that names no message. */
const ownResult = (more = {}) => { const { user_message_uuid, ...rest } = result({}, { origin: { kind: "task-notification" }, ...more }); return rest; };
const count = (view, t) => messages(view).filter((m) => m.t === t).length;
/** The view has what Claude Code said, so the agent has read everything before it. */
const heard = async (w, view, text) => { await w.sdk.frame(said(text, "msg_" + text)); await view.seen((m) => m.update?.content?.text === text, text); };

test("a message sent during a turn waits for its result, and both are answered once", async (t) => {
  const { w, view } = await start(t);
  const first = await turn(w, view, "one");
  view.send({ t: "prompt", text: "two" });
  await view.seen((m) => m.t === "user" && m.text === "two", "the second message");
  await heard(w, view, "still-one");
  assert.equal(pushes(w), 1);
  await w.sdk.frame(result(first));
  const second = await w.sdk.pushed(2);
  assert.equal(second.message.content[0].text, "two");
  await w.sdk.frame(echo(second), result(second));
  await until(() => count(view, "turn_end") === 2, "both ends");
  await until(() => workingNow(view) === 0, "ready");
  assert.equal(pushes(w), 2);
});

test("a turn Claude starts itself is working, and a message sent meanwhile goes after it", async (t) => {
  const { w, view } = await start(t);
  await w.sdk.frame(state("running"), system("init", {}));
  await view.seen((m) => m.t === "working" && m.working === 1, "working");
  view.send({ t: "prompt", text: "meanwhile" });
  await view.seen((m) => m.t === "user", "the message");
  await heard(w, view, "the-report");
  assert.equal(pushes(w), 0);
  await w.sdk.frame(ownResult(), state("idle"));
  const push = await w.sdk.pushed(1);
  await w.sdk.frame(state("running"), echo(push), result(push), state("idle"));
  assert.equal((await end(view)).stopReason, "end_turn");
  await until(() => workingNow(view) === 0, "ready");
  assert.deepEqual([pushes(w), count(view, "turn_end"), count(view, "error")], [1, 1, 0]);
});

test("Stop ends a turn Claude started itself, without an error", async (t) => {
  const { w, view } = await start(t);
  await w.sdk.frame(state("running"));
  await view.seen((m) => m.t === "working" && m.working === 1, "working");
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.frame(ownResult({ subtype: "error_during_execution", is_error: true, errors: ["aborted"], terminal_reason: "aborted_streaming" }), state("idle"));
  await view.seen((m) => m.t === "working" && m.working === 0, "ready");
  assert.equal(count(view, "error"), 0);
  const push = await turn(w, view, "next");
  await w.sdk.frame(result(push));
  assert.equal((await end(view)).stopReason, "end_turn");
});

test("a turn Claude started itself that fails shows why", async (t) => {
  const { w, view } = await start(t);
  await w.sdk.frame(state("running"), ownResult({ is_error: true, result: "API Error: 500" }), state("idle"));
  await view.seen((m) => m.t === "error" && m.text === "API Error: 500", "the error");
  await until(() => workingNow(view) === 0, "ready");
});

test("after a Stop of a turn of Claude's own that gives nothing, a later message still goes", async (t) => {
  const source = await readFile(join(BRIDGE, "sdk-turns.mjs"), "utf8");
  const { w, view } = await start(t, { replace: { "sdk-turns.mjs": { text: source.replace("STOP_MS = 30_000", "STOP_MS = 100") } } });
  await w.sdk.frame(state("running"));
  await view.seen((m) => m.t === "working" && m.working === 1, "working");
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  view.send({ t: "prompt", text: "still there?" });
  const push = await w.sdk.pushed();
  await w.sdk.frame(echo(push), said("yes"), result(push));
  assert.equal((await end(view)).stopReason, "end_turn");
});
