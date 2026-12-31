// The wire of bridge.mjs as it is: the real bridge process (a copy, see world.mjs) behind a fake claude-agent-acp, run
// through the flows below. What the view gets (every frame, hello and its history included) and what the adapter gets (every
// line) are compared as ordered JSON strings with wire.golden.json, which was made from the bridge before the refactor.
//
// Only what differs by run is normalised, at known places: the ms of a turn_end, the temporary folder (as <root>), the
// port, token and pid of the info file, and the name and size of a Mermaid picture (its shape is checked first).
// The order of the bridge's frames is not always the order of the adapter's lines (an update with a picture waits for a
// file, an update is awaited where a response is not), so the flows make it certain: a step that could overtake another
// waits until the first one shows (a frame, or a sync: the bridge has read all that came before). What a single write of
// the adapter holds is read at once (so small a write fits one socket buffer: the fake adapter refuses several lines of 4096 bytes
// or more); the flows that need that write several lines in one write on purpose.
//
// The recording is rewritten only by hand, from the bridge that is in this checkout:
//   REWRITE_WIRE_GOLDEN_FROM_THIS_BRIDGE=yes node --test mods/acp-view/test/wire.test.mjs
// A normal run never writes it.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeWorld, res, rpc, update, until } from "./world.mjs";

const GOLDEN = fileURLToPath(new URL("./wire.golden.json", import.meta.url));
const REWRITE = process.env.REWRITE_WIRE_GOLDEN_FROM_THIS_BRIDGE === "yes";
const golden = REWRITE ? {} : JSON.parse(await readFile(GOLDEN, "utf8").catch(() => "{}"));
const recorded = {}, flowNames = [];

// --- what the flows say -------------------------------------------------------------------------------------

const AGENT = { name: "claude-agent-acp", title: "Claude Agent", version: "0.0.0-fake" };
const MODES = { currentModeId: "default", availableModes: [{ id: "default", name: "Default", description: "Asks before it edits" }, { id: "acceptEdits", name: "Accept Edits", description: "Edits go through" }, { id: "plan", name: "Plan", description: "Makes no edits" }] };
const MODELS = { currentModelId: "opus", availableModels: [{ modelId: "opus", name: "Opus" }, { modelId: "sonnet", name: "Sonnet" }] };
const options = (model = "opus", effort = "high") => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: [{ value: "opus", name: "Opus" }, { value: "sonnet", name: "Sonnet" }] },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: effort, options: [{ value: "high", name: "High" }, { value: "low", name: "Low" }] },
];
const session = (sessionId, modes = MODES) => ({ sessionId, modes, models: MODELS, configOptions: options() });
const init = (load = false) => ({ protocolVersion: 1, agentCapabilities: { loadSession: load }, agentInfo: AGENT });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PNG2 = Buffer.concat([PNG, Buffer.from("two")]);
const text = (id, t, kind = "agent_message_chunk") => update(id, { sessionUpdate: kind, content: { type: "text", text: t } });
const mode = (id, m) => update(id, { sessionUpdate: "current_mode_update", currentModeId: m });
const kind = (k) => (m) => m.t === "update" && m.update.sessionUpdate === k;
const said = (t) => (m) => m.t === "update" && m.update.content?.text === t;
const working = (n) => (m) => m.t === "working" && m.working === n;
const OPTS = [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "allow_always", name: "Always allow", kind: "allow_always" }, { optionId: "reject", name: "Reject", kind: "reject_once" }];
const permission = (id, toolCall) => rpc("session/request_permission", { sessionId: "s1", toolCall, options: OPTS }, id);
const FORM = { type: "object", properties: { question_0: { type: "string", title: "Which one?", oneOf: [{ const: "A", title: "Alpha" }, { const: "B", title: "Beta" }] }, question_0_custom: { type: "string", title: "Other" } }, required: ["question_0"] };
const ask = (id, more = {}) => rpc("elicitation/create", { mode: "form", message: "Which one?", requestedSchema: FORM, toolCallId: "tc-1", ...more }, id);
const outcome = (id, o) => ({ jsonrpc: "2.0", id, result: o });

/** The adapter's side of a start, and a view that sees it: the bridge says "Starting Claude…" before it asks the adapter. */
async function begin(w, { id = "v1", load = false, answer = session("s1") } = {}) {
  const a = w.adapter;
  const first = await a.request("initialize");
  const v = await w.view(id);
  await v.next("hello");
  await a.respond(first, init(load));
  await a.respond(await a.request("session/new"), answer);
  await v.next("session");
  return v;
}
/** A message from the view, as the pane sends it; the turn it starts is on the adapter's side. → the adapter's request. */
async function turn(w, v, words, nth = 1) {
  v.send({ t: "prompt", text: words, images: [] });
  await v.next("user");
  await v.next(working(1));
  return w.adapter.request("session/prompt", nth);
}
const end = async (w, v, p, reason = "end_turn", usage) => {
  await w.adapter.respond(p, { stopReason: reason, ...(usage ? { usage } : {}) });
  await v.next("turn_end");
  await v.next((m) => m.t === "working" && m.working === 0);
};
/** A request of the view that makes the bridge answer on its own socket: it has read all that came before on that socket. */
const asked = async (v, key) => { v.send({ t: "render", key, kind: "file", src: "/nowhere/" + key + ".png" }); await v.next((m) => m.t === "asset" && m.key === key); };
const listing = async (w) => (await readdir(join(w.appHome, "mods/acp-view-assets")).catch(() => [])).sort();

// --- the terminal, for the hc status ------------------------------------------------------------------------

const words = (tty) => [...tty.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)].map(([, n, body]) => {
  if (n === "2") return { title: body };
  const f = Object.fromEntries(body.split(":").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
  return { ...f, ...(f.msg ? { msg: Buffer.from(f.msg, "base64").toString() } : {}) };
});
/** The next word (OSC 7501 state, or a title) after the last one this returned. */
async function osc(w, find) {
  w.oscAt ??= 0;
  const r = await w.ttyUntil((tty) => { const all = words(tty); for (let i = w.oscAt; i < all.length; i++) if (find(all[i])) return { i, word: all[i] }; return null; }, "an OSC word");
  w.oscAt = r.i + 1;
  return r.word;
}
const state = (s, more = {}) => (x) => x.state === s && Object.entries(more).every(([k, v]) => x[k] === v);

// --- the recording --------------------------------------------------------------------------------------------

/** One frame or line, normalised at the known places. It must be what JSON gives back, or the comparison would hide an order of keys. */
function normalizer(w) {
  const clean = (s) => s.split(w.root).join("<root>");
  const message = (raw) => {
    const m = JSON.parse(raw);
    assert.equal(JSON.stringify(m), raw, "not what JSON gives back: " + raw.slice(0, 200));
    const fix = (x) => {
      if (x?.t === "turn_end") x.ms = 0;
      if (x?.t === "asset" && w.blank?.has(x.key)) Object.assign(x, { path: "<png>", width: 0, height: 0 });
    };
    fix(m);
    if (m.t === "hello") m.history.forEach(fix);
    return JSON.parse(clean(JSON.stringify(m)));
  };
  return { message, clean, value: (x) => JSON.parse(clean(JSON.stringify(x))) };
}

async function record(w, extra) {
  const n = normalizer(w), views = {}, sent = {}, count = {};
  // What the adapter wrote in its own log is what it told the test (the test gets it a moment later).
  const logged = async () => JSON.stringify((await readFile(join(w.root, "adapter.log"), "utf8").catch(() => "")).split("\n").filter(Boolean));
  await until(async () => (await logged()) === JSON.stringify(w.adapter.received.map((x) => x.raw)), "agreement of the adapter's log with what it told the test");
  for (const v of w.views) {
    const k = (count[v.id] = (count[v.id] ?? 0) + 1), name = k === 1 ? v.id : v.id + "#" + k;
    views[name] = v.frames.map(n.message);
    if (v.sent.length) sent[name] = v.sent.map((s) => n.value(JSON.parse(s)));
  }
  return { views, ...(Object.keys(sent).length ? { sent } : {}), adapter: w.adapter.lines.map(n.message), ...n.value(extra) };
}

// One frame or line to a line of the file; a flow's sections to a few lines each.
function layout(value, depth = 0) {
  const pad = " ".repeat(depth);
  if (Array.isArray(value) && depth >= 2) return "[\n" + value.map((x) => pad + " " + JSON.stringify(x)).join(",\n") + "\n" + pad + "]";
  if (value && typeof value === "object" && !Array.isArray(value) && depth <= 2) {
    return "{\n" + Object.entries(value).map(([k, v]) => pad + " " + JSON.stringify(k) + ": " + layout(v, depth + 1)).join(",\n") + "\n" + pad + "}";
  }
  return JSON.stringify(value);
}

function flow(name, opts, body) {
  if (typeof opts === "function") [opts, body] = [{}, opts];
  flowNames.push(name);
  test(name, async () => {
    const w = await makeWorld(opts);
    try {
      recorded[name] = await record(w, (await body(w)) ?? {});
      assert.ok(!w.claudeStarted(), "the stub of the real Claude was started");
      if (!REWRITE) {
        assert.ok(golden[name], "no recording of " + name + ": make it with REWRITE_WIRE_GOLDEN_FROM_THIS_BRIDGE=yes (see the top of this file)");
        assert.deepEqual(layout(recorded[name]).split("\n"), layout(golden[name]).split("\n"));
      }
    } catch (e) {
      e.message += "\n--- bridge log\n" + (await readFile(w.log, "utf8").catch(() => "")) + "--- bridge stderr\n" + w.stderr;
      throw e;
    } finally { await w.stop(); }
  });
}
after(async () => {
  if (REWRITE && Object.keys(recorded).length === flowNames.length) await writeFile(GOLDEN, layout(recorded) + "\n");
});
// --- the flows ----------------------------------------------------------------------------------------------------

// The pane's own messages, in the order its actions make them: the view test (wire-view.test.mjs) feeds these frames to
// the real pane and compares what the pane sends with the "sent" of this flow.
flow("main", async (w) => {
  const a = w.adapter, v = await begin(w);
  v.send({ t: "config", configId: "model", value: "sonnet" });
  await a.respond(await a.request("session/set_config_option"), { configOptions: options("sonnet") });
  await v.next(kind("config_option_update"));
  v.send({ t: "mode", modeId: "acceptEdits" });
  await a.respond(await a.request("session/set_mode"));
  await v.next(kind("current_mode_update"));
  const p = await turn(w, v, "Fix the bug");
  await a.write(text("s1", "I'll look at it."));
  await v.next(said("I'll look at it."));
  await a.write(update("s1", { sessionUpdate: "tool_call", toolCallId: "c1", title: "Edit a.txt", kind: "edit", status: "pending", content: [{ type: "diff", path: "/work/a.txt", oldText: "one\n", newText: "two\n" }] }));
  await v.next(kind("tool_call"));
  await a.write(permission(700, { toolCallId: "c1", title: "Edit a.txt", kind: "edit" }));
  await v.next("permission");
  v.send({ t: "permit", id: "700", optionId: "allow" });
  await v.next("permit_done");
  await a.reply(700);
  await a.write(ask(701));
  await v.next("question");
  v.send({ t: "answer", id: "701", action: "accept", content: { question_0: "A" } });
  await v.next("question_done");
  await a.reply(701);
  await a.write(permission(702, { toolCallId: "c2", title: "Run the tests", kind: "execute" }));
  await v.next("permission");
  v.send({ t: "cancel" });
  await v.next("permit_done");
  await a.notification("session/cancel");
  await a.reply(702);
  await end(w, v, p, "cancelled", { inputTokens: 12, outputTokens: 34 });
  await a.sync();
});

flow("start", async (w) => {
  await begin(w);
  const info = JSON.parse(await readFile(w.info, "utf8"));
  assert.deepEqual(Object.keys(info), ["port", "token", "pid", "cwd", "appHome"]);
  assert.ok(Number.isInteger(info.port) && typeof info.token === "string" && Number.isInteger(info.pid));
  const sdk = await w.sdk.opened;
  return { info: { ...info, port: "<port>", token: "<token>", pid: "<pid>" }, sdk, refused: await w.refused() };
});

flow("start-batch", async (w) => {
  const a = w.adapter, first = await a.request("initialize"), v = await w.view();
  await v.next("hello");
  await a.respond(first, init());
  const created = await a.request("session/new");
  await a.write(res(created, session("s1")), mode("s1", "plan"));
  await v.seen("session");
  await v.seen(kind("current_mode_update"));
  await a.sync();
});

flow("start-fails", async (w) => {
  const a = w.adapter, first = await a.request("initialize"), v = await w.view();
  await v.next("hello");
  await a.respond(first, init());
  await a.fail(await a.request("session/new"), "no room for a session");
  await v.next("error");
  v.send({ t: "prompt", text: "hello?", images: [] }); // there is no session: nothing happens
  await asked(v, "after-prompt");
});

flow("prompt-before-session", async (w) => {
  const a = w.adapter, first = await a.request("initialize"), v = await w.view();
  await v.next("hello");
  v.send({ t: "prompt", text: "too early", images: [] });
  await asked(v, "after-prompt");
  await a.respond(first, init());
  await a.respond(await a.request("session/new"), session("s1"));
  await v.next("session");
  await a.sync();
});

flow("resume", { args: ["--resume", "old-1"] }, async (w) => {
  const a = w.adapter, first = await a.request("initialize"), v = await w.view();
  await v.next("hello");
  await a.respond(first, init(true));
  await v.next("status");
  const load = await a.request("session/load");
  await a.write(text("old-1", "What is 2+2?", "user_message_chunk"));
  await v.next(kind("user_message_chunk"));
  await a.write(text("old-1", "It is 4."));
  await v.next(said("It is 4."));
  await a.respond(load, { modes: MODES, models: MODELS, configOptions: options() });
  await v.next("session");
});

flow("resume-batch", { args: ["--resume", "old-1"] }, async (w) => {
  const a = w.adapter, first = await a.request("initialize"), v = await w.view();
  await v.next("hello");
  await a.respond(first, init(true));
  const load = await a.request("session/load");
  await a.write(text("old-1", "What is 2+2?", "user_message_chunk"), text("old-1", "It is 4."), res(load, { modes: MODES, models: MODELS, configOptions: options() }));
  await v.seen("session");
  await v.seen(said("It is 4."));
  await a.sync();
});

flow("resume-fails", { args: ["--resume", "gone-1"] }, async (w) => {
  const a = w.adapter, first = await a.request("initialize"), v = await w.view();
  await v.next("hello");
  await a.respond(first, init(true));
  await a.fail(await a.request("session/load"), "Session gone-1 not found");
  await v.next("notice");
  await a.respond(await a.request("session/new"), session("s1"));
  await v.next("session");
});

flow("resume-unsupported", { args: ["--resume", "old-1"] }, async (w) => {
  await begin(w, { load: false });
});

flow("turn", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "Hello");
  assert.deepEqual(p.params, { sessionId: "s1", prompt: [{ type: "text", text: "Hello" }] });
  await a.write(text("s1", "Let me think", "agent_thought_chunk"));
  await v.next(kind("agent_thought_chunk"));
  await a.write(text("s1", "Hel"));
  await v.next(said("Hel"));
  await a.write(text("s1", "lo"));
  await v.next(said("lo"));
  await a.write(update("s1", { sessionUpdate: "session_info_update", title: "Greeting" }));
  await v.next(kind("session_info_update"));
  await a.write(update("s1", { sessionUpdate: "usage_update", used: 1200, size: 200000, cost: { amount: 0.02, currency: "USD" } }));
  await v.next("usage");
  await a.write(update("s1", { sessionUpdate: "plan", entries: [{ content: "Say hello", priority: "high", status: "completed" }] }));
  await v.next(kind("plan"));
  await a.write(update("s1", { sessionUpdate: "notice", title: "Heads up", description: "A hook said so" }));
  await v.next(kind("notice"));
  await end(w, v, p, "end_turn", { inputTokens: 10, outputTokens: 5 });
  // Nothing to send, not JSON, and a kind nobody knows: none of them is answered.
  v.send({ t: "prompt", text: "", images: [] });
  v.sendRaw("this is not json");
  v.sendRaw(JSON.stringify({ t: "nonsense" }));
  await asked(v, "after-nothing");
  const second = await w.view("v2");
  await second.next("hello");
  await a.sync();
});

flow("turn-batch", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "One");
  const mark = v.frames.length;
  await a.write(text("s1", "A"), update("s1", { sessionUpdate: "tool_call", toolCallId: "c1", title: "Read", kind: "read", status: "pending" }), text("s1", "B"), res(p, { stopReason: "end_turn" }));
  await v.upTo(mark + 5);
  const q = await turn(w, v, "Two", 2);
  const at = v.frames.length;
  await a.write(res(q, { stopReason: "end_turn" }), text("s1", "late"));
  await v.upTo(at + 3);
  await a.sync();
});

flow("prompt-fails", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "Hello");
  await a.fail(p, "The model is overloaded");
  await v.next("error");
  await v.next(working(0));
});

flow("tools", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "Change things");
  const big = Array.from({ length: 1520 }, (_, i) => "line " + i).join("\n") + "\n";
  const step = async (u, find) => { await a.write(update("s1", u)); await v.next(find); };
  await step({ sessionUpdate: "tool_call", toolCallId: "c1", title: "Write a.txt", kind: "edit", status: "pending", rawInput: { file_path: "/work/a.txt" }, _meta: { claudeCode: { toolName: "Write", toolResponse: { filePath: "/work/a.txt" } } },
    content: [{ type: "diff", path: "/work/a.txt", oldText: null, newText: "hello\n" }, { type: "terminal", terminalId: "t1" }], rawOutput: { ok: true } }, kind("tool_call"));
  await step({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "diff", path: "/work/a.txt", oldText: "a\nb\nc\n", newText: "a\nB\nc\n" }], rawOutput: "y".repeat(20005) }, kind("tool_call_update"));
  await step({ sessionUpdate: "tool_call", toolCallId: "c2", title: "Write big.txt", kind: "edit", status: "pending", content: [{ type: "diff", path: "/work/big.txt", oldText: null, newText: big }] }, (m) => kind("tool_call")(m) && m.update.toolCallId === "c2");
  await step({ sessionUpdate: "tool_call", toolCallId: "c3", title: "Read a picture", kind: "read", status: "completed", content: [{ type: "content", content: { type: "image", mimeType: "image/png", data: PNG.toString("base64") } }, { type: "content", content: { type: "text", text: "a caption" } }] }, (m) => kind("tool_call")(m) && m.update.toolCallId === "c3");
  await step({ sessionUpdate: "tool_call_update", toolCallId: "c3", content: [{ type: "content", content: { type: "resource", resource: { blob: PNG2.toString("base64"), mimeType: "image/png", uri: "file:///x.png" } } }, { type: "content", content: { type: "image", mimeType: "image/png", data: "bm90IGEgcGljdHVyZQ==" } }], rawOutput: 42 }, kind("tool_call_update"));
  await step({ sessionUpdate: "agent_message_chunk", content: { type: "image", mimeType: "image/png", data: PNG.toString("base64") } }, kind("agent_message_chunk"));
  await step({ sessionUpdate: "tool_call", toolCallId: "c4", title: "Subagent step", kind: "other", status: "pending", content: "not a list", _meta: { claudeCode: { parentToolUseId: "c1", toolResponse: { kept: "as it is: a content that is no list is not cleaned" } } } }, (m) => kind("tool_call")(m) && m.update.toolCallId === "c4");
  await end(w, v, p);
  return { assets: await listing(w) };
});

flow("images-in", async (w) => {
  const a = w.adapter, v = await begin(w);
  await writeFile(join(w.cwd, "shot.png"), PNG);
  await writeFile(join(w.cwd, "note.txt"), "not a picture");
  const shot = join(w.cwd, "shot.png"), note = join(w.cwd, "note.txt");
  v.send({ t: "prompt", text: "look at these", images: [shot, note, join(w.cwd, "missing.png")] });
  await v.next("user");
  await v.next(working(1));
  const p = await a.request("session/prompt");
  await end(w, v, p);
  // The relay of another machine sends the picture itself, with a name; only pictures that fail leave nothing to send.
  v.send({ t: "prompt", text: "", images: [{ name: "clip.png", data: PNG2.toString("base64") }] });
  await v.next("user");
  const q = await a.request("session/prompt", 2);
  await end(w, v, q);
  v.send({ t: "prompt", text: "", images: [note] });
  await v.next("notice"); // the file is read first: only then is the bridge through with this message
  await asked(v, "after-bad");
  return { assets: await listing(w) };
});

flow("render", async (w) => {
  const v = await begin(w);
  await writeFile(join(w.cwd, "pic.png"), PNG);
  const render = async (key, more) => { v.send({ t: "render", key, ...more }); return v.next((m) => m.t === "asset" && m.key === key); };
  await render("k1", { kind: "file", src: join(w.cwd, "pic.png") });
  await render("k2", { kind: "file", src: "pic.png" });
  await render("k3", { kind: "file", src: "data:image/png;base64," + PNG2.toString("base64") });
  await render("k4", { kind: "file", src: join(w.cwd, "missing.png") });
  await render("k5", { kind: "file", src: "data:text/plain,hello" });
  const diagram = await render("k6", { kind: "mermaid", src: "graph TD\n  A[Start] --> B[End]", colors: { bg: "#ffffff", fg: "#000000" } });
  assert.deepEqual(Object.keys(diagram), ["t", "key", "path", "width", "height"]);
  assert.match(diagram.path, /^mods\/acp-view-assets\/[0-9a-f]{20}\.png$/);
  assert.ok(diagram.width > 0 && diagram.height > 0);
  assert.deepEqual((await readFile(join(w.appHome, diagram.path))).subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  w.blank = new Set(["k6"]);
  const second = await w.view("v2"); // a picture is for the view that asked
  await second.next("hello");
  return { assets: (await listing(w)).filter((f) => !diagram.path.endsWith(f)) };
});

flow("permission", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "Run it");
  const asks = async (id, toolCall) => { await a.write(toolCall === undefined ? rpc("session/request_permission", { sessionId: "s1" }, id) : permission(id, toolCall)); await v.next("permission"); };
  await asks(900, { toolCallId: "c1", title: "Run ls", kind: "execute", rawInput: { command: "ls" }, _meta: { claudeCode: { toolName: "Bash", toolResponse: { stdout: "x" } } } });
  v.send({ t: "permit", id: "900", optionId: "allow" });
  await v.next("permit_done");
  assert.deepEqual((await a.reply(900)).result, { outcome: { outcome: "selected", optionId: "allow" } });
  await asks(901, { toolCallId: "c2", title: "Run rm", kind: "execute" });
  v.send({ t: "permit", id: "901", optionId: null });
  await v.next("permit_done");
  await a.reply(901);
  await asks(902, { toolCallId: "c3", title: "Edit b.txt", kind: "edit" });
  v.send({ t: "permit", id: 902, optionId: "reject" }); // a number is the same id
  await v.next("permit_done");
  await a.reply(902);
  await asks(903, { toolCallId: "c4", title: "Fetch a page", kind: "fetch" });
  v.send({ t: "permit", id: "903" }); // no option: cancelled
  await v.next("permit_done");
  await a.reply(903);
  await asks(904); // no toolCall and no options
  v.send({ t: "permit", id: "999", optionId: "allow" }); // nobody asked
  v.send({ t: "permit", id: "900", optionId: "allow" }); // answered already
  v.send({ t: "permit", id: "904", optionId: "allow" });
  await v.next("permit_done");
  await a.reply(904);
  await asks(905, { toolCallId: "c5", title: "Run date", kind: "execute" });
  await a.write(rpc("$/cancel_request", { requestId: 905 })); // taken back by the adapter: the bridge does not drop a permission for that
  await a.sync();
  v.send({ t: "permit", id: "905", optionId: "allow" });
  await v.next("permit_done");
  await a.reply(905);
  await end(w, v, p);
  const second = await w.view("v2");
  await second.next("hello");
  await a.sync();
});

flow("permission-stop", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "Do things");
  await a.write(permission(910, { toolCallId: "c1", title: "Run ls", kind: "execute" }));
  await v.next("permission");
  await a.write(ask(911));
  await v.next("question");
  await a.write(permission(912, { toolCallId: "c2", title: "Run pwd", kind: "execute" }));
  await v.next("permission");
  await a.write(ask(913, { message: "And this?" }));
  await v.next("question");
  v.send({ t: "cancel" });
  await v.next("permit_done");
  await v.next("permit_done");
  await v.next("question_done");
  await v.next("question_done");
  await a.notification("session/cancel");
  for (const id of [910, 911, 912, 913]) await a.reply(id);
  v.send({ t: "permit", id: "910", optionId: "allow" }); // too late
  v.send({ t: "answer", id: "911", action: "accept", content: {} });
  await end(w, v, p, "cancelled");
  v.send({ t: "cancel" }); // nothing runs: the adapter is told all the same
  await a.notification("session/cancel", 2);
  await a.sync();
});

flow("question", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "Ask me");
  const open = async (id, more) => { await a.write(ask(id, more)); await v.next("question"); };
  await open(920);
  v.send({ t: "answer", id: "920", action: "accept", content: { question_0: "B", question_0_custom: "something else" } });
  await v.next("question_done");
  assert.deepEqual((await a.reply(920)).result, { action: "accept", content: { question_0: "B", question_0_custom: "something else" } });
  await open(921);
  v.send({ t: "answer", id: "921", action: "decline" });
  await v.next("question_done");
  await a.reply(921);
  await open(922);
  v.send({ t: "answer", id: "922", action: "whatever" }); // an action nobody knows is a cancel
  await v.next("question_done");
  await a.reply(922);
  await open(923);
  v.send({ t: "answer", id: "923", action: "accept" }); // no content: an empty one goes to the adapter
  await v.next("question_done");
  await a.reply(923);
  await open(924);
  v.send({ t: "answer", id: "924", action: "accept", content: "text, not an object" });
  await v.next("question_done");
  await a.reply(924);
  await open(925);
  await a.write(rpc("$/cancel_request", { requestId: 925 })); // the adapter takes it back
  await v.next("question_done");
  v.send({ t: "answer", id: "925", action: "accept", content: { question_0: "A" } }); // too late
  // Not forms, and what the bridge does not do: answered without a word to the view.
  await a.write(rpc("elicitation/create", { mode: "url", message: "Open a page", url: "https://example.com" }, 926));
  await a.reply(926);
  await a.write(rpc("elicitation/create", { mode: "form", message: "No schema" }, 927));
  await a.reply(927);
  await a.write(rpc("fs/read_text_file", { path: "/x" }, 928));
  await a.reply(928);
  await a.write(rpc("some/notification", {}), rpc("$/cancel_request", { requestId: 12345 }), "not json at all", { jsonrpc: "2.0", id: 4242, result: {} });
  await end(w, v, p);
  await a.sync();
});

flow("cards", async (w) => {
  const a = w.adapter, v = await begin(w, { id: "v1" }), p = await turn(w, v, "Go");
  await a.write(permission(930, { toolCallId: "c1", title: "Run ls", kind: "execute" }));
  await v.next("permission");
  await a.write(ask(931));
  await v.next("question");
  const two = await w.view("v2"); // another view: the history with both cards open
  await two.next("hello");
  const again = await w.view("v1"); // the same pane again: the old connection is dropped
  await again.next("hello");
  await v.closed;
  two.send({ t: "permit", id: "930", optionId: "allow" });
  await two.next("permit_done");
  await again.next("permit_done");
  const third = await w.view("v3");
  const hello = await third.next("hello");
  assert.equal(hello.history.at(-1).t, "permit_done");
  again.send({ t: "answer", id: "931", action: "decline" });
  await two.next("question_done");
  await third.next("question_done");
  await again.next("question_done");
  await end(w, again, p);
  await a.sync();
});

flow("mode-config", async (w) => {
  const a = w.adapter, v = await begin(w);
  v.send({ t: "mode", modeId: "acceptEdits" });
  assert.deepEqual((await a.request("session/set_mode")).params, { sessionId: "s1", modeId: "acceptEdits" });
  await a.respond(await a.request("session/set_mode"));
  await v.next(kind("current_mode_update"));
  v.send({ t: "mode", modeId: "plan" });
  await a.fail(await a.request("session/set_mode", 2), "that mode is not for you");
  await v.next("notice");
  v.send({ t: "config", configId: "model", value: "sonnet" });
  assert.deepEqual((await a.request("session/set_config_option")).params, { sessionId: "s1", configId: "model", value: "sonnet" });
  await a.respond(await a.request("session/set_config_option"), { configOptions: options("sonnet", "low") });
  await v.next(kind("config_option_update"));
  v.send({ t: "config", configId: "effort", value: "high" });
  await a.respond(await a.request("session/set_config_option", 2), {}); // no options back: nothing is shown
  await a.sync();
  v.send({ t: "config", configId: "fast", value: true });
  await a.fail(await a.request("session/set_config_option", 3), "no such option");
  await v.next("notice");
  v.send({ t: "mode", modeId: "invented" }); // the bridge does not check it: the adapter decides
  await a.respond(await a.request("session/set_mode", 3));
  await v.next(kind("current_mode_update"));
});

// The answer of a mode or config request and an update of the adapter in one write: which the view reads first.
flow("mode-batch", async (w) => {
  const a = w.adapter, v = await begin(w);
  v.send({ t: "mode", modeId: "acceptEdits" });
  const set = await a.request("session/set_mode");
  await a.write(res(set, {}), mode("s1", "plan"));
  await v.upTo(4);
  await a.sync();
});

flow("config-batch", async (w) => {
  const a = w.adapter, v = await begin(w);
  v.send({ t: "config", configId: "model", value: "sonnet" });
  const set = await a.request("session/set_config_option");
  await a.write(res(set, { configOptions: options("sonnet") }), update("s1", { sessionUpdate: "config_option_update", configOptions: options("opus", "low") }));
  await v.upTo(4);
  await a.sync();
});

flow("commands", async (w) => {
  const a = w.adapter, v = await begin(w);
  const list = [{ name: "compact", description: "Compact the context", input: null }, { name: "review", description: "Review a change", input: null }, { name: "deploy", description: "Mine", input: { hint: "where" } }];
  await a.write(update("s1", { sessionUpdate: "available_commands_update", availableCommands: list }));
  await v.next(kind("available_commands_update")); // the marks of Claude Code's own are not known yet
  await w.sdk.release([{ name: "compact", builtin: true }, { name: "review", builtin: true }, { name: "deploy" }]);
  await v.next(kind("available_commands_update")); // now the list is sent again, with kinds
  // Claude Code's own message with its marks comes before the adapter's list, and nothing is sent for it alone.
  await a.write({ jsonrpc: "2.0", method: "_claude/sdkMessage", params: { message: { type: "system", subtype: "commands_changed", commands: [{ name: "compact", builtin: true }, { name: "mcp:docs:search" }] } } },
    update("s1", { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "Compact", input: null }, { name: "mcp:docs:search", description: "A server's", input: null }, { name: "deploy", description: "Mine", input: null }] }));
  await v.next(kind("available_commands_update"));
  await a.sync();
});

// The commands of the session that is current get their kinds, also when the list of a session that was left came after theirs.
flow("commands-clear", async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  v.send({ t: "prompt", text: "/clear", images: [] });
  await a.respond(await a.request("session/new", 2), session("s2"));
  await v.next("session");
  await v.next(working(0));
  const names = (id, list) => update(id, { sessionUpdate: "available_commands_update", availableCommands: list.map((name) => ({ name, description: name, input: null })) });
  await a.write(names("s2", ["compact", "deploy"]));
  await v.next(kind("available_commands_update")); // the marks of Claude Code's own are not known yet
  await a.write(names("s1", ["compact", "old"])); // from the session that was left: dropped
  await a.sync();
  await w.sdk.release([{ name: "compact", builtin: true }, { name: "deploy" }]);
  await v.next(kind("available_commands_update")); // the list of the new session, with kinds
  await a.sync();
});

flow("own-clear", async (w) => {
  const a = w.adapter, v = await begin(w);
  await a.write(update("s1", { sessionUpdate: "available_commands_update", availableCommands: [{ name: "clear", description: "My own clear", input: null }] }));
  await v.next(kind("available_commands_update")); // not given a /clear of the bridge's
  const p = await turn(w, v, "/clear"); // so this goes to the adapter as a message
  assert.deepEqual(p.params.prompt, [{ type: "text", text: "/clear" }]);
  await end(w, v, p);
});

flow("clear", async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  // The mode outlives the conversation, and so does nothing else.
  v.send({ t: "mode", modeId: "acceptEdits" });
  await a.respond(await a.request("session/set_mode"));
  await v.next(kind("current_mode_update"));
  const p = await turn(w, v, "hi");
  await a.write(text("s1", "hello"));
  await v.next(said("hello"));
  await a.write(update("s1", { sessionUpdate: "usage_update", used: 10, size: 100, cost: { amount: 0.01, currency: "USD" } }));
  await v.next("usage");
  await end(w, v, p);
  v.send({ t: "prompt", text: "/clear", images: [] });
  await v.next(working(1));
  const created = await a.request("session/new", 2);
  await a.write(text("s2", "early, from the new session")); // before the switch: held until it is done
  await a.sync();
  await a.respond(created, session("s2"));
  await a.respond(await a.request("session/set_mode", 2)); // the mode is kept: the new session is put back in it
  await v.next(working(0));
  await a.write(text("s1", "late, from the old session")); // dropped
  await a.sync();
  await a.write(text("s2", "and now")); // shown
  await v.next(said("and now"));
  const again = await w.view("v2");
  await again.next("hello");
  await a.sync();
});

flow("clear-batch", async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  v.send({ t: "prompt", text: "/clear", images: [] });
  const created = await a.request("session/new", 2);
  await a.write(res(created, session("s2")), text("s1", "old"), text("s2", "new"));
  await v.seen(working(0));
  await v.seen(said("new"));
  await a.sync();
});

flow("clear-fails", async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  v.send({ t: "mode", modeId: "acceptEdits" });
  await a.respond(await a.request("session/set_mode"));
  await v.next(kind("current_mode_update"));
  v.send({ t: "prompt", text: "/clear", images: [] });
  const first = await a.request("session/new", 2);
  await a.write(text("s2", "from a session that will not exist"));
  await a.sync();
  await a.fail(first, "no new session");
  await v.next("error");
  await v.next(working(0));
  const p = await turn(w, v, "still here"); // the old session goes on
  assert.equal(p.params.sessionId, "s1");
  await end(w, v, p);
  v.send({ t: "prompt", text: "/clear", images: [] });
  const second = await a.request("session/new", 3);
  await a.respond(second, session("s2"));
  await a.fail(await a.request("session/set_mode", 2), "mode refused"); // the new session stays in its own mode
  await v.next("session");
  await v.next(working(0));
  await a.sync();
});

flow("clear-busy", async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "a long one");
  v.send({ t: "prompt", text: "/clear", images: [] });
  await v.next("notice");
  await end(w, v, p);
});

flow("clear-mode-race", async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  v.send({ t: "mode", modeId: "plan" });
  await a.respond(await a.request("session/set_mode"));
  await v.next(kind("current_mode_update"));
  v.send({ t: "prompt", text: "/clear", images: [] });
  const created = await a.request("session/new", 2);
  await a.write(mode("s1", "acceptEdits")); // the old session is still the current one: this is the mode now
  await v.next(kind("current_mode_update"));
  await a.respond(created, session("s2"));
  const set = await a.request("session/set_mode", 2);
  assert.equal(set.params.modeId, "acceptEdits");
  await a.write(mode("s1", "plan")); // and now it is this
  await v.next(kind("current_mode_update"));
  await a.respond(set);
  await v.next("session"); // says plan, as the live mode is read after the answer
  await v.next(working(0));
  await a.sync();
});

flow("clear-view-mode", async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  v.send({ t: "prompt", text: "/clear", images: [] });
  const created = await a.request("session/new", 2);
  // What the view says while the clear waits: mode, config and a message go to the new session, a Stop to the old one.
  v.send({ t: "mode", modeId: "plan" });
  v.send({ t: "config", configId: "effort", value: "low" });
  v.send({ t: "prompt", text: "in the new one", images: [] });
  v.send({ t: "cancel" });
  await a.notification("session/cancel");
  await a.respond(created, session("s2"));
  const m = await a.request("session/set_mode"), c = await a.request("session/set_config_option"), p = await a.request("session/prompt");
  assert.deepEqual([m.params.sessionId, c.params.sessionId, p.params.sessionId], ["s2", "s2", "s2"]);
  await a.respond(m);
  await v.next(kind("current_mode_update"));
  await a.respond(c, { configOptions: options("opus", "low") });
  await v.next(kind("config_option_update"));
  await end(w, v, p);
});

// A message of the view that waits for the clear goes on when the clear ends: its own frames come before an update of the
// new session that the adapter wrote in the same write as its answer.
flow("clear-waiting-prompt", async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  v.send({ t: "prompt", text: "/clear", images: [] });
  const created = await a.request("session/new", 2);
  v.send({ t: "prompt", text: "in the new one", images: [] });
  await asked(v, "after-wait"); // the bridge has the message, and holds it
  await a.write(res(created, session("s2")), text("s2", "new"));
  await v.seen(said("new"));
  const p = await a.request("session/prompt");
  assert.equal(p.params.sessionId, "s2");
  await end(w, v, p);
  const again = await w.view("v2"); // the history starts with the clear, and has the message
  await again.next("hello");
  await a.sync();
});

// Two /clear are queued: the second starts in the continuation that ends the first. A message of the view that waited for
// the first goes on all the same, and does not wait for the second.
flow("clear-queued-twice", { pty: true, hc: true }, async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  const p = await turn(w, v, "first");
  w.type("/clear");
  w.type("/clear");
  await w.ttyUntil((tty) => tty.includes("(queued: 2 messages for the next turn)") || null, "the second queued");
  w.key("\x1b"); // Esc: stops the turn, and the first /clear goes
  await a.notification("session/cancel");
  await end(w, v, p, "cancelled");
  await v.next(working(1));
  const first = await a.request("session/new", 2);
  v.send({ t: "prompt", text: "in the new one", images: [] });
  await asked(v, "after-wait"); // the bridge has the message, and holds it
  await a.respond(first, session("s2"));
  const second = await a.request("session/new", 3);
  const q = await a.request("session/prompt", 2);
  await a.respond(second, session("s3"));
  await a.respond(q, { stopReason: "end_turn" });
  await a.sync();
  await asked(v, "at-the-end");
});

flow("exit-in-turn", async (w) => {
  const a = w.adapter, v = await begin(w);
  await turn(w, v, "Go");
  await a.write(text("s1", "partial"));
  await v.next(said("partial"));
  await a.exit(3);
  await v.next("exit");
  await v.next("error");
  await v.next(working(0));
  return { ended: await w.ended, infoGone: !existsSync(w.info) };
});

flow("exit-at-start", async (w) => {
  const a = w.adapter, first = await a.request("initialize"), v = await w.view();
  await v.next("hello");
  void first;
  await a.exit(1);
  await v.next("exit");
  await v.next("error");
  return { ended: await w.ended, infoGone: !existsSync(w.info) };
});

flow("shutdown", async (w) => {
  const v = await begin(w);
  v.send({ t: "shutdown" });
  const ended = await w.ended;
  await v.closed;
  await w.adapter.exited;
  return { ended, infoGone: !existsSync(w.info), adapterSignals: w.adapter.signals };
});

flow("sigterm", async (w) => {
  await begin(w);
  process.kill(w.bridgeInfo.pid, "SIGTERM");
  const ended = await w.ended;
  await w.adapter.exited;
  return { ended, infoGone: !existsSync(w.info), adapterSignals: w.adapter.signals };
});

flow("closing-exit", { args: ["--close-grace-ms", "200"] }, async (w) => {
  const v = await begin(w);
  v.send({ t: "closing" });
  await asked(v, "after-closing");
  v.ws.close();
  return { ended: await w.ended, infoGone: !existsSync(w.info) };
});

flow("closing-return", { args: ["--close-grace-ms", "8000"] }, async (w) => {
  const v = await begin(w), p = await turn(w, v, "Go");
  v.send({ t: "closing" });
  await asked(v, "after-closing");
  await v.close();
  const again = await w.view("v1");
  await again.next("hello");
  await end(w, again, p);
  again.send({ t: "shutdown" });
  return { ended: await w.ended };
});

flow("idle", { args: ["--idle-ms", "3000"] }, async (w) => {
  const v = await begin(w);
  await v.close();
  return { ended: await w.ended, infoGone: !existsSync(w.info) };
});

// No view ever comes, and a subagent of this terminal is alive: it does not end until hc says there is none.
flow("idle-child", { args: ["--idle-ms", "300"], hc: true, children: true }, async (w) => {
  await until(async () => (await w.hcCalls()).length >= 2, "two looks for subagents");
  assert.equal(w.running(), true);
  await writeFile(w.hcStub, JSON.stringify({ terminals: [{ parent: "other", state: "live" }] }));
  return { hc: (await w.hcCalls())[0], ended: await w.ended, infoGone: !existsSync(w.info) };
});

// A turn that runs keeps the bridge, whatever the idle timer says; the absence of an end can only be seen over time.
flow("idle-working", { args: ["--idle-ms", "1500"] }, async (w) => {
  const a = w.adapter, v = await begin(w), p = await turn(w, v, "Long");
  await v.close();
  const early = await Promise.race([w.ended, new Promise((r) => setTimeout(() => r(null), 3200))]);
  assert.equal(early, null, "the bridge ended in the middle of a turn");
  await a.respond(p, { stopReason: "end_turn" });
  return { ended: await w.ended, infoGone: !existsSync(w.info) };
});

flow("args", { defaultArgs: false, noInfo: true }, async (w) => ({ ended: await w.ended, stderr: w.stderr }));

// --- under a terminal: the hc status, and what is typed ---------------------------------------------------------

flow("pty-status", { pty: true, hc: true }, async (w) => {
  const a = w.adapter, v = await begin(w);
  await osc(w, state("idle"));
  const p = await turn(w, v, "Run it");
  await osc(w, state("working"));
  await a.write(permission(940, { toolCallId: "c1", title: "Run ls", kind: "execute" }));
  await osc(w, state("blocked", { kind: "permission", msg: "Run ls" }));
  v.send({ t: "permit", id: "940", optionId: "allow" });
  await osc(w, state("working"));
  await a.reply(940);
  await a.write(rpc("elicitation/create", { mode: "form", requestedSchema: FORM }, 941)); // no message
  await osc(w, state("blocked", { kind: "question", msg: "Claude has a question" }));
  v.send({ t: "answer", id: "941", action: "decline" });
  await osc(w, state("working"));
  await a.reply(941);
  await a.write(ask(942, { message: "" })); // an empty message
  await osc(w, (x) => x.state === "blocked" && x.kind === "question" && x.msg === undefined);
  v.send({ t: "answer", id: "942", action: "cancel" });
  await osc(w, state("working"));
  await a.reply(942);
  await a.write(ask(943, { message: "Pick one" }));
  await osc(w, state("blocked", { kind: "question", msg: "Pick one" }));
  v.send({ t: "answer", id: "943", action: "accept", content: { question_0: "A" } });
  await osc(w, state("working"));
  await a.reply(943);
  await a.write(update("s1", { sessionUpdate: "session_info_update", title: "Fix the bug" }));
  await osc(w, (x) => x.title === "Fix the bug · Claude ACP");
  await a.fail(p, "overloaded");
  await osc(w, state("error", { msg: "overloaded" }));
  await v.next(working(0));
  const q = await turn(w, v, "again", 2);
  await osc(w, state("working"));
  await end(w, v, q);
  await osc(w, state("idle"));
  await a.sync();
  return { osc: words(w.tty) };
});

flow("pty-queue", { pty: true, hc: true }, async (w) => {
  const a = w.adapter;
  await a.auto("session/close");
  const v = await begin(w);
  await osc(w, state("idle"));
  const p = await turn(w, v, "first");
  await osc(w, state("working"));
  // Typed or sent with hc while a turn runs: held, and sent as the next turn; a /clear goes on its own.
  for (const line of ["one", "two", "/clear", "three"]) w.type(line);
  await w.ttyUntil((tty) => tty.includes("(queued: 4 messages for the next turn)") || null, "the fourth queued");
  w.key("\x1b"); // Esc: stops the turn
  await a.notification("session/cancel");
  await end(w, v, p, "cancelled");
  await v.next("user"); // the first two, joined
  await v.next(working(1));
  const second = await a.request("session/prompt", 2);
  await end(w, v, second);
  await v.next(working(1)); // the /clear
  await a.respond(await a.request("session/new", 2), session("s2"));
  await v.next("cleared");
  await v.next("session");
  await v.next(working(0));
  await v.next("user"); // and then the last one
  await v.next(working(1));
  const last = await a.request("session/prompt", 3);
  await end(w, v, last);
  w.key("\x03"); // Ctrl+C with nothing running
  await a.notification("session/cancel", 2);
  await osc(w, state("idle"));
  await a.sync();
  return { osc: words(w.tty) };
});

test("the recording holds these flows and no others", { skip: REWRITE }, () => assert.deepEqual(Object.keys(golden).sort(), [...flowNames].sort()));
