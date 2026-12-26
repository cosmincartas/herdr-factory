// The store with several copies of it, as when three mods show runs. `herdr` is a fake; so is the clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const host = (globalThis.fakeHerdr = {});
const NAMES = ["appHome", "exec", "home", "notify", "terminals", "watchFolder", "window"];
const source = NAMES.map((n) => `export const ${n} = (...a) => globalThis.fakeHerdr.${n}(...a);`).join("\n");
registerHooks({ resolve: (name, context, next) => (name === "herdr" ? { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true } : next(name, context)) });

const DIR = "/home/me/.local/state/herdr-factory/runs";
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(setImmediate); };
const RUN = { id: "a", created: 1, status: "running", space: "s1", issue: { ref: "A#1", title: "T" }, stages: [{ id: "prepare", state: "done" }, { id: "fix", state: "working" }] };

let copies = 0;
/** A clean store, a fake Herdr, and copy() for one mod's view that joined. */
function world(t) {
  delete globalThis[Symbol.for("herdr-factory.runs.v1")];
  const w = { now: 1e6, runs: [RUN], lists: 0, notes: [], terminals: [], reaped: [], watches: [], fail: null, hold: null };
  t.mock.method(Date, "now", () => w.now);
  Object.assign(host, {
    appHome: () => "/app", home: () => "/home/me", window: () => ({ visible: true }), terminals: () => w.terminals, notify: (n) => w.notes.push(n),
    exec: async (cmd, args) => {
      if (args[1] === "command -v node") return { code: 0, stdout: "/usr/bin/node\n", stderr: "" };
      if (cmd === "mkdir") return { code: 0, stdout: "", stderr: "" };
      if (args[1] === "reap") { w.reaped.push(args[2]); return { code: 0, stdout: "", stderr: "" }; }
      assert.deepEqual([cmd, ...args], ["/usr/bin/node", "/app/mods/runs/helper/runs.mjs", "list"]);
      w.lists++;
      const answer = JSON.stringify({ runs: w.runs });
      if (w.hold) await w.hold;
      return w.fail ? { code: 1, stdout: "", stderr: w.fail } : { code: 0, stdout: answer, stderr: "" };
    },
    watchFolder: (dir) => {
      let go; const watch = new Promise((r) => { go = r; });
      watch.cancel = () => go([]); w.watches.push({ dir, go });
      return watch;
    },
  });
  w.copy = async () => {
    const store = await import(`../run-store.js?copy=${++copies}`); // its own module, as in another mod
    const c = { store, redraws: 0, dead: false, timers: [] };
    const alive = () => { if (c.dead) throw new Error("this copy is gone"); };
    const cx = {
      notify: () => { alive(); c.redraws++; },
      sleep: async (ms) => { alive(); if (ms) await new Promise(() => {}); },
      spawn: (body) => { alive(); Promise.resolve().then(() => body(cx)).catch((e) => { if (!c.dead) throw e; }); },
      timer: { every: (ms, f) => { assert.equal(ms, 2000); c.timers.push(f); } },
    };
    c.tick = () => { if (!c.dead) for (const f of c.timers) f(cx); };
    store.join(cx);
    await settle();
    return c;
  };
  w.pass = async (ms, ...cs) => { for (let i = 0; i < ms; i += 2000) { w.now += 2000; for (const c of cs) c.tick(); await settle(); } };
  return w;
}
const blocked = (address) => ({ address, name: "worker-1", state: "live", status: "blocked", labels: { shepherd: "a" } });

test("store: one copy lists, all copies see the runs and redraw once per change", async (t) => {
  const w = world(t), a = await w.copy(), b = await w.copy(), c = await w.copy();
  assert.equal(w.lists, 1);
  for (const x of [a, b, c]) assert.deepEqual(x.store.runsNow(), [RUN]);
  const before = [a, b, c].map((x) => x.redraws);
  await w.pass(10000, a, b, c);
  assert.deepEqual([w.lists, w.watches.length], [1, 1]);
  w.watches[0].go([DIR + "/a/events.jsonl"]); w.runs = [{ ...RUN, status: "done" }];
  await settle();
  assert.equal(w.lists, 2);
  assert.equal(c.store.runsNow()[0].status, "done");
  assert.deepEqual([a, b, c].map((x, i) => x.redraws - before[i]), [1, 1, 1]);
});

test("store: agents' scratch files don't cause a list; a list without news no redraw", async (t) => {
  const w = world(t), a = await w.copy();
  w.watches.at(-1).go([DIR + "/a/agents/worker-1/report.md", DIR + "/a/criteria.md"]); await settle();
  assert.equal(w.lists, 1);
  const { redraws } = a;
  for (const path of [DIR, DIR + "/b", DIR + "/a/run.json", DIR + "/a/report.md"]) { w.watches.at(-1).go([path]); await settle(); }
  assert.deepEqual([w.lists, a.redraws], [5, redraws]);
  await w.pass(62000, a); // the watch may have been reclaimed
  assert.equal(w.lists, 6);
});

test("store: a blocked agent is announced once, by whichever copy leads", async (t) => {
  const w = world(t), a = await w.copy(), b = await w.copy();
  w.terminals = [blocked("t2")];
  await w.pass(10000, a, b);
  assert.deepEqual(w.notes.map((n) => n.action), [{ name: "terminal.peek", args: { terminal: "t2" } }]);
  a.dead = true; // reloaded or closed
  await w.pass(4000, b);
  assert.equal(w.lists, 1); // the lost leader may still come back
  w.terminals = [blocked("t2"), blocked("t3")];
  await w.pass(4000, b);
  assert.deepEqual([w.lists, w.notes.length, w.notes[1].action.args.terminal], [2, 2, "t3"]);
  const again = await w.copy(); // the reloaded copy follows
  await w.pass(10000, again, b);
  assert.deepEqual([w.lists, w.notes.length], [2, 2]);
});

test("store: a leader that was only slow gives way, and its late list doesn't count", async (t) => {
  const w = world(t), a = await w.copy(), b = await w.copy();
  let release; w.hold = new Promise((r) => { release = r; });
  a.store.refresh(); await w.pass(2000, a); // a's list hangs, holding the old runs
  w.hold = null; w.runs = [{ ...RUN, status: "done" }];
  await w.pass(8000, b);
  assert.equal(b.store.runsNow()[0].status, "done");
  release(); await w.pass(4000, a, b);
  assert.equal(b.store.runsNow()[0].status, "done");
  const lists = w.lists;
  w.watches[0].go([DIR + "/a/run.json"]); await settle(); // a's old watch
  assert.equal(w.lists, lists);
});

test("store: copies that come and go leave no growing pile of waiters", async (t) => {
  const w = world(t), a = await w.copy(), s = globalThis[Symbol.for("herdr-factory.runs.v1")];
  for (let i = 0; i < 120; i++) { (await w.copy()).dead = true; if (i % 10 === 0) await w.pass(2000, a); }
  await w.pass(2000, a);
  assert.ok(s.waiters.length <= 51, `${s.waiters.length} waiters`);
  await w.pass(60000, a);
  assert.equal(s.waiters.length, 1);
});

test("store: a failed list keeps the runs and says why; the next one clears it", async (t) => {
  const w = world(t), a = await w.copy();
  w.fail = "runs.mjs broke"; a.store.refresh(); await w.pass(2000, a);
  assert.deepEqual([a.store.runsError(), a.store.runsNow().length], ["runs.mjs broke", 1]);
  w.fail = null; a.store.refresh(); await w.pass(2000, a);
  assert.equal(a.store.runsError(), "");
});

test("store: a selected stage shows in every copy until it is given up", async (t) => {
  const w = world(t), a = await w.copy(), b = await w.copy(), { redraws } = b;
  assert.equal(b.store.selectedStage(RUN), "fix");
  a.store.selectStage("a", "prepare"); await settle();
  assert.deepEqual([b.store.selectedStage(RUN), b.redraws], ["prepare", redraws + 1]);
  a.store.selectStage("a", "gone");
  assert.equal(b.store.selectedStage(RUN), "fix");
  a.store.selectStage("a", null);
  assert.equal(b.store.selectedStage(RUN), "fix");
});

const lead = (more) => ({ address: "t7", state: "live", status: "idle", labels: { "factory.run": "a" }, ...more });

test("store: the helper is asked once to end the orchestrator of a run that is over, 10 s later and only while no viewer shows it", async (t) => {
  const w = world(t);
  w.runs = [{ ...RUN, status: "done", ended: w.now }];
  w.terminals = [lead(), { address: "t8", state: "live", labels: { "factory.view": "a" } }];
  const a = await w.copy(), b = await w.copy();
  await w.pass(20000, a, b);
  assert.deepEqual(w.reaped, []);
  w.terminals = [lead()]; await w.pass(10000, a, b);
  assert.deepEqual(w.reaped, ["a"]);
  await w.pass(30000, a, b); // it is still there: once more
  assert.equal(w.reaped.length, 2);
});

test("store: a run whose orchestrator ended without finishing shows as failed", async (t) => {
  const w = world(t);
  w.runs = [{ ...RUN, terminal: "t7" }];
  w.terminals = [lead()];
  const a = await w.copy();
  assert.equal(a.store.runsNow()[0].status, "running");
  w.terminals = [{ address: "t1", state: "live" }];
  assert.deepEqual([a.store.runsNow()[0].status, a.store.runsNow()[0].text], ["failed", "The orchestrator's terminal ended before the run did"]);
});
