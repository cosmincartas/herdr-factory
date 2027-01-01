// The real bridge.mjs (a copy, see world.mjs) behind a fake agent in place of acp-agent.mjs: what the bridge does with the
// interface of agent.mjs, with a ws client as the view. The fake (fake-agent.mjs) tells the test each call it gets, with its
// arguments, and does what the test says: emit an event, settle a call. What the view gets is checked frame by frame; what
// the agent got is checked as the list of its calls. The wire of the real agent is in wire.test.mjs, its requests in
// acp-agent.test.mjs.
//
// A step that must come after another waits for what it can see: a frame, a call, or a request of the view that the bridge
// answers on its own socket (`asked`), since it has then handled all the view sent before.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LIMIT, makeWorld } from "./world.mjs";

const FAKE = fileURLToPath(new URL("./fake-agent.mjs", import.meta.url));
const NONE = { undefined: true }; // how the fake tells an argument that was undefined

const within = (promise, what) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error("no " + what + " in " + LIMIT + " ms")), LIMIT).unref())]);

/** The test's end of the fake agent's control connection. */
async function control() {
  const calls = [], waiting = [], acks = new Map(), readers = [];
  let peer, n = 0, connected;
  const ready = new Promise((r) => (connected = r));
  const got = (m) => {
    if (m.ack !== undefined) acks.get(m.ack)?.();
    else if ("mode" in m) readers.shift()(m.mode);
    else {
      calls.push({ name: m.call, n: m.n, args: m.args, ok: (value) => send({ op: "settle", id: m.n, ok: true, value }), fail: (message, again) => send({ op: "settle", id: m.n, ok: false, message, again }) });
      for (const w of [...waiting]) w();
    }
  };
  const server = net.createServer((p) => {
    peer = p;
    p.on("error", () => {});
    p.setEncoding("utf8");
    let buf = "";
    p.on("data", (d) => { buf += d; let at; while ((at = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1); got(m); } });
    connected();
  });
  await within(new Promise((r) => server.listen(0, "127.0.0.1", r)), "control listener of the fake agent");
  async function send(op) {
    await within(ready, "connection of the fake agent");
    const id = ++n;
    const done = new Promise((r) => acks.set(id, r));
    peer.write(JSON.stringify({ ...op, n: id }) + "\n");
    await within(done, "answer of the fake agent to " + op.op);
  }
  return {
    port: server.address().port,
    calls,
    send,
    /** Calls emit(event, from) of the agent now. */
    emit: (event, from) => send({ op: "emit", event, from }),
    /** The same, several in one tick: [event, from] each. */
    together: (...items) => send({ op: "batch", ops: items.map(([event, from]) => ({ op: "emit", event, from })) }),
    /** The nth call of that name, when it is there. It has ok(value) and fail(message). */
    call: (name, nth = 1) => within(new Promise((resolve) => {
      const check = () => { const c = calls.filter((x) => x.name === name)[nth - 1]; if (c) { waiting.splice(waiting.indexOf(check), 1); resolve(c); } };
      waiting.push(check);
      check();
    }), "call " + name + " of the agent; got " + JSON.stringify(calls.map((c) => c.name))),
    // Asked after a barrier: the control connection is ordered, so every call the bridge made before is in by the time it answers.
    names: async () => { await send({ op: "batch", ops: [] }); return calls.map((c) => c.name); },
    /** What the agent was called with, in order. */
    log: async () => { await send({ op: "batch", ops: [] }); return calls.map((c) => [c.name, ...c.args]); },
    /** What the mode that clear() was given says now. */
    async readMode() {
      const p = new Promise((r) => readers.push(r));
      await send({ op: "readMode" });
      return within(p, "answer of readMode");
    },
    async close() { peer?.destroy(); await within(new Promise((r) => server.close(r)), "close of the control listener of the fake agent"); },
  };
}

function scene(name, opts, body) {
  if (typeof opts === "function") [opts, body] = [{}, opts];
  test(name, async () => {
    const ctl = await control();
    let w;
    try {
      w = await makeWorld({ ...opts, replace: { "acp-agent.mjs": FAKE }, env: { FAKE_AGENT_PORT: String(ctl.port) } });
      await body(w, ctl);
      assert.ok(!w.claudeStarted(), "the stub of the real Claude was started");
    } catch (e) {
      // A bridge that did not start has no log, and an agent that never connected has no calls.
      e.message += "\n--- calls of the agent\n" + JSON.stringify(ctl.calls.map((c) => [c.name, ...c.args])) + "\n--- bridge log\n" + (w ? await readFile(w.log, "utf8").catch(() => "") : "") + "--- bridge stderr\n" + (w?.stderr ?? "");
      throw e;
    } finally {
      await w?.stop();
      await ctl.close();
    }
  });
}

// --- what the scenes say -----------------------------------------------------------------------------------

const MODES = { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }, { id: "acceptEdits", name: "Accept Edits" }] };
const session = (w, sessionId, modes = MODES) => ({ t: "session", sessionId, cwd: w.cwd, agent: { name: "fake" }, modes, models: null, configOptions: [] });
const OPTS = [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }];
const permission = (id, title = "Run ls") => ({ t: "permission", id, toolCall: { toolCallId: "tc-" + id, title, rawInput: { command: "ls" }, rawOutput: { not: "text" } }, options: OPTS });
const FORM = { type: "object", properties: { question_0: { type: "string", title: "Which one?", oneOf: [{ const: "A", title: "Alpha" }, { const: "B", title: "Beta" }] } }, required: ["question_0"] };
const question = (id, message = "Which one?") => ({ t: "question", id, toolCallId: "tc-" + id, message, schema: FORM });
const said = (words, kind = "agent_message_chunk") => ({ t: "update", update: { sessionUpdate: kind, content: { type: "text", text: words } } });
const working = (n) => (m) => m.t === "working" && m.working === n;
const kinds = (v, from = 0) => v.frames.slice(from).map((f) => JSON.parse(f).t);
const frame = (v, i) => JSON.parse(v.frames[i]);
/** A request of the view that the bridge answers on its own socket: it has then handled all the view sent before. */
const asked = async (v, key) => { v.send({ t: "render", key, kind: "file", src: "/nowhere/" + key + ".png" }); await v.next((m) => m.t === "asset" && m.key === key); };

/** The bridge started, a view connected and the session s1 begun. */
async function up(w, ctl, { id = "v1" } = {}) {
  const start = await ctl.call("start");
  const v = await w.view(id);
  const hello = await v.next("hello");
  await ctl.emit(session(w, "s1"));
  await start.ok();
  const s = await v.next("session");
  return { v, start, hello, s };
}
/** A message from the view and its turn: → the agent's prompt call, once the bridge has said it works. */
async function turn(ctl, v, words, nth = 1) {
  v.send({ t: "prompt", text: words, images: [] });
  await v.next("user");
  await v.next(working(1));
  return ctl.call("prompt", nth);
}

// --- start ------------------------------------------------------------------------------------------------------

scene("start: the bridge says it starts, then shows the session the agent made", async (w, ctl) => {
  const { start, hello, s } = await up(w, ctl);
  assert.deepEqual(start.args, [{ resume: NONE }]);
  assert.deepEqual(hello, { t: "hello", sessionId: null, cwd: w.cwd, history: [{ t: "status", text: "Starting Claude…", seq: 1 }], working: 0, terminal: null });
  assert.deepEqual(s, { ...session(w, "s1"), seq: 2 });
  assert.deepEqual(Object.keys(s), ["t", "sessionId", "cwd", "agent", "modes", "models", "configOptions", "seq"]);
  assert.equal(s.agent.name, "fake", "the copy did not run the fake agent");
  assert.deepEqual((await ctl.names()), ["start"]);
});

scene("start: --resume goes to the agent; what it replays comes before the session", { args: ["--resume", "old-1"] }, async (w, ctl) => {
  const start = await ctl.call("start");
  assert.deepEqual(start.args, [{ resume: "old-1" }]);
  const v = await w.view();
  await v.next("hello");
  await ctl.emit({ t: "status", text: "Loading the previous session…" });
  await ctl.emit(said("from before"), "old-1");
  await ctl.emit(session(w, "old-1"));
  await start.ok();
  await v.next("session");
  assert.deepEqual(kinds(v), ["hello", "status", "update", "session"]);
  assert.equal(frame(v, 2).update.content.text, "from before");
});

scene("start: an agent that cannot start is an error, and a message before a session is dropped", async (w, ctl) => {
  const start = await ctl.call("start");
  const v = await w.view();
  await v.next("hello");
  await start.fail("no Claude here");
  assert.equal((await v.next("error")).text, "Could not start Claude: no Claude here");
  v.send({ t: "prompt", text: "anyone?", images: [] });
  await asked(v, "k1");
  assert.deepEqual((await ctl.names()), ["start"]);
  assert.deepEqual(kinds(v), ["hello", "error", "asset"]);
});

const FAILED = "Could not start Claude: no Claude here. Send a message to try again.";

scene("start: a failed one that can be tried again is started by the next message, which goes once the session is there", async (w, ctl) => {
  const start = await ctl.call("start");
  const v = await w.view();
  await v.next("hello");
  await start.fail("no Claude here.", true);
  assert.equal((await v.next("error")).text, FAILED);
  v.send({ t: "prompt", text: "anyone?", images: [] });
  const second = await ctl.call("start", 2);
  assert.deepEqual(await ctl.names(), ["start", "start"]);
  await ctl.emit(session(w, "s1"));
  await second.ok();
  assert.deepEqual((await ctl.call("prompt")).args, [[{ type: "text", text: "anyone?" }]]);
  assert.equal((await v.next("user")).text, "anyone?");
});

scene("the terminal: a failed start says error, fails what waited for it, and typed text starts again and then goes", { pty: true, hc: true }, async (w, ctl) => {
  const start = await ctl.call("start");
  await start.fail("no Claude here", true);
  await status(w, "error", FAILED);
  w.type("one");
  const second = await ctl.call("start", 2);
  await second.fail("no Claude here", true);
  await w.ttyUntil((tty) => tty.split("! Could not start Claude").length === 3, "the second error");
  assert.deepEqual((await (await w.view("v2")).next("hello")).history.filter((e) => e.t === "user").map((e) => e.text), ["one"]);
  w.type("two");
  const third = await ctl.call("start", 3);
  await ctl.emit(session(w, "s1"));
  await third.ok();
  assert.deepEqual((await ctl.call("prompt")).args, [[{ type: "text", text: "two" }]]);
  await status(w, "working");
});

scene("the agent's status and notice go on to the view, numbered", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit({ t: "notice", text: "heads up" });
  await ctl.emit({ t: "status", text: "busy" });
  assert.deepEqual(await v.next("notice"), { t: "notice", text: "heads up", seq: 3 });
  assert.deepEqual(await v.next("status"), { t: "status", text: "busy", seq: 4 });
});

// --- a message and its turn ----------------------------------------------------------------------------------

scene("a message: the blocks go to the agent, and its turn ends with the reason and the usage", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "prompt", text: "hi", images: [] });
  assert.deepEqual(await v.next("user"), { t: "user", text: "hi", images: [], seq: 3 });
  assert.deepEqual(await v.next("working"), { t: "working", working: 1, seq: 4 });
  const p = await ctl.call("prompt");
  assert.deepEqual(p.args, [[{ type: "text", text: "hi" }]]);
  await ctl.emit(said("Hello"), "s1");
  assert.deepEqual(await v.next("update"), { ...said("Hello"), seq: 5 });
  await p.ok({ stopReason: "max_tokens", usage: { inputTokens: 3, outputTokens: 4 } });
  const end = await v.next("turn_end");
  assert.equal(typeof end.ms, "number");
  assert.deepEqual({ ...end, ms: 0 }, { t: "turn_end", stopReason: "max_tokens", usage: { inputTokens: 3, outputTokens: 4 }, ms: 0, seq: 6 });
  assert.deepEqual(await v.next("working"), { t: "working", working: 0, seq: 7 });
  // An agent that says nothing about the turn: end_turn, no usage.
  const p2 = await turn(ctl, v, "more", 2);
  assert.deepEqual(p2.args, [[{ type: "text", text: "more" }]]);
  await p2.ok();
  assert.deepEqual({ ...(await v.next("turn_end")), ms: 0 }, { t: "turn_end", stopReason: "end_turn", usage: null, ms: 0, seq: 10 });
});

scene("a failed turn: an error with the message, no turn_end, and the bridge goes on", async (w, ctl) => {
  const { v } = await up(w, ctl);
  const p = await turn(ctl, v, "hi");
  await p.fail("boom");
  assert.deepEqual(await v.next("error"), { t: "error", text: "boom", seq: 5 });
  assert.deepEqual(await v.next("working"), { t: "working", working: 0, seq: 6 });
  assert.ok(!kinds(v).includes("turn_end"));
  const p2 = await turn(ctl, v, "again", 2);
  await p2.ok();
  await v.next("turn_end");
});

// --- a permission and a question -------------------------------------------------------------------------------

scene("a permission: the card goes out, the person's answer goes to the agent once", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit(permission("7"));
  const card = await v.next("permission");
  // The view reads raw output only as text, so the bridge drops this one; the rest is as the agent made it.
  assert.deepEqual(card, { t: "permission", id: "7", toolCall: { toolCallId: "tc-7", title: "Run ls", rawInput: { command: "ls" } }, options: OPTS, seq: 3 });
  v.send({ t: "permit", id: "7", optionId: "allow" });
  assert.deepEqual(await v.next("permit_done"), { t: "permit_done", id: "7", optionId: "allow", seq: 4 });
  v.send({ t: "permit", id: "7", optionId: "reject" }); // answered already
  v.send({ t: "permit", id: "99", optionId: "allow" }); // never asked
  await asked(v, "k1");
  assert.deepEqual((await ctl.log()), [["start", { resume: NONE }], ["permit", "7", "allow"]]);
  // A number is an id too, and no option turns it down.
  await ctl.emit(permission("8"));
  await v.next((m) => m.t === "permission" && m.id === "8");
  v.send({ t: "permit", id: 8 });
  assert.deepEqual((await v.next("permit_done")).optionId, null);
  assert.deepEqual((await ctl.call("permit", 2)).args, ["8", NONE]);
});

scene("a question: accepted with its content, skipped, and an odd answer is a cancel", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit(question("9", "Pick one"));
  assert.deepEqual(await v.next("question"), { t: "question", id: "9", toolCallId: "tc-9", message: "Pick one", schema: FORM, seq: 3 });
  v.send({ t: "answer", id: "9", action: "accept", content: { question_0: "A" } });
  assert.deepEqual(await v.next("question_done"), { t: "question_done", id: "9", action: "accept", content: { question_0: "A" }, seq: 4 });
  // Skipped: no content, even when the view sent some. An agent that gave no message: the view gets an empty one.
  await ctl.emit({ ...question("10"), toolCallId: null, message: null });
  assert.deepEqual(await v.next("question"), { t: "question", id: "10", toolCallId: null, message: "", schema: FORM, seq: 5 });
  v.send({ t: "answer", id: "10", action: "decline", content: { question_0: "B" } });
  assert.deepEqual(await v.next("question_done"), { t: "question_done", id: "10", action: "decline", seq: 6 });
  await ctl.emit(question("11"));
  await v.next("question");
  v.send({ t: "answer", id: "11", action: "bogus" });
  assert.deepEqual(await v.next("question_done"), { t: "question_done", id: "11", action: "cancel", seq: 8 });
  await ctl.emit(question("12"));
  await v.next("question");
  v.send({ t: "answer", id: "12", action: "accept", content: "not an object" });
  assert.deepEqual(await v.next("question_done"), { t: "question_done", id: "12", action: "accept", seq: 10 });
  v.send({ t: "answer", id: "12", action: "accept" }); // answered already
  await asked(v, "k1");
  assert.deepEqual((await ctl.log()).slice(1), [
    ["answer", "9", "accept", { question_0: "A" }], ["answer", "10", "decline", NONE], ["answer", "11", "cancel", NONE], ["answer", "12", "accept", NONE],
  ]);
});

// --- Stop -------------------------------------------------------------------------------------------------------

scene("Stop: the agent is stopped, then each open permission and question is turned down, in that order", async (w, ctl) => {
  const { v } = await up(w, ctl);
  const p = await turn(ctl, v, "work");
  await ctl.emit(permission("7"));
  await ctl.emit(permission("8"));
  await ctl.emit(question("9"));
  await v.next("question");
  const mark = v.frames.length;
  v.send({ t: "cancel" });
  await v.next("question_done");
  assert.deepEqual((await ctl.log()).slice(2), [["stop"], ["permit", "7", null], ["permit", "8", null], ["answer", "9", "cancel", NONE]]);
  assert.deepEqual(kinds(v, mark), ["permit_done", "permit_done", "question_done"]);
  assert.deepEqual([frame(v, mark), frame(v, mark + 2)].map((f) => [f.id, "optionId" in f ? f.optionId : f.action]), [["7", null], ["9", "cancel"]]);
  // The turn ends as the agent says; what was open cannot be answered any more.
  v.send({ t: "permit", id: "7", optionId: "allow" });
  v.send({ t: "answer", id: "9", action: "accept" });
  await p.ok({ stopReason: "cancelled" });
  assert.equal((await v.next("turn_end")).stopReason, "cancelled");
  await asked(v, "k1");
  assert.deepEqual((await ctl.names()), ["start", "prompt", "stop", "permit", "permit", "answer"]);
});

scene("Stop without a turn is still sent to the agent", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "cancel" });
  await asked(v, "k1");
  assert.deepEqual((await ctl.log()).slice(1), [["stop"]]);
});

// --- /clear -----------------------------------------------------------------------------------------------------

scene("/clear: the agent's session event is the switch; the new session's early updates wait, the old one's late ones are dropped", async (w, ctl) => {
  const { v } = await up(w, ctl);
  // A mode that the agent says it is in, not the one asked for.
  v.send({ t: "mode", modeId: "plan" });
  const setMode = await ctl.call("setMode");
  assert.deepEqual(setMode.args, ["plan"]);
  await setMode.ok("acceptEdits");
  assert.deepEqual((await v.next("update")).update, { sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" });

  v.send({ t: "prompt", text: "/clear", images: [] });
  assert.equal((await v.next("working")).working, 1);
  const clear = await ctl.call("clear");
  assert.deepEqual(clear.args, [{ mode: "acceptEdits" }]);
  assert.ok(!kinds(v).includes("user"), "/clear is no message to Claude");

  await ctl.emit(said("new, early"), "s2"); // before the switch: held
  await ctl.emit(said("old, still current"), "s1");
  assert.equal((await v.next("update")).update.content.text, "old, still current");
  // The mode is read when the agent needs it, not when it was asked to clear.
  await ctl.emit({ t: "update", update: { sessionUpdate: "current_mode_update", currentModeId: "plan" } }, "s1");
  await v.next("update");
  assert.equal(await ctl.readMode(), "plan");
  const mark = v.frames.length;
  await ctl.emit(session(w, "s2", { ...MODES, currentModeId: "plan" }));
  await clear.ok();
  await v.next(working(0));
  assert.deepEqual(kinds(v, mark), ["cleared", "session", "update", "working"]);
  assert.equal(frame(v, mark + 1).sessionId, "s2");
  assert.equal(frame(v, mark + 2).update.content.text, "new, early");
  assert.equal(frame(v, mark).seq + 1, frame(v, mark + 1).seq);

  await ctl.emit(said("late"), "s1"); // from a session that is left
  await ctl.emit(said("fresh"), "s2");
  assert.equal((await v.next("update")).update.content.text, "fresh");
  assert.ok(!v.frames.some((f) => f.includes("late")));
  // The next message goes to the agent, which is in the new session.
  const p = await turn(ctl, v, "after");
  assert.deepEqual(p.args, [[{ type: "text", text: "after" }]]);
  // A view that comes now gets the new session's history: it starts with the clear.
  const v2 = await w.view("v2");
  const hello = await v2.next("hello");
  assert.deepEqual(hello.history.map((h) => h.t), ["cleared", "session", "update", "user"]); // the two texts of the new session are one
  assert.equal(hello.history[2].update.content.text, "new, earlyfresh");
  assert.equal(hello.sessionId, "s2");
});

scene("a session event outside clear() is Claude Code's own new conversation: the pane starts it, and that turn has no end", async (w, ctl) => {
  const { v } = await up(w, ctl);
  const p = await turn(ctl, v, "/reset");
  const mark = v.frames.length;
  await ctl.emit(session(w, "s2"));
  await v.next("session");
  await v.next(working(1));
  assert.deepEqual(kinds(v, mark), ["cleared", "session", "working"]);
  await ctl.emit(said("late"), "s1");
  await ctl.emit(said("fresh"), "s2");
  assert.equal((await v.next("update")).update.content.text, "fresh");
  await p.ok();
  await v.next(working(0));
  assert.ok(!v.frames.some((f) => f.includes("late")));
  assert.ok(!kinds(v, mark).includes("turn_end"));
  const v2 = await w.view("v2");
  const hello = await v2.next("hello");
  assert.deepEqual(hello.history.map((h) => h.t), ["cleared", "session", "update"]);
  assert.equal(hello.sessionId, "s2");
  const next = await turn(ctl, v, "after", 2);
  await next.ok();
  await v.next("turn_end");
});

scene("/clear that fails: an error, the old session goes on, what the new one said is dropped", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "prompt", text: "/clear", images: [] });
  await v.next(working(1));
  const clear = await ctl.call("clear");
  await ctl.emit(said("from a session that never was"), "s2");
  await clear.fail("no room");
  assert.deepEqual(await v.next("error"), { t: "error", text: "Could not clear the session: no room", seq: 4 });
  assert.equal((await v.next("working")).working, 0);
  await ctl.emit(said("still s1"), "s1");
  assert.equal((await v.next("update")).update.content.text, "still s1");
  assert.ok(!v.frames.some((f) => f.includes("never was") || f.includes("cleared")));
  const p = await turn(ctl, v, "go on");
  await p.ok();
  await v.next("turn_end");
  // The same again can be tried.
  v.send({ t: "prompt", text: "/clear", images: [] });
  await ctl.call("clear", 2);
});

scene("/clear: a message that waits for it goes on in the continuation that ends it, before an update that came with the end", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "prompt", text: "/clear", images: [] });
  const clear = await ctl.call("clear");
  v.send({ t: "prompt", text: "in the new one", images: [] });
  await asked(v, "k1"); // the bridge holds the message
  const mark = v.frames.length;
  // The agent ends the clear and says something of the new session, in one tick.
  await ctl.send({ op: "batch", ops: [{ op: "emit", event: session(w, "s2") }, { op: "emit", event: said("new"), from: "s2" }, { op: "settle", id: clear.n, ok: true }] });
  await v.seen((m) => m.t === "update" && m.update.content?.text === "new");
  assert.deepEqual(kinds(v, mark), ["cleared", "session", "working", "user", "working", "update"]);
  assert.deepEqual((await ctl.call("prompt")).args, [[{ type: "text", text: "in the new one" }]]);
});

scene("/clear: a message that waits for it goes on also when what the new session said can't be shown", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "prompt", text: "/clear", images: [] });
  const clear = await ctl.call("clear");
  v.send({ t: "prompt", text: "in the new one", images: [] });
  await asked(v, "k1"); // the bridge holds the message
  // A list of commands that makes the bridge throw when the end of the clear shows it.
  await ctl.emit({ t: "update", update: { sessionUpdate: "available_commands_update", availableCommands: [null] } }, "s2");
  await ctl.emit(session(w, "s2"));
  await clear.ok();
  assert.deepEqual((await ctl.call("prompt")).args, [[{ type: "text", text: "in the new one" }]]);
});

scene("/clear: a second one is judged after the first, by the new session's commands", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "prompt", text: "/clear", images: [] });
  const clear = await ctl.call("clear");
  v.send({ t: "prompt", text: "/clear", images: [] });
  await asked(v, "k1"); // the bridge holds the message
  // The new session has a /clear of the person's own, which runs instead of the bridge's.
  await ctl.emit({ t: "update", update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "clear", description: "mine" }] } }, "s2");
  await ctl.emit(session(w, "s2"));
  await clear.ok();
  assert.deepEqual((await ctl.call("prompt")).args, [[{ type: "text", text: "/clear" }]]);
  assert.equal((await ctl.names()).filter((n) => n === "clear").length, 1);
});

scene("/clear while a turn runs is refused with a notice", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await turn(ctl, v, "busy");
  v.send({ t: "prompt", text: "/clear", images: [] });
  assert.match((await v.next("notice")).text, /Claude is working/);
  await asked(v, "k1");
  assert.ok(!(await ctl.names()).includes("clear"));
});

scene("mode and config: what the agent resolves with, or why it refuses", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "mode", modeId: "plan" });
  await (await ctl.call("setMode")).ok(); // nothing said: the mode asked for
  assert.deepEqual((await v.next("update")).update, { sessionUpdate: "current_mode_update", currentModeId: "plan" });
  v.send({ t: "mode", modeId: "nope" });
  await (await ctl.call("setMode", 2)).fail("refused");
  assert.equal((await v.next("notice")).text, "Could not switch mode: refused");

  v.send({ t: "config", configId: "model", value: "sonnet" });
  const config = await ctl.call("setConfig");
  assert.deepEqual(config.args, ["model", "sonnet"]);
  const options = [{ id: "model", type: "select", currentValue: "sonnet" }];
  await config.ok(options);
  assert.deepEqual((await v.next("update")).update, { sessionUpdate: "config_option_update", configOptions: options });
  v.send({ t: "config", configId: "effort", value: "low" });
  await (await ctl.call("setConfig", 2)).ok(); // no options in the answer: nothing to show
  v.send({ t: "config", configId: "effort", value: "bad" });
  await (await ctl.call("setConfig", 3)).fail("nope");
  assert.equal((await v.next("notice")).text, "Could not change effort: nope");
  assert.equal(kinds(v).filter((k) => k === "update").length, 2); // the mode and the options; nothing for the answer without options
});

// --- the agent withdraws a request (DD7) --------------------------------------------------------------------------

scene("permit_done in the tick of its permission: the card goes first, then its end, and the end is in the history", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.together([permission("7")], [{ t: "permit_done", id: "7", optionId: null }]);
  const card = await v.next("permission");
  const done = await v.next("permit_done");
  assert.deepEqual(done, { t: "permit_done", id: "7", optionId: null, seq: card.seq + 1 });
  v.send({ t: "permit", id: "7", optionId: "allow" }); // over: nothing goes to the agent
  await asked(v, "k1");
  assert.ok(!(await ctl.names()).includes("permit"));
  const v2 = await w.view("v2");
  assert.deepEqual((await v2.next("hello")).history.map((h) => h.t).slice(-2), ["permission", "permit_done"]);
});

scene("permit_done after the person answered, after Stop, and twice: once at most", async (w, ctl) => {
  const { v } = await up(w, ctl);
  const done = (id) => ({ t: "permit_done", id, optionId: null });
  const count = () => v.frames.filter((f) => JSON.parse(f).t === "permit_done").length;

  await ctl.emit(permission("1"));
  await v.next((m) => m.t === "permission" && m.id === "1");
  v.send({ t: "permit", id: "1", optionId: "allow" });
  await v.next("permit_done");
  await ctl.emit(done("1")); // after the person answered
  await asked(v, "k1");
  assert.equal(count(), 1);

  await ctl.emit(permission("2"));
  await v.next((m) => m.t === "permission" && m.id === "2");
  v.send({ t: "cancel" });
  await v.next("permit_done");
  await ctl.emit(done("2")); // after Stop
  await asked(v, "k2");
  assert.equal(count(), 2);

  await ctl.together([permission("3")], [done("3")], [done("3")]); // twice, in the tick of the permission
  await v.next((m) => m.t === "permit_done" && m.id === "3");
  await ctl.emit(done("3"));
  await ctl.emit(done("unknown"));
  await asked(v, "k3");
  assert.equal(count(), 3);
  // Nothing of this was told back to the agent but what the person and Stop did.
  assert.deepEqual((await ctl.log()).slice(1).map((c) => c.slice(0, 2).join(" ")), ["permit 1", "stop", "permit 2"]);
  // And the bridge has nothing open: a new message is not held back.
  const p = await turn(ctl, v, "go");
  await p.ok();
});

scene("question_done from the agent ends the question; the person's late answer goes nowhere", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit(question("20"));
  await v.next("question");
  await ctl.emit({ t: "question_done", id: "20", action: "cancel" });
  assert.deepEqual(await v.next("question_done"), { t: "question_done", id: "20", action: "cancel", seq: 4 });
  await ctl.emit({ t: "question_done", id: "20", action: "cancel" }); // twice
  await ctl.emit({ t: "question_done", id: "21", action: "cancel" }); // never asked
  v.send({ t: "answer", id: "20", action: "accept", content: {} });
  await asked(v, "k1");
  assert.deepEqual(kinds(v).filter((k) => k === "question_done"), ["question_done"]);
  assert.ok(!(await ctl.names()).includes("answer"));
});

// --- views ------------------------------------------------------------------------------------------------------

scene("a view that reconnects, and a second one: the history and the open cards", async (w, ctl) => {
  const { v } = await up(w, ctl);
  const p = await turn(ctl, v, "hi");
  await ctl.emit(said("Hel"), "s1");
  await ctl.emit(said("lo"), "s1");
  await p.ok({ stopReason: "end_turn" });
  await v.next("turn_end");
  await ctl.emit(permission("7"));
  await ctl.emit(question("9"));
  await v.next("question");
  await asked(v, "k0");

  const open = ["status", "session", "user", "update", "turn_end", "permission", "question"];
  // The same pane again (a reloaded mod): its old connection is dropped, and it gets everything. The text chunks are one.
  const again = await w.view("v1");
  await v.closed;
  const hello = await again.next("hello");
  assert.deepEqual(hello.history.map((h) => h.t), open);
  assert.equal(hello.history[3].update.content.text, "Hello");
  assert.equal(hello.sessionId, "s1");
  assert.equal(hello.working, 0);

  const two = await w.view("v2");
  assert.deepEqual((await two.next("hello")).history.map((h) => h.t), open);

  // An answer from one of them is for all, and the history keeps it after the card.
  two.send({ t: "permit", id: "7", optionId: "allow" });
  assert.equal((await again.next("permit_done")).id, "7");
  assert.equal((await two.next("permit_done")).id, "7");
  again.send({ t: "answer", id: "9", action: "decline" });
  await two.next("question_done");
  assert.deepEqual((await ctl.log()).slice(-2), [["permit", "7", "allow"], ["answer", "9", "decline", NONE]]);
  const three = await w.view("v3");
  assert.deepEqual((await three.next("hello")).history.map((h) => h.t), [...open, "permit_done", "question_done"]);

  // A message of the second view is the same turn for everyone.
  const p2 = await turn(ctl, two, "from two", 2);
  assert.equal((await again.next("user")).text, "from two");
  await p2.ok();
});

scene("a view that connects while a turn runs sees it working", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await turn(ctl, v, "long");
  const v2 = await w.view("v2");
  const hello = await v2.next("hello");
  assert.equal(hello.working, 1);
  assert.deepEqual(hello.history.map((h) => h.t), ["status", "session", "user"]);
});

// --- the end ----------------------------------------------------------------------------------------------------

scene("the agent exits in a turn: exit, then the turn's error, then the bridge ends and closes the agent", async (w, ctl) => {
  const { v } = await up(w, ctl);
  const p = await turn(ctl, v, "work");
  await ctl.emit({ t: "exit", code: 1, signal: null });
  assert.deepEqual(await v.next("exit"), { t: "exit", code: 1, signal: null, seq: 5 });
  await p.fail("agent exited");
  assert.deepEqual(await v.next("error"), { t: "error", text: "agent exited", seq: 6 });
  assert.equal((await v.next("working")).working, 0);
  assert.deepEqual(await w.ended, { code: 0, signal: null });
  assert.ok(!existsSync(w.info), "the info file is left");
  await ctl.call("close"); // the bridge is gone: what it told before is in, the control connection is not asked
  assert.equal(ctl.calls.at(-1).name, "close");
  assert.equal(ctl.calls.filter((c) => c.name === "close").length, 1);
});

scene("a view that says shutdown ends the bridge, which closes the agent", async (w, ctl) => {
  const { v } = await up(w, ctl);
  v.send({ t: "shutdown" });
  assert.deepEqual(await w.ended, { code: 0, signal: null });
  await ctl.call("close");
  assert.deepEqual(ctl.calls.map((c) => c.name), ["start", "close"]);
});

// --- what the agent does on its own (the work event) ------------------------------------------------------------

const work = (kind, error) => ({ t: "work", work: kind, ...(error ? { error } : {}) });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** The hc status words (OSC 7501) the bridge wrote to its terminal. */
const words = (tty) => [...tty.matchAll(/\x1b\]7501;([^\x07]*)\x07/g)].map(([, body]) => {
  const f = Object.fromEntries(body.split(":").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
  return { state: f.state, ...(f.msg ? { msg: Buffer.from(f.msg, "base64").toString() } : {}) };
});
/** Waits until the last status word is this one. */
const status = (w, state, msg) => w.ttyUntil((tty) => { const last = words(tty).at(-1); return last?.state === state && (msg === undefined || last.msg === msg); }, "status " + state);

scene("work of the agent's own counts as working, once, and /clear is refused meanwhile", async (w, ctl) => {
  const { v } = await up(w, ctl);
  for (const kind of ["turn", "background"]) {
    const mark = v.frames.length;
    await ctl.emit(work(kind));
    await v.next(working(1));
    await ctl.emit(work(kind)); // the same again says nothing
    v.send({ t: "prompt", text: "/clear", images: [] });
    assert.match((await v.next("notice")).text, /Claude is working/);
    await ctl.emit(work("none"));
    await v.next(working(0));
    assert.deepEqual(kinds(v, mark), ["working", "notice", "working"]);
  }
  assert.ok(!(await ctl.names()).includes("clear"));
});

scene("a message during work of the agent's own goes to the agent and counts beside it", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit(work("turn"));
  await v.next(working(1));
  v.send({ t: "prompt", text: "hi", images: [] });
  await v.next(working(2));
  const p = await ctl.call("prompt");
  assert.equal((await (await w.view("v2")).next("hello")).working, 2);
  await ctl.emit(work("none"));
  await v.next(working(1));
  await p.ok();
  await v.next(working(0));
});

scene("a turn of the agent's own that failed is an error", async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit(work("turn"));
  await ctl.emit(work("none", "Login expired"));
  assert.equal((await v.next("error")).text, "Login expired");
  await v.next(working(0));
});

scene("the terminal: hc says working, typed text waits for the agent's own turn and not for a background agent", { pty: true, hc: true }, async (w, ctl) => {
  const { v } = await up(w, ctl);
  await status(w, "idle");
  await ctl.emit(work("turn"));
  await status(w, "working");
  w.type("one");
  w.type("two");
  await w.ttyUntil((tty) => tty.includes("(queued: 2 messages for the next turn)"), "the queue");
  assert.ok(!(await ctl.names()).includes("prompt"));
  await ctl.emit(work("background"));
  const first = await ctl.call("prompt");
  assert.deepEqual(first.args, [[{ type: "text", text: "one\n\ntwo" }]]);
  await first.ok();
  await v.next("turn_end");
  await status(w, "working"); // the background agent still runs
  w.type("three");
  const second = await ctl.call("prompt", 2);
  await second.ok();
  await v.next("turn_end");
  await ctl.emit(work("none"));
  await status(w, "idle");
});

scene("the terminal: a /clear that was queued keeps its place while a background agent runs", { pty: true, hc: true }, async (w, ctl) => {
  await up(w, ctl);
  await ctl.emit(work("turn"));
  await status(w, "working");
  w.type("/clear");
  w.type("after");
  await w.ttyUntil((tty) => tty.includes("(queued: 2 messages for the next turn)"), "the queue");
  await ctl.emit(work("background"));
  w.type("later");
  await w.ttyUntil((tty) => tty.includes("(queued: 3 messages for the next turn)"), "the third");
  assert.deepEqual((await ctl.names()), ["start"]);
  await ctl.emit(work("none"));
  const clear = await ctl.call("clear");
  await ctl.emit(session(w, "s2"));
  await clear.ok();
  assert.deepEqual((await ctl.call("prompt")).args, [[{ type: "text", text: "after\n\nlater" }]]);
});

scene("the terminal: a permission asked by a background agent does not hold typed text after its answer", { pty: true, hc: true }, async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit(work("background"));
  await ctl.emit(permission("7"));
  await v.next("permission");
  w.type("typed");
  await w.ttyUntil((tty) => tty.includes("(queued: 1 message"), "the queue");
  v.send({ t: "permit", id: "7", optionId: "allow" });
  assert.deepEqual((await ctl.call("prompt")).args, [[{ type: "text", text: "typed" }]]);
});

scene("the terminal: hc says error for a failed turn of the agent's own, and for a failed message once nothing runs", { pty: true, hc: true }, async (w, ctl) => {
  const { v } = await up(w, ctl);
  await ctl.emit(work("turn"));
  await ctl.emit(work("none", "no network"));
  await status(w, "error", "no network");
  // The idle of Claude Code trails its result: the failed turn's error waits for it.
  const p = await turn(ctl, v, "go");
  await ctl.emit(work("background"));
  await p.fail("boom");
  await v.next("error");
  await status(w, "working");
  await ctl.emit(work("none"));
  await status(w, "error", "boom");
});

for (const [name, args, leave] of [
  ["the idle timer", ["--idle-ms", "300"], (v) => v.close()],
  ["a closing pane", ["--close-grace-ms", "200", "--idle-ms", "300"], async (v) => { v.send({ t: "closing" }); await asked(v, "closing"); await v.close(); }],
]) {
  scene(name + " does not end the bridge while the agent works on its own", { args }, async (w, ctl) => {
    const { v } = await up(w, ctl);
    await ctl.emit(work("background"));
    await v.next(working(1));
    await leave(v);
    assert.equal(await Promise.race([w.ended, pause(1200).then(() => null)]), null, "the bridge ended while the agent worked");
    await ctl.emit(work("none"));
    await within(w.ended, "end of the bridge");
  });
}
