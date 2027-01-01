// A reload of the mod with a session open: the real pane (main.ts) with its real Link (link.ts), and a fake host, writes
// the same keys of localStorage and shared(…), with the same values at the same times, and reconnects to the same bridge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, calls, click, fakeCx, host, resetHost, settle } from "../../../shared/testing/fakes.ts";

const { default: Pane } = await import("../main.ts");

/** A socket of the Link: its frames are those the test pushes. */
function socket() {
  const frames = [];
  let waiting = null;
  return {
    read: () => (frames.length ? Promise.resolve(frames.shift()) : new Promise((go) => { waiting = go; })),
    write: () => Promise.resolve(),
    close: () => Promise.resolve(),
    push(frame) {
      const text = JSON.stringify(frame);
      if (waiting) { waiting(text); waiting = null; } else frames.push(text);
    },
  };
}

/** A pane on this computer, in a tab of its own, and what it writes. */
function world() {
  const panes = [{ pane: "xt1", tab: "t1", mod: "acp-view" }], files = new Map(), shared = {}, trace = [], sockets = [];
  resetHost({
    props: () => ({ id: "p", cwd: "/code/app", adoptTab: true }), panes: () => panes, focused: () => panes[0], agents: () => [],
    shared: (key) => shared[key],
    setShared: (key, value) => { shared[key] = value; trace.push(["setShared", key, JSON.stringify(value)]); },
    exec: async (_command, args) => ({ code: 0, stdout: args.some((a) => a.includes("command -v node")) ? "/bin/node\n" : "", stderr: "" }),
    // The bridge starts: it writes its info file.
    hc: async (args) => {
      files.set(args[args.indexOf("--info") + 1], JSON.stringify({ pid: 1, port: 5, token: "t" }));
      return { code: 0, stdout: JSON.stringify({ address: "t9" }), stderr: "" };
    },
    readTextFile: async (path) => files.get(path) ?? null,
    connect: async () => { const ws = socket(); sockets.push(ws); return ws; },
  });
  const storage = globalThis.localStorage, { setItem, removeItem } = storage;
  storage.setItem = (key, value) => { trace.push(["set", key, String(value)]); setItem(key, value); };
  storage.removeItem = (key) => { trace.push(["remove", key]); removeItem(key); };

  const open = async () => {
    const cx = fakeCx(), view = new Pane();
    cx.bind_keys = () => {};
    view.init({}, cx);
    await settle();
    const ws = sockets.at(-1);
    return { view, cx, feed: async (frame) => { ws.push(frame); await settle(); } };
  };
  /** What was written since the last call. */
  const wrote = () => trace.splice(0);
  return { open, wrote, sockets };
}

const hello = (history) => ({ t: "hello", history, working: 0, terminal: "t9", cwd: "/code/app" });
const session = { t: "session", sessionId: "s-1", cwd: "/code/app", agent: {}, modes: null, models: null, configOptions: [] };
const user = { t: "user", text: "first", images: [] };
const urls = () => calls.connect.map((c) => (Array.isArray(c) ? c[0] : c));

test("after a reload the pane finds the same bridge and session, and writes what it wrote before", async () => {
  const w = world();
  const first = await w.open();

  const opened = w.wrote();
  const viewId = JSON.parse(opened.find(([, key]) => key === "acp-view:view-id")?.[2] ?? "null");
  const info = JSON.parse(opened.find(([, key]) => key === "acp-view:bridge-info")?.[2] ?? "null");
  assert.match(viewId, /^[0-9a-z]+-[0-9a-z]+$/);
  assert.match(info, /^\/home\/me\/\.local\/state\/herdr-acp-view\/[0-9a-z]+-[0-9a-z]+\.json$/);
  assert.deepEqual(opened, [
    ["set", "acp-view:cwd", '"/code/app"'],
    ["set", "acp-view:tab", '"t1"'],
    ["setShared", "acp-view.tabs", '{"t1":"p"}'],
    ["set", "acp-view:view-id", JSON.stringify(viewId)],
    ["set", "acp-view:bridge-terminal", '"t9"'],
    ["set", "acp-view:bridge-info", JSON.stringify(info)],
  ]);
  assert.equal(calls.hc.length, 1);
  assert.deepEqual(urls(), [`ws://127.0.0.1:5/?token=t&view=${viewId}`]);

  await first.feed(hello([]));
  await first.feed(session);
  assert.deepEqual(w.wrote(), [], "a session without a message isn't one to resume");
  await first.feed(user);
  assert.deepEqual(w.wrote(), [["set", "acp-view:session", '"s-1"']]);
  first.view.setConfig("model", "sonnet");
  assert.deepEqual(w.wrote(), [["set", "acp-view:config", '{"model":"sonnet"}']]);

  // The reload: the same storage, and the first pane isn't closed.
  const again = await w.open();
  assert.deepEqual(w.wrote(), [
    ["set", "acp-view:cwd", '"/code/app"'],
    ["setShared", "acp-view.tabs", '{"t1":"p"}'],
  ]);
  assert.equal(calls.hc.length, 1, "no second bridge");
  assert.deepEqual(urls(), [urls()[0], urls()[0]]);
  assert.equal(again.view.link.info, info);
  assert.equal(again.view.link.resumeOf(), "s-1");

  await again.feed(hello([session, user]));
  assert.deepEqual(w.wrote(), []);
  assert.deepEqual([again.view.link.state, again.view.tab, again.view.cwd], ["live", "t1", "/code/app"]);
  assert.deepEqual(again.view.transcript.items.filter((it) => it.kind === "user").map((it) => it.text), ["first"]);

  click(byId(again.view.render(again.cx), "chip-prose"), "chip-prose", again.cx);
  assert.deepEqual(w.wrote(), [["setShared", "acp-view.prose", "16"]]);
  await again.feed({ t: "cleared" });
  assert.deepEqual(w.wrote(), [["remove", "acp-view:session"]]);
});
