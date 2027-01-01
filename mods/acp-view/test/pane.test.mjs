// The pane in main.ts: on which machine its session runs, and what it says about it. Its Link is replaced.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { byId, fakeCx, host, resetHost, says, settle } from "../../../shared/testing/fakes.ts";

// The pane gets the fake Link (fake-link.mjs) in place of link.ts.
registerHooks({ resolve: (name, context, next) => (name === "./link.ts" && context.parentURL?.endsWith("/acp-view/main.ts")
  ? { url: new URL("./fake-link.mjs", import.meta.url).href, shortCircuit: true } : next(name, context)) });
const { default: Pane } = await import("../main.ts");

const pane = (tab, more) => ({ pane: "x" + tab, tab, mod: "acp-view", ...more });
/** A pane with these props, in a window with these panes. → its Link's options, and what the window did. */
async function open(props, panes, more = {}) {
  const w = { links: [], scripts: [], ran: [], shared: {}, execs: [] };
  resetHost({ ...w, quietSet: true, props: () => props, panes: () => panes, focused: () => panes[0], agents: () => [], shared: (k) => w.shared[k], setShared: (k, v) => { w.shared[k] = v; },
    run: (...a) => { w.ran.push(a); }, exec: async (...a) => { w.execs.push(a); return { code: 0, stdout: "t3.json\n", stderr: "" }; }, ...more });
  const cx = fakeCx(), view = new Pane();
  cx.bind_keys = () => {};
  view.init({}, cx);
  await settle();
  return Object.assign(w, { view, cx, link: w.links[0], draw: () => view.render(cx) });
}
const hello = (w, more) => { w.view.onEvent({ t: "hello", history: [], working: 0, terminal: "t5", cwd: "/home/j", ...more }, w.cx); return settle(); };

test("a new tab in a space of jarvis: the session is there, in the folder there", async () => {
  const w = await open({ id: "p", cwd: "/code/app", machine: "jarvis", adoptTab: true }, [pane("jarvis/t1")]);
  const { machine, cwd, tab, pane: id } = w.link.o;
  assert.deepEqual([machine, cwd, tab, id], ["jarvis", "/code/app", "jarvis/t1", "p"]);
  await hello(w);
  assert.equal(w.view.terminal, "jarvis/t5");
  assert.match(says(byId(w.draw(), "header")), /jarvis:\/code\/app/);
  w.view.sessions.lookUpTerminal("session", w.cx); await settle();
  assert.equal(w.execs.at(-1)[2].on, "jarvis");
  w.view.sessions.togglePicker(w.cx); await settle();
  assert.deepEqual(w.scripts, [["sessions.mjs", ["/code/app", "40"]]]);
});

test("a list of sessions that can't be had says what was thrown, never \"undefined\"", async () => {
  const w = await open({ id: "p", cwd: "/code/app", adoptTab: true }, [pane("t1")]);
  await hello(w);
  for (const [thrown, said] of [[new Error("boom"), "Error: boom"], ["no node", "no node"], [undefined, "failed"], [null, "failed"], [Object.create(null), "failed"]]) {
    w.link.script = () => Promise.reject(thrown);
    w.view.sessions.togglePicker(w.cx); await settle();
    assert.equal(says(byId(w.draw(), "sessions")).split("\n").at(-1), said);
    w.view.sessions.togglePicker(w.cx);
  }
});

test("without a folder it is the home folder there, once the bridge says which", async () => {
  const w = await open({ id: "p", cwd: null, machine: "jarvis", adoptTab: true }, [pane("jarvis/t1")]);
  assert.equal(w.link.o.cwd, null);
  w.draw();
  await hello(w);
  assert.equal(w.view.cwd, "/home/j");
});

test("the same pane in Herdr on jarvis itself: the machine is this computer there", async () => {
  const split = await open({ id: "p", cwd: "/code/app", machine: "jarvis", tab: "jarvis/t1" }, [pane("t1")]);
  assert.deepEqual([split.link.o.machine, split.link.o.tab], [null, "t1"]);
  const tab = await open({ id: "p", cwd: "/code/app", machine: "jarvis", adoptTab: true }, [pane("t1")]);
  assert.deepEqual([tab.link.o.machine, tab.link.o.tab], [null, "t1"]);
});

test("a pane on this computer is as it was", async () => {
  const w = await open({ id: "p", cwd: "/home/me/app", adoptTab: true }, [pane("t1")]);
  assert.deepEqual([w.link.o.machine, w.link.o.cwd], [null, "/home/me/app"]);
  await hello(w);
  assert.equal(w.view.terminal, "t5");
  assert.match(says(byId(w.draw(), "header")), /~\/app/);
});

test("ctrl-shift-a in a space of jarvis splits there", async () => {
  const w = await open({ overlay: "o1" }, [{ pane: "a", tab: "jarvis/t1", space: "jarvis/s1", cwd: "/code/app", terminal: "jarvis/t2" }], { spaces: () => [{ id: "jarvis/s1", machine: "jarvis", tabs: [] }] });
  const [name, { props, pane: from }] = w.ran[0];
  assert.deepEqual([name, from, props.cwd, props.machine, props.tab], ["pane.split", "a", "/code/app", "jarvis", "jarvis/t1"]);
});

test("why the pane can't connect is there in full", async () => {
  const w = await open({ id: "p", cwd: "/code/app", machine: "jarvis", adoptTab: true }, [pane("jarvis/t1")]);
  assert.equal(byId(w.draw(), "why"), null);
  const why = "Can't connect to Claude on jarvis: them@jarvis: Permission denied (publickey).";
  Object.assign(w.link, { state: "error", error: why });
  assert.equal(says(byId(w.draw(), "why")), why);
  assert.equal(byId(w.draw(), "chip-retry"), null, "it tries by itself");
  w.link.refused = true;
  assert.ok(byId(w.draw(), "chip-retry"));
});

test("a session that started late, with its message behind it, is the one the next start resumes", async () => {
  const w = await open({ id: "p", cwd: "/code/app", adoptTab: true }, [pane("t1")]);
  await hello(w, { history: [{ t: "error", text: "Could not start Claude" }] });
  for (const ev of [{ t: "session", sessionId: "s-1", cwd: "/code/app", agent: {}, modes: null, models: null, configOptions: [] }, { t: "user", text: "first", images: [] }]) w.view.onEvent(ev, w.cx);
  assert.equal(w.view.store.get("session"), "s-1");
});

test("a path in the session's folder is relative, one below the home folder starts with ~, any other stays whole", async () => {
  const { shortPath } = await import("../views/ui.ts");
  resetHost();
  assert.deepEqual(["/code/app/a.js", "/home/me/a.js", "/home/me", "/home/me2/a.js", undefined].map((p) => shortPath(p, "/code/app")),
    ["a.js", "~/a.js", "~", "/home/me2/a.js", ""]);
});
