// The other direction of the wire: the real pane (main.js, as pane.test.mjs loads it, with a fake host and a fake Link)
// gets the frames that the bridge sent in the main flow of wire.golden.json and does what a person does, and what it sends
// to the bridge is what the wire flows sent to the bridge (their "sent" lists). The recording then holds both directions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { fakeCx, host, resetHost, settle } from "../../../shared/testing/fakes.ts";

const js = (source) => ({ url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true });
// What acp-view uses beyond the other views.
const HERDR = ["theme", "props", "focused", "home", "checking", "exec", "appHome", "nextCommand", "settings", "spaces", "agents", "terminals", "panes", "notify", "playSound", "closeOverlay", "run", "shared", "setShared", "writeTextFile"];
registerHooks({ resolve(name, context, next) {
  if (!context.parentURL?.includes("/acp-view/")) return next(name, context);
  if (name === "herdr") return js(HERDR.map((n) => "export const " + n + " = (...a) => globalThis.fakeHost." + n + "?.(...a) ?? null;").join("\n"));
  if (name === "gpui-base") return js(`export const v_flex = (...a) => globalThis.fakeElement("v_flex", ...a), h_flex = (...a) => globalThis.fakeElement("h_flex", ...a);
    export const TextView = { markdown: (...a) => globalThis.fakeElement("markdown", ...a), html: (...a) => globalThis.fakeElement("html", ...a) };
    export const Popover = { new: (id) => globalThis.fakeElement("popover").id(id) }, Textarea = { new: (s) => globalThis.fakeElement("input", s) }, Editor = Textarea;
    export const TextareaState = { new: () => { let v = ""; return { value: () => v, set_value(x) { v = x; }, set_auto_grow() {}, on() {}, focus() {}, set_marks() {}, release() {} }; } }, EditorState = TextareaState;
    export const ScrollHandle = { new: () => ({ scroll_to_item() {}, on() {}, scroll_to_bottom() {} }) };`);
  // A Link that writes down what the pane sends, as the bridge would read it.
  if (name === "./link.js") return js(`export class Link { constructor(o) { this.o = o; this.state = "live"; globalThis.fakeHost.links.push(this); } start() { return this; }
    send(msg) { globalThis.fakeHost.sent.push(JSON.stringify(msg)); return true; }
    script() { return Promise.resolve({ code: 0, stdout: "[]" }); } }`);
  return next(name, context);
} });
const { default: Pane } = await import("../main.js");
const { pick } = await import("../questions.js");

const golden = JSON.parse(await readFile(fileURLToPath(new URL("./wire.golden.json", import.meta.url)), "utf8"));

/** A pane on this computer, with its Link replaced. → the pane, its cx and what it sends. */
async function open() {
  const panes = [{ pane: "xt1", tab: "t1", mod: "acp-view" }], w = { links: [], sent: [], shared: {} };
  resetHost({ ...w, props: () => ({ id: "p", cwd: "/code/app", adoptTab: true }), panes: () => panes, focused: () => panes[0], agents: () => [], shared: (k) => w.shared[k], setShared: (k, v) => { w.shared[k] = v; },
    run: () => {}, exec: async () => ({ code: 0, stdout: "", stderr: "" }) });
  // The pane keeps its session id in localStorage; the shared fake has no removeItem, which a clear needs.
  const saved = new Map();
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => { saved.set(k, String(v)); }, removeItem: (k) => { saved.delete(k); } };
  const cx = fakeCx(), view = new Pane();
  cx.bind_keys = () => {};
  view.init({}, cx);
  await settle();
  const stored = (key) => (saved.has("acp-view:" + key) ? JSON.parse(saved.get("acp-view:" + key)) : null);
  return Object.assign(w, { view, cx, stored, store: (key, value) => saved.set("acp-view:" + key, JSON.stringify(value)), feed: async (frame) => { view.onEvent(frame, cx); await settle(); } });
}

const KINDS = ["prompt", "permit", "answer", "cancel", "mode", "config"];
const produced = []; // what the pane sent in the tests of this file

test("the pane, given the frames of the main flow, sends what that flow sent to the bridge", async () => {
  const flow = golden.main, w = await open(), { view } = w;
  const doing = {
    // after the frame of that kind (the nth of it), what the person does
    session: () => view.setConfig("model", "sonnet"),
    config_option_update: () => view.cycleMode(),
    current_mode_update: () => { view.input.set_value("Fix the bug"); view.submit(w.cx); },
    permission: (frame) => { if (frame.id === "700") view.permit(frame.id, frame.options.find((o) => o.kind === "allow_once").optionId); else view.cancel(); },
    question: () => { const q = view.transcript.pendingQuestion; pick(view.ask.picks, q.fields[0], q.fields[0].options[0].value); view.answerAsk("accept", w.cx); },
  };
  for (const frame of flow.views.v1) {
    await w.feed(frame);
    (doing[frame.t === "update" ? frame.update.sessionUpdate : frame.t] ?? (() => {}))(frame);
    await settle();
  }
  assert.deepEqual(w.sent, flow.sent.v1.map((m) => JSON.stringify(m)), "the pane's messages, in order, as the wire flow sent them");
  produced.push(...w.sent);
  assert.deepEqual(w.sent.map((s) => JSON.parse(s).t), ["config", "mode", "prompt", "permit", "answer", "cancel"]);
  assert.equal(view.working, 0);
  assert.equal(view.transcript.pendingPermission ?? null, null, "both permission cards are answered");
  assert.equal(view.transcript.pendingQuestion ?? null, null);
});

test("the pane, given the frames of the clear flow, sends its three messages and starts over at the clear", async () => {
  const flow = golden.clear, w = await open(), { view } = w;
  let sessions = 0;
  for (const frame of flow.views.v1) {
    await w.feed(frame);
    const kind = frame.t === "update" ? frame.update.sessionUpdate : frame.t;
    if (kind === "session" && ++sessions === 1) view.cycleMode();
    else if (kind === "current_mode_update") { view.input.set_value("hi"); view.submit(w.cx); }
    else if (kind === "user") assert.equal(w.stored("session"), "s1", "a message was sent: this session is the one to resume");
    else if (kind === "turn_end") { view.input.set_value("/clear"); view.submit(w.cx); }
    else if (kind === "cleared") {
      assert.equal(w.stored("session"), null, "after the clear the old session is not resumed");
      assert.deepEqual(view.transcript.items, [], "the transcript starts again");
    }
    await settle();
  }
  assert.deepEqual(w.sent, flow.sent.v1.map((m) => JSON.stringify(m)), "the pane's messages, in order, as the wire flow sent them");
  produced.push(...w.sent);
  assert.equal(view.transcript.session.sessionId, "s2");
  assert.equal(w.stored("session"), null, "the new session has no message yet");
  assert.deepEqual(view.transcript.items.map((it) => [it.kind, it.text]), [["agent", "early, from the new session" + "and now"]]);
  assert.equal(view.working, 0);
});

test("a pane that comes back after a clear: the session to resume is the new one only when it has a message", async () => {
  const w = await open();
  w.store("session", "s1");
  await w.feed(golden.clear.views.v2[0]); // cleared, a new session, no message yet
  assert.equal(w.stored("session"), null);
  assert.equal(w.view.transcript.session.sessionId, "s2");
  await w.feed(golden["clear-waiting-prompt"].views.v2[0]); // the same, and a message
  assert.equal(w.stored("session"), "s2");
  assert.deepEqual(w.view.transcript.items.map((it) => it.kind), ["user", "agent", "turn"]);
});

test("a pane that reconnects gets the history with both cards open, answers them as the cards flow did, and closes them", async () => {
  const flow = golden.cards, w = await open(), { view } = w;
  const [hello, ...rest] = flow.views["v1#2"];
  await w.feed(hello);
  assert.equal(view.transcript.pendingPermission.id, "930");
  assert.equal(view.transcript.pendingQuestion.id, "931");
  assert.equal(view.transcript.items.some((it) => it.kind === "user"), true, "the history is there");
  view.permit("930", view.transcript.pendingPermission.options.find((o) => o.kind === "allow_once").optionId);
  view.answerAsk("decline", w.cx);
  assert.deepEqual(w.sent, [flow.sent.v2[0], flow.sent["v1#2"][0]].map((m) => JSON.stringify(m)));
  produced.push(...w.sent);
  for (const frame of rest) await w.feed(frame);
  assert.equal(view.transcript.pendingPermission ?? null, null);
  assert.equal(view.transcript.pendingQuestion ?? null, null);
  assert.equal(view.working, 0);
  // A pane that connects when the permission is answered already: only the question is open.
  const late = await open();
  await late.feed(flow.views.v3[0]);
  assert.equal(late.view.transcript.pendingPermission ?? null, null);
  assert.equal(late.view.transcript.pendingQuestion.id, "931");
});

test("the other shapes the pane sends are those of the flows: a skipped question, a picture, and the key order of every kind", async () => {
  const w = await open(), { view } = w;
  const frames = golden.question.views.v1;
  for (const frame of frames.slice(0, frames.findIndex((f) => f.t === "question") + 1)) await w.feed(frame);
  view.answerAsk("decline", w.cx);
  view.attach(["/code/app/shot.png"]);
  view.input.set_value("with a picture");
  view.submit(w.cx);
  assert.deepEqual(w.sent, ['{"t":"answer","id":"920","action":"decline"}', '{"t":"prompt","text":"with a picture","images":["/code/app/shot.png"]}']);
  // Every message of those kinds in the flows has the keys, in the order, of one that the pane makes.
  produced.push(...w.sent);
  const made = new Set(produced.map((s) => Object.keys(JSON.parse(s)).join(",")));
  assert.deepEqual([...made].sort(), ["t", "t,configId,value", "t,id,action", "t,id,action,content", "t,id,optionId", "t,modeId", "t,text,images"].sort());
  const seen = new Set();
  for (const [name, flow] of Object.entries(golden)) {
    for (const m of Object.values(flow.sent ?? {}).flat()) {
      if (!KINDS.includes(m.t)) continue;
      seen.add(m.t);
      const keys = Object.keys(m).join(",");
      // The one message a flow makes that the pane never would: a permission answer without an option.
      if (name === "permission" && keys === "t,id") continue;
      assert.ok(made.has(keys), name + ": " + JSON.stringify(m));
    }
  }
  assert.deepEqual([...seen].sort(), [...KINDS].sort(), "every kind is in some flow");
});
