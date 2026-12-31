// The real acp-agent.mjs (a copy, see world.mjs) in a child process, against the fake adapter: what it writes to the adapter and
// what it gives back for each method of the interface (agent.mjs). The wire of the whole bridge is in wire.test.mjs; this is
// what that does not show: when each call resolves or rejects, with what, the order of the session event and the request that
// ends the old session, the events (no seq, the question's message null), and what is asked of the adapter.
//
// The copy's bridge.mjs is replaced by a small driver, which creates the agent and obeys the test over its stdin and stdout:
// every event of the agent and every result of a call is one JSON line, in the order they happen. A step that must come after
// another waits for what it can see; "nothing happened" is a barrier: the adapter's sync (the agent has read all it wrote
// before) and a ping of the driver (it has written all it was to).
import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMIT, makeWorld, res, rpc, update } from "./world.mjs";

const NONE = { undefined: true }; // how the driver tells an undefined argument and value

const DRIVER = String.raw`import { createAgent } from "./acp-agent.mjs";
const show = (m) => process.stdout.write(JSON.stringify(m, (_, v) => (v === undefined ? { undefined: true } : v)) + "\n");
let live = null, afterSession = null;
const agent = createAgent({
  cwd: process.cwd(),
  emit: (event, from) => {
    show({ event, from });
    if (event.t === "session" && afterSession) { const a = afterSession; afterSession = null; invoke(a.id, a.method, a.args); }
  },
  log: (...parts) => show({ log: parts.map((x) => (x instanceof Error ? x.message : String(x))) }),
  stderr: () => {},
});
const fix = (a) => (a?.undefined === true ? undefined : a?.mode === "live" ? { ...a, mode: () => live } : a);
function invoke(id, method, args) {
  let r;
  try { r = agent[method](...args.map(fix)); } catch (e) { return show({ id, ok: false, message: e.message, thrown: true }); }
  Promise.resolve(r).then((value) => show({ id, ok: true, value }), (e) => show({ id, ok: false, message: e.message, data: e.data }));
}
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let at;
  while ((at = buf.indexOf("\n")) >= 0) {
    const c = JSON.parse(buf.slice(0, at));
    buf = buf.slice(at + 1);
    if (c.op === "call") invoke(c.id, c.method, c.args);
    else if (c.op === "live") live = c.value;
    else if (c.op === "after") afterSession = c;
    else if (c.op === "ping") show({ pong: c.id });
  }
});
`;

/** The driver's lines, as the test sees them. */
class Driver {
  constructor(w) {
    this.lines = [];
    this.waiting = [];
    this.n = 0;
    let buf = "";
    w.proc.stdout.on("data", (d) => {
      buf += d;
      let at;
      while ((at = buf.indexOf("\n")) >= 0) {
        this.lines.push(JSON.parse(buf.slice(0, at)));
        buf = buf.slice(at + 1);
        for (const f of [...this.waiting]) f();
      }
    });
    this.w = w;
  }
  write(c) { this.w.proc.stdin.write(JSON.stringify(c) + "\n"); }
  /** The first line that find() accepts, when it is there. */
  until(find, what) {
    return Promise.race([new Promise((resolve) => {
      const check = () => { const l = this.lines.find(find); if (l) { this.waiting.splice(this.waiting.indexOf(check), 1); resolve(l); } };
      this.waiting.push(check);
      check();
    }), new Promise((_, no) => setTimeout(() => no(new Error("no " + what + " in " + LIMIT + " ms; got\n" + this.lines.map((l) => JSON.stringify(l)).join("\n"))), LIMIT).unref())]);
  }
  /** Calls a method of the agent. → the id; result(id) waits for it to settle. */
  send(method, args = []) { const id = ++this.n; this.write({ op: "call", id, method, args }); return id; }
  result(id) { return this.until((l) => l.id === id, "result of call " + id); }
  call(method, args) { return this.result(this.send(method, args)); }
  has(id) { return this.lines.some((l) => l.id === id); }
  /** The calls to come: what a call to the agent was given, as a session event is emitted. */
  after(method, args) { const id = ++this.n; this.write({ op: "after", id, method, args }); return id; }
  /** Sets what the mode of clear() says; returns when the driver has it (its stdin is in order, so a ping after it is a barrier). */
  async live(value) { this.write({ op: "live", value }); await this.barrier(); }
  /** The events so far. */
  get events() { return this.lines.filter((l) => l.event).map((l) => l.event); }
  event(t, nth = 1) { return this.until((l) => l.event?.t === t && this.lines.filter((x) => x.event?.t === t).indexOf(l) === nth - 1, "event " + t).then((l) => l.event); }
  index(find) { return this.lines.findIndex(find); }
  /** Returns when the agent has read what the adapter wrote before, and the driver has written what it was to. */
  async settle() { await this.w.adapter.sync(); await this.barrier(); }
  /** Returns when the driver has done all that was written to its stdin before. */
  async barrier() { const id = ++this.n; this.write({ op: "ping", id }); await this.until((l) => l.pong === id, "pong"); }
}

function scene(name, body) {
  test(name, async () => {
    const w = await makeWorld({ replace: { "bridge.mjs": { text: DRIVER } }, defaultArgs: false, noInfo: true });
    try {
      await body(w, new Driver(w), w.adapter);
      assert.ok(!w.claudeStarted(), "the stub of the real Claude was started");
    } catch (e) {
      e.message += "\n--- driver stderr\n" + w.stderr + "--- lines to the adapter\n" + w.adapter.lines.join("\n");
      throw e;
    } finally { await w.stop(); }
  });
}

// --- what the scenes say ------------------------------------------------------------------------------------

const AGENT = { name: "claude-agent-acp", title: "Claude Agent", version: "0.0.0-fake" };
const MODES = { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }, { id: "acceptEdits", name: "Accept Edits" }] };
const OPTIONS = [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "opus", options: [{ value: "opus", name: "Opus" }] }];
const META = { claudeCode: { emitRawSDKMessages: [{ type: "system", subtype: "commands_changed" }] } };
const init = (extra = {}) => ({ protocolVersion: 1, agentCapabilities: {}, agentInfo: AGENT, ...extra });
const made = (sessionId) => ({ sessionId, modes: MODES, models: { currentModelId: "opus" }, configOptions: OPTIONS });
const said = (words) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } });
const lines = (a) => a.lines.map((l) => JSON.parse(l));
const methods = (a) => lines(a).filter((m) => m.method).map((m) => m.method);

/** The agent started, in the session s1. */
async function started(w, d, a, { resume, load = false, session = made("s1") } = {}) {
  const id = d.send("start", [{ ...(resume ? { resume } : {}) }]);
  await a.respond(await a.request("initialize"), init({ agentCapabilities: { loadSession: load } }));
  if (resume && load) await a.respond(await a.request("session/load"), session);
  else await a.respond(await a.request("session/new"), session);
  await d.result(id);
  return id;
}

scene("the fake adapter keeps a batch to one read: several lines of 4096 bytes or more are refused", async (w, d, a) => {
  const big = (n) => ({ jsonrpc: "2.0", method: "some/notification", params: { filler: "x".repeat(n) } });
  await a.write(big(3000), big(10)); // fits
  await a.write(big(9000)); // one line: one message, however it is cut into reads
  await assert.rejects(() => a.write(big(4096), big(10)), /refused write: a batch of \d+ bytes: not under 4096/);
  // The lines really written count, not the items: one string can hold several.
  await a.write("x".repeat(2047) + "\n" + "y".repeat(2046)); // 4095 bytes
  await assert.rejects(() => a.write("x".repeat(2047) + "\n" + "y".repeat(2047)), /refused write: a batch of 4096 bytes/);
  await a.write("a", "b"); // still works after a refusal
});

// --- start --------------------------------------------------------------------------------------------------

scene("start: it asks the adapter to initialize and to make a session, and says the session before it resolves", async (w, d, a) => {
  const id = d.send("start", [{}]);
  const hello = await a.request("initialize");
  assert.equal(hello.jsonrpc, "2.0");
  assert.equal(hello.params.protocolVersion, 1);
  assert.deepEqual(hello.params.clientCapabilities.elicitation, { form: {} }); // without it the adapter turns AskUserQuestion off
  assert.deepEqual(hello.params.clientCapabilities.fs, { readTextFile: false, writeTextFile: false });
  await a.respond(hello, init());
  const fresh = await a.request("session/new");
  assert.deepEqual(fresh.params, { cwd: w.root, mcpServers: [], _meta: META });
  await d.settle();
  assert.ok(!d.has(id) && d.events.length === 0, "nothing before the adapter made the session");
  await a.respond(fresh, made("s1"));
  const result = await d.result(id);
  assert.deepEqual(result, { id, ok: true, value: NONE });
  assert.equal(d.index((l) => l.event?.t === "session") < d.index((l) => l.id === id), true, "the session comes first, then start resolves");
  const [session] = d.events;
  assert.deepEqual(session, { t: "session", sessionId: "s1", cwd: w.root, agent: AGENT, modes: MODES, models: { currentModelId: "opus" }, configOptions: OPTIONS });
  assert.deepEqual(Object.keys(session), ["t", "sessionId", "cwd", "agent", "modes", "models", "configOptions"]);
  assert.deepEqual(d.lines.find((l) => l.event).from, NONE); // only an update has a session with it
});

scene("start: what the adapter leaves out is null in the session", async (w, d, a) => {
  const id = d.send("start", [{}]);
  await a.respond(await a.request("initialize"), { protocolVersion: 1 });
  await a.respond(await a.request("session/new"), { sessionId: "s1" });
  await d.result(id);
  assert.deepEqual(d.events, [{ t: "session", sessionId: "s1", cwd: w.root, agent: null, modes: null, models: null, configOptions: null }]);
});

scene("start rejects when no session could be made, with the adapter's message and no session event", async (w, d, a) => {
  const id = d.send("start", [{}]);
  await a.respond(await a.request("initialize"), init());
  await a.fail(await a.request("session/new"), "no room");
  const r = await d.result(id);
  assert.deepEqual([r.ok, r.message, r.data.code], [false, "no room", -32000]);
  assert.deepEqual(d.events, []);
});

scene("start rejects when the adapter ends before it answered, after the exit event", async (w, d, a) => {
  const id = d.send("start", [{}]);
  await a.request("initialize");
  await a.exit(3);
  const r = await d.result(id);
  assert.deepEqual([r.ok, r.message], [false, "agent exited"]);
  assert.deepEqual(d.events, [{ t: "exit", code: 3, signal: null }]);
  assert.ok(d.index((l) => l.event?.t === "exit") < d.index((l) => l.id === id));
});

// --- resume -------------------------------------------------------------------------------------------------

scene("resume: the session is loaded, its replay comes as updates of that session before the session event", async (w, d, a) => {
  const id = d.send("start", [{ resume: "old-1" }]);
  await a.respond(await a.request("initialize"), init({ agentCapabilities: { loadSession: true } }));
  const load = await a.request("session/load");
  assert.deepEqual(load.params, { sessionId: "old-1", cwd: w.root, mcpServers: [], _meta: META });
  assert.deepEqual(d.events, [{ t: "status", text: "Loading the previous session…" }]);
  await a.write(update("old-1", said("before")));
  await d.event("update");
  await a.respond(load, made("ignored"));
  await d.result(id);
  assert.deepEqual(d.events.map((e) => e.t), ["status", "update", "session"]);
  assert.equal(d.lines.find((l) => l.event?.t === "update").from, "old-1");
  assert.equal(d.events[2].sessionId, "old-1", "the session is the one asked for");
  assert.ok(!methods(a).includes("session/new"));
});

scene("resume that cannot load: a notice with the adapter's message, then a new session", async (w, d, a) => {
  const id = d.send("start", [{ resume: "old-1" }]);
  await a.respond(await a.request("initialize"), init({ agentCapabilities: { loadSession: true } }));
  await a.fail(await a.request("session/load"), "gone");
  await a.respond(await a.request("session/new"), made("s9"));
  assert.deepEqual(await d.result(id), { id, ok: true, value: NONE });
  assert.deepEqual(d.events.map((e) => e.t), ["status", "notice", "session"]);
  assert.equal(d.events[1].text, "Could not resume the previous session (gone). Started a new one.");
  assert.equal(d.events[2].sessionId, "s9");
});

scene("resume with an adapter that cannot load goes straight to a new session, with no status", async (w, d, a) => {
  await started(w, d, a, { resume: "old-1", load: false });
  assert.deepEqual(d.events.map((e) => e.t), ["session"]);
  assert.deepEqual(methods(a), ["initialize", "session/new"]);
});

// --- prompt and stop ---------------------------------------------------------------------------------------

scene("prompt: each call settles by itself, with the adapter's own result or its error", async (w, d, a) => {
  await started(w, d, a);
  const blocks = (t) => [{ type: "text", text: t }];
  const one = d.send("prompt", [blocks("one")]), two = d.send("prompt", [blocks("two")]);
  const r1 = await a.request("session/prompt", 1), r2 = await a.request("session/prompt", 2);
  assert.deepEqual(r1.params, { sessionId: "s1", prompt: blocks("one") });
  assert.deepEqual(r2.params, { sessionId: "s1", prompt: blocks("two") });
  await a.respond(r2, { stopReason: "cancelled", usage: { inputTokens: 1 } }); // out of order
  assert.deepEqual(await d.result(two), { id: two, ok: true, value: { stopReason: "cancelled", usage: { inputTokens: 1 } } });
  await d.settle();
  assert.ok(!d.has(one));
  await a.fail(r1, "boom");
  const bad = await d.result(one);
  assert.deepEqual([bad.ok, bad.message], [false, "boom"]);
  // The answer of an adapter that says nothing is nothing, not a made up reason.
  const three = d.send("prompt", [blocks("three")]);
  await a.respond(await a.request("session/prompt", 3), null);
  assert.deepEqual(await d.result(three), { id: three, ok: true, value: null });
});

scene("prompt rejects with \"agent exited\" when the adapter ends in the turn, after the exit event", async (w, d, a) => {
  await started(w, d, a);
  const id = d.send("prompt", [[{ type: "text", text: "x" }]]);
  await a.request("session/prompt");
  await a.exit(1);
  const r = await d.result(id);
  assert.deepEqual([r.ok, r.message], [false, "agent exited"]);
  assert.ok(d.index((l) => l.event?.t === "exit") < d.index((l) => l.id === id));
  assert.deepEqual(d.events.at(-1), { t: "exit", code: 1, signal: null });
});

scene("stop: a notification for the current session, and nothing before a session", async (w, d, a) => {
  await d.call("stop", []);
  await d.settle();
  assert.deepEqual(a.lines, []);
  await started(w, d, a);
  await d.call("stop", []);
  const cancel = await a.notification("session/cancel");
  assert.deepEqual(cancel, { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } });
});

// --- permit and answer -----------------------------------------------------------------------------------------

const OPTS = [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }];

scene("a permission: the event has the adapter's id as a string and no raw tool result; permit answers it once", async (w, d, a) => {
  await started(w, d, a);
  const call = { toolCallId: "t1", title: "Run ls", _meta: { claudeCode: { toolName: "Bash", toolResponse: { stdout: "big" } }, other: 1 } };
  await a.write(rpc("session/request_permission", { sessionId: "s1", toolCall: call, options: OPTS }, 5), rpc("session/request_permission", { sessionId: "s1" }, 6), rpc("session/request_permission", { sessionId: "s1" }, 7));
  await d.event("permission", 3);
  const [card, bare] = d.events.filter((e) => e.t === "permission");
  assert.deepEqual(card, { t: "permission", id: "5", toolCall: { toolCallId: "t1", title: "Run ls", _meta: { claudeCode: { toolName: "Bash" }, other: 1 } }, options: OPTS });
  assert.deepEqual(bare, { t: "permission", id: "6", toolCall: {}, options: [] });
  assert.ok(!("seq" in card));

  await d.call("permit", ["5", "allow"]);
  assert.deepEqual(await a.reply(5), { jsonrpc: "2.0", id: 5, result: { outcome: { outcome: "selected", optionId: "allow" } } });
  await d.call("permit", ["6", null]);
  assert.deepEqual(await a.reply(6), { jsonrpc: "2.0", id: 6, result: { outcome: { outcome: "cancelled" } } });
  await d.call("permit", ["7", NONE]);
  assert.deepEqual((await a.reply(7)).result, { outcome: { outcome: "cancelled" } });
});

scene("a question: the message is null when the adapter gave none; answers by action; a form it cannot show is declined at once", async (w, d, a) => {
  await started(w, d, a);
  const SCHEMA = { type: "object", properties: { question_0: { type: "string" } } };
  await a.write(
    rpc("elicitation/create", { mode: "form", message: "Which?", requestedSchema: SCHEMA, toolCallId: "tc" }, 7),
    rpc("elicitation/create", { mode: "form", requestedSchema: SCHEMA }, 8),
    rpc("elicitation/create", { mode: "url", message: "Go", url: "http://x" }, 9),
    rpc("elicitation/create", { mode: "form", message: "No form" }, 10),
    rpc("elicitation/create", { mode: "form", requestedSchema: SCHEMA }, 11),
    rpc("elicitation/create", { mode: "form", requestedSchema: SCHEMA }, 12),
  );
  await d.event("question", 4);
  assert.deepEqual(d.events.filter((e) => e.t === "question"), [
    { t: "question", id: "7", toolCallId: "tc", message: "Which?", schema: SCHEMA },
    { t: "question", id: "8", toolCallId: null, message: null, schema: SCHEMA },
    { t: "question", id: "11", toolCallId: null, message: null, schema: SCHEMA },
    { t: "question", id: "12", toolCallId: null, message: null, schema: SCHEMA },
  ]);
  assert.deepEqual((await a.reply(9)).result, { action: "decline" });
  assert.deepEqual((await a.reply(10)).result, { action: "decline" });

  await d.call("answer", ["7", "accept", { question_0: "A" }]);
  assert.deepEqual((await a.reply(7)).result, { action: "accept", content: { question_0: "A" } });
  await d.call("answer", ["8", "accept", NONE]);
  assert.deepEqual((await a.reply(8)).result, { action: "accept", content: {} });
  await d.call("answer", ["11", "decline", { ignored: true }]);
  assert.deepEqual((await a.reply(11)).result, { action: "decline" });
  await d.call("answer", ["12", "cancel", NONE]);
  assert.deepEqual((await a.reply(12)).result, { action: "cancel" });
});

scene("the adapter withdraws a request: a question is ended with an event; a permission is not", async (w, d, a) => {
  await started(w, d, a);
  await a.write(
    rpc("elicitation/create", { mode: "form", message: "Q", requestedSchema: { type: "object", properties: {} } }, 7),
    rpc("session/request_permission", { sessionId: "s1", toolCall: {}, options: OPTS }, 8),
  );
  await d.event("permission");
  await a.write(rpc("$/cancel_request", { requestId: 7 }), rpc("$/cancel_request", { requestId: 8 }), rpc("$/cancel_request", { requestId: 99 }), rpc("$/cancel_request", { requestId: 7 }));
  await d.settle();
  assert.deepEqual(d.events.filter((e) => e.t === "question_done"), [{ t: "question_done", id: "7", action: "cancel" }]);
  assert.equal(d.events.filter((e) => e.t === "permit_done").length, 0);
});

scene("an unknown request of the adapter is refused; a notification is let be", async (w, d, a) => {
  await started(w, d, a);
  await a.write(rpc("fs/read_text_file", { path: "/x" }, 31), rpc("terminal/create", {}), "not json at all");
  const refused = await a.reply(31);
  assert.deepEqual(refused.error, { code: -32601, message: "method not supported by acp-view: fs/read_text_file" });
  await d.settle();
  assert.ok(d.lines.some((l) => l.log?.[0] === "bad line from agent"));
});

// --- updates ----------------------------------------------------------------------------------------------

scene("an update is an event with the session it is from; a tool call has no raw tool result, unless its content is not a list", async (w, d, a) => {
  await started(w, d, a);
  const meta = { claudeCode: { toolResponse: { x: 1 }, parentToolUseId: "p" } };
  await a.write(
    update("s1", said("hi")),
    update("s7", { sessionUpdate: "tool_call", toolCallId: "t", content: [], _meta: meta }),
    update("s1", { sessionUpdate: "tool_call_update", toolCallId: "t", _meta: meta }),
    update("s1", { sessionUpdate: "tool_call_update", toolCallId: "t", content: { type: "text", text: "x" }, _meta: meta }),
    update("s1", { sessionUpdate: "plan", entries: [], _meta: meta }),
  );
  await d.event("update", 5);
  const ups = d.lines.filter((l) => l.event?.t === "update");
  assert.deepEqual(ups.map((l) => l.from), ["s1", "s7", "s1", "s1", "s1"]);
  assert.deepEqual(ups[0].event, { t: "update", update: said("hi") });
  const stripped = { claudeCode: { parentToolUseId: "p" } };
  assert.deepEqual(ups[1].event.update._meta, stripped);
  assert.deepEqual(ups[2].event.update._meta, stripped);
  assert.deepEqual(ups[3].event.update._meta, meta, "kept as it is when content is not a list");
  assert.deepEqual(ups[4].event.update._meta, meta, "only tool calls");
  assert.ok(ups.every((l) => !("seq" in l.event)));
});

// --- mode and config -----------------------------------------------------------------------------------------

scene("setMode: resolves with nothing, whatever the adapter answered; rejects with its message", async (w, d, a) => {
  await started(w, d, a);
  const id = d.send("setMode", ["plan"]);
  const req = await a.request("session/set_mode");
  assert.deepEqual(req.params, { sessionId: "s1", modeId: "plan" });
  await a.respond(req, { mode: "something" });
  assert.deepEqual(await d.result(id), { id, ok: true, value: NONE });
  const bad = d.send("setMode", ["nope"]);
  await a.fail(await a.request("session/set_mode", 2), "unknown mode");
  const r = await d.result(bad);
  assert.deepEqual([r.ok, r.message], [false, "unknown mode"]);
});

scene("setConfig: resolves with the options the adapter gave, or with nothing; rejects with its message", async (w, d, a) => {
  await started(w, d, a);
  const id = d.send("setConfig", ["model", "sonnet"]);
  const req = await a.request("session/set_config_option");
  assert.deepEqual(req.params, { sessionId: "s1", configId: "model", value: "sonnet" });
  await a.respond(req, { configOptions: OPTIONS });
  assert.deepEqual(await d.result(id), { id, ok: true, value: OPTIONS });
  const none = d.send("setConfig", ["effort", "low"]);
  await a.respond(await a.request("session/set_config_option", 2), {});
  assert.deepEqual(await d.result(none), { id: none, ok: true, value: NONE });
  const bad = d.send("setConfig", ["effort", "bad"]);
  await a.fail(await a.request("session/set_config_option", 3), "no such value");
  assert.equal((await d.result(bad)).message, "no such value");
});

// --- clear ---------------------------------------------------------------------------------------------------

scene("clear: new session, the mode kept, the old one closed before the session event, so the next request is after it", async (w, d, a) => {
  await started(w, d, a);
  await d.live("plan");
  // What a caller sends in the session event is sent right after it, in the order the adapter reads it.
  const next = d.after("prompt", [[{ type: "text", text: "next" }]]);
  const id = d.send("clear", [{ mode: "live" }]);
  const fresh = await a.request("session/new", 2);
  assert.deepEqual(fresh.params, { cwd: w.root, mcpServers: [], _meta: META });
  await a.write(update("s2", said("early")));
  await a.respond(fresh, made("s2"));
  const set = await a.request("session/set_mode");
  assert.deepEqual(set.params, { sessionId: "s2", modeId: "plan" });
  await d.settle();
  assert.ok(!d.has(id), "not before the mode is set");
  assert.ok(!methods(a).includes("session/close"), "the old session is ended when the new one is there");
  // The mode that was live when the adapter answered is the one the session event says.
  await d.live("acceptEdits");
  await a.respond(set);
  assert.deepEqual(await d.result(id), { id, ok: true, value: NONE });
  const session = d.events.find((e) => e.t === "session" && e.sessionId === "s2");
  assert.equal(session.modes.currentModeId, "acceptEdits");
  assert.deepEqual(Object.keys(session), ["t", "sessionId", "cwd", "agent", "modes", "models", "configOptions"]);
  assert.deepEqual(session.agent, AGENT);
  // The update of the new session came before its session event, and the event is before clear resolves.
  assert.ok(d.index((l) => l.event?.t === "update" && l.from === "s2") < d.index((l) => l.event?.sessionId === "s2"));
  assert.ok(d.index((l) => l.event?.sessionId === "s2") < d.index((l) => l.id === id));
  // The old session is closed before the request that the session event let go out.
  await d.settle();
  assert.deepEqual(methods(a).slice(-4), ["session/new", "session/set_mode", "session/close", "session/prompt"]);
  assert.deepEqual(lines(a).find((m) => m.method === "session/close").params, { sessionId: "s1" });
  assert.deepEqual(lines(a).find((m) => m.method === "session/prompt").params.sessionId, "s2");
  assert.ok(!d.has(next), "that request is not answered");
});

scene("clear: no mode request when the new session already is in the mode, or does not offer it; a refused one is only logged", async (w, d, a) => {
  await started(w, d, a);
  await d.live("default");
  const same = d.send("clear", [{ mode: "live" }]);
  await a.respond(await a.request("session/new", 2), made("s2"));
  await d.result(same);
  await d.live("unheard-of");
  const none = d.send("clear", [{ mode: "live" }]);
  await a.respond(await a.request("session/new", 3), made("s3"));
  await d.result(none);
  await d.live(null);
  const idle = d.send("clear", [{ mode: "live" }]);
  await a.respond(await a.request("session/new", 4), made("s4"));
  await d.result(idle);
  await d.settle();
  assert.ok(!methods(a).includes("session/set_mode"));
  await d.live("plan");
  const refused = d.send("clear", [{ mode: "live" }]);
  await a.respond(await a.request("session/new", 5), made("s5"));
  await a.fail(await a.request("session/set_mode"), "not now");
  assert.deepEqual(await d.result(refused), { id: refused, ok: true, value: NONE });
  const sessions = d.events.filter((e) => e.t === "session");
  assert.deepEqual(sessions.map((s) => [s.sessionId, s.modes.currentModeId]), [["s1", "default"], ["s2", "default"], ["s3", "default"], ["s4", "default"], ["s5", "default"]]);
  await d.settle();
  assert.ok(d.lines.some((l) => l.log?.[0] === "could not keep the mode after /clear"));
  assert.equal(methods(a).filter((m) => m === "session/close").length, 4);
});

scene("clear that fails: it rejects with the message, the old session stays the current one and is not closed", async (w, d, a) => {
  await started(w, d, a);
  const id = d.send("clear", [{ mode: "live" }]);
  // Until it is over, a request means the old session.
  d.send("prompt", [[{ type: "text", text: "old" }]]);
  d.send("setMode", ["plan"]);
  await a.fail(await a.request("session/new", 2), "no room");
  const r = await d.result(id);
  assert.deepEqual([r.ok, r.message], [false, "no room"]);
  assert.deepEqual(lines(a).find((m) => m.method === "session/prompt").params.sessionId, "s1");
  assert.deepEqual(lines(a).find((m) => m.method === "session/set_mode").params.sessionId, "s1");
  d.send("prompt", [[{ type: "text", text: "after" }]]);
  assert.deepEqual((await a.request("session/prompt", 2)).params.sessionId, "s1");
  assert.ok(!methods(a).includes("session/close"));
  assert.equal(d.events.filter((e) => e.t === "session").length, 1);
});

// --- close and exit ------------------------------------------------------------------------------------------

scene("close: the adapter gets SIGTERM and its end is an exit event; it never throws, also twice or after the end", async (w, d, a) => {
  await started(w, d, a);
  assert.deepEqual(await d.call("close", []), { id: d.n, ok: true, value: NONE });
  await a.exited;
  assert.deepEqual(a.signals, ["SIGTERM"]);
  const exit = await d.event("exit");
  assert.deepEqual(exit, { t: "exit", code: 0, signal: null });
  assert.equal((await d.call("close", [])).ok, true);
  assert.equal(d.events.filter((e) => e.t === "exit").length, 1);
});

scene("the adapter ends by itself: one exit event with its code, and what waits is rejected", async (w, d, a) => {
  await started(w, d, a);
  const turn = d.send("prompt", [[{ type: "text", text: "x" }]]);
  const mode = d.send("setMode", ["plan"]);
  await a.request("session/set_mode");
  await a.exit(7);
  assert.deepEqual(await d.event("exit"), { t: "exit", code: 7, signal: null });
  for (const id of [turn, mode]) assert.deepEqual([(await d.result(id)).ok, (await d.result(id)).message], [false, "agent exited"]);
  assert.equal(d.events.filter((e) => e.t === "exit").length, 1);
});

// --- commands ------------------------------------------------------------------------------------------------

const commandsUpdate = (sid, names) => update(sid, { sessionUpdate: "available_commands_update", availableCommands: names.map((name) => ({ name, description: name, input: null })) });

scene("commands: the list has kinds once Claude Code's own names are known, and is sent again then, with the session that listed it", async (w, d, a) => {
  await started(w, d, a);
  await a.write(commandsUpdate("s1", ["review", "deploy", "mcp:srv:p", "clear"]));
  const first = await d.event("update");
  assert.deepEqual(first.update.availableCommands.map((c) => c.kind), [undefined, undefined, undefined, undefined]);
  // The names come from the SDK's own list (a lookup of its own, see commands.mjs).
  const opened = await w.sdk.opened;
  assert.equal(opened.marker, "1", "the lookup runs in the environment the adapter has");
  assert.equal(opened.cwd, w.root);
  await w.sdk.release([{ name: "review", builtin: true }, { name: "deploy" }, { name: "init", builtin: true }]);
  const again = await d.event("update", 2);
  assert.deepEqual(again, { t: "update", update: { sessionUpdate: "available_commands_update", availableCommands: [
    { name: "review", description: "review", input: null, kind: "claude" },
    { name: "deploy", description: "deploy", input: null, kind: "skill" },
    { name: "mcp:srv:p", description: "mcp:srv:p", input: null, kind: "mcp" },
    { name: "clear", description: "clear", input: null, kind: "skill" }, // a /clear the adapter lists is the person's own
  ] } });
  assert.equal(d.lines.filter((l) => l.event?.t === "update")[1].from, "s1");
  // The bridge's own /clear is not in what the agent says: that is the bridge's to add.
  await a.write(commandsUpdate("s1", ["review"]));
  assert.deepEqual((await d.event("update", 3)).update.availableCommands.map((c) => c.name), ["review"]);
});

scene("commands: each session's list is sent again with its own session, also while a /clear waits for its answer", async (w, d, a) => {
  await started(w, d, a);
  await a.write(commandsUpdate("s1", ["review", "deploy"]));
  await d.event("update");
  const id = d.send("clear", [{ mode: "live" }]);
  const fresh = await a.request("session/new", 2);
  await a.write(commandsUpdate("s2", ["review", "init"])); // the new session lists before it is the current one
  await d.event("update", 2);
  await w.sdk.release([{ name: "review", builtin: true }, { name: "init", builtin: true }, { name: "deploy" }]);
  await d.event("update", 4);
  const ups = d.lines.filter((l) => l.event?.t === "update");
  assert.deepEqual(ups.map((l) => l.from), ["s1", "s2", "s1", "s2"]);
  assert.deepEqual(ups[1].event.update.availableCommands.map((c) => c.kind), [undefined, undefined], "the first list of the new session has no kinds yet");
  assert.deepEqual(ups.slice(2).map((l) => l.event.update.availableCommands.map((c) => [c.name, c.kind])), [[["review", "claude"], ["deploy", "skill"]], [["review", "claude"], ["init", "claude"]]]);
  await a.respond(fresh, made("s2"));
  await d.result(id);
});

scene("commands: after a /clear the list of the current session is sent again with its kinds; a late list of the old one does not take its place", async (w, d, a) => {
  await started(w, d, a);
  await a.write(commandsUpdate("s1", ["review"]));
  await d.event("update");
  const id = d.send("clear", [{ mode: "live" }]);
  await a.respond(await a.request("session/new", 2), made("s2"));
  await d.result(id);
  await a.write(commandsUpdate("s2", ["deploy", "init"]));
  await a.write(commandsUpdate("s1", ["old"])); // from the session that was left
  await d.event("update", 3);
  await w.sdk.release([{ name: "init", builtin: true }]);
  await d.event("update", 4);
  const ups = d.lines.filter((l) => l.event?.t === "update");
  assert.equal(ups[3].from, "s2", "the current session's list is the first to come again");
  assert.deepEqual(ups[3].event.update.availableCommands.map((c) => [c.name, c.kind]), [["deploy", "skill"], ["init", "claude"]]);
  await d.settle();
  // The old session's own list is sent again too, with its session: the bridge drops what is from a session it left.
  assert.deepEqual(d.lines.filter((l) => l.event?.t === "update").slice(4).map((l) => [l.from, l.event.update.availableCommands.map((c) => c.name)]), [["s1", ["old"]]]);
});

scene("commands: after a /clear that fails, the list of the session that did not come to be is not sent again", async (w, d, a) => {
  await started(w, d, a);
  await a.write(commandsUpdate("s1", ["review"]));
  await d.event("update");
  const id = d.send("clear", [{ mode: "live" }]);
  const fresh = await a.request("session/new", 2);
  await a.write(commandsUpdate("s2", ["clear"])); // the new session lists before the answer that fails
  await d.event("update", 2);
  await a.fail(fresh, "no room");
  assert.equal((await d.result(id)).ok, false);
  await w.sdk.release([{ name: "review", builtin: true }]);
  await d.event("update", 3);
  await d.settle();
  assert.deepEqual(d.lines.filter((l) => l.event?.t === "update").slice(2).map((l) => [l.from, l.event.update.availableCommands.map((c) => c.name)]), [["s1", ["review"]]]);
});

scene("commands: Claude Code's own message gives the names without an event, for the next list", async (w, d, a) => {
  await started(w, d, a);
  await a.write(rpc("_claude/sdkMessage", { message: { subtype: "commands_changed", commands: [{ name: "init", builtin: true }, { name: "mine" }] } }));
  await d.settle();
  assert.equal(d.events.filter((e) => e.t === "update").length, 0);
  await a.write(commandsUpdate("s1", ["init", "mine"]));
  assert.deepEqual((await d.event("update")).update.availableCommands.map((c) => c.kind), ["claude", "skill"]);
});

// --- what the adapter is started with --------------------------------------------------------------------------

scene("the adapter is Claude's own, run by the installed CLI, and told it is not a terminal's", async (w, d, a) => {
  await started(w, d, a);
  await a.write(commandsUpdate("s1", ["x"]));
  await d.event("update");
  const opened = await w.sdk.opened;
  assert.equal(opened.claude, w.root + "/claude-stub", "the CLI that is set in the environment");
  assert.equal(opened.marker, "1");
});
