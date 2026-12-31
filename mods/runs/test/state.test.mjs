// What the views derive from the runs, the spaces and the terminals.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as state from "../../../shared/runs/state.ts";
import { asking, bars, canHandOver, currentStage, goTo, helpersFolded, placeOf, refOf, runOf, titleOf, toTell, word } from "../../../shared/runs/state.ts";

const NOW = 1e9;
const run = (id, more = {}) => ({
  id, created: 1, status: "running", text: null, space: "s1", worktree: "/w/shop", terminal: "lead-" + id,
  issue: { ref: "Acme/Shop#7", title: "Checkout fails" }, goal: null, adopted: false,
  stages: [{ id: "prepare", state: "done" }, { id: "fix", state: "working" }, { id: "review", state: "waiting" }, { id: "deliver", state: "waiting" }], ...more,
});
const space = (id, folder = "/elsewhere", more = {}) => ({ id, folder, machine: null, ...more });
const lead = (id, status = "working") => ({ address: "lead-" + id, state: "live", status, labels: { "factory.run": id } });
const agent = (address, id, status = "blocked", more = {}) => ({ address, name: "worker " + address, state: "live", status, labels: { shepherd: id }, ...more });

test("runOf: the space the run was launched in", () => {
  const s1 = space("s1"), s2 = space("s2", "/w/shop"), r = run("a");
  assert.equal(runOf(s1, [r], [s1, s2]), r);
  assert.equal(runOf(s2, [r], [s1, s2]), null); // its own space is still open
  assert.equal(runOf(s1, null, [s1]), null); // not loaded yet
  assert.equal(runOf(s1, [], [s1]), null);
});

test("runOf: once that space is closed, a local space in the worktree", () => {
  const at = (folder, more) => { const s = space("s2", folder, more); return runOf(s, [run("a", more?.run)], [s])?.id ?? null; };
  assert.equal(at("/w/shop"), "a");
  assert.equal(at("/w/shop/"), "a");
  assert.equal(at("/w/shop/src/app"), "a");
  assert.equal(at("/w/shopping"), null);
  assert.equal(at("/w"), null);
  assert.equal(at(""), null);
  assert.equal(at("/w/shop", { machine: "vps" }), null);
  assert.equal(at("/w/shop", { run: { space: null } }), "a"); // the launch didn't say which space
  assert.equal(at("/w/shop", { run: { worktree: undefined } }), null);
});

test("runOf: the newest run wins; a stopped one that was handed over is a plain space again", () => {
  const s1 = space("s1"), runs = [run("old", { created: 1 }), run("new", { created: 9 }), run("mid", { created: 5 })];
  assert.equal(runOf(s1, runs, [s1]).id, "new");
  assert.equal(runOf(s1, [run("a", { adopted: true, status: "stopped" })], [s1]), null);
  assert.equal(runOf(s1, [run("a", { adopted: true, status: "running" })], [s1]).id, "a");
  assert.equal(runOf(s1, [run("a", { status: "stopped" })], [s1]).id, "a");
});

test("runOf: after a handed-over run was stopped, nothing that ran there before comes back", () => {
  const s1 = space("s1", "/w/shop"), old = [run("issue", { created: 1, status: "done" }), run("goal", { created: 2, adopted: true, status: "done" })];
  const last = (more) => runOf(s1, [...old, run("last", { created: 3, adopted: true, ...more })], [s1])?.id ?? null;
  assert.deepEqual([last({ status: "stopped" }), last({ status: "done" })], [null, "last"]);
  assert.equal(last({ status: "stopped", space: "closed" }), null); // attached by its worktree
  assert.equal(runOf(s1, [...old, run("last", { created: 3, adopted: true, status: "stopped" }), run("next", { created: 4 })], [s1]).id, "next");
});

test("canHandOver: a space of this computer without a run that is going, once the runs are known", () => {
  const s1 = space("s1"), can = (more, s = s1) => canHandOver(s, [run("a", more)], [s]);
  assert.deepEqual(["running", "needs-you", "done", "failed", "stopped"].map((status) => can({ status })), [false, false, true, true, true]);
  assert.equal(can({ status: "stopped", adopted: true }), true);
  assert.equal(canHandOver(s1, [], [s1]), true);
  assert.deepEqual([canHandOver(s1, null, [s1]), canHandOver(space("s1", "/x", { machine: "vps" }), [], []), canHandOver(undefined, [], [])], [false, false, false]);
});

test("placeOf: the first terminal's live folder, else where the space was made", () => {
  const s = { folder: "/made", tabs: [{ id: "t1" }] };
  assert.equal(placeOf(s, [{ tab: "other", cwd: "/no" }, { tab: "t1", cwd: "/now" }]), "/now");
  assert.deepEqual([placeOf(s, []), placeOf({ folder: "" }, [])], ["/made", null]);
});

test("goTo: the space it was launched in, else one in its worktree, else the worktree as a new space", () => {
  const r = run("a"), select = (id) => ({ name: "space.select", args: { id } });
  assert.deepEqual(goTo(r, [space("s2", "/w/shop"), space("s1")]), select("s1"));
  assert.deepEqual(goTo(r, [space("s2", "/w/shop/src")]), select("s2"));
  assert.deepEqual(goTo(r, [space("s2", "/w/shop", { machine: "vps" }), space("s3")]), { name: "space.new", args: { folder: "/w/shop", machine: "" } });
  assert.equal(goTo({ ...r, gone: true }, []), null);
  assert.deepEqual(goTo({ ...r, gone: true }, [space("s1")]), select("s1"));
});

test("titleOf and refOf: the issue, else the goal's first line", () => {
  assert.deepEqual([titleOf(run("a")), refOf(run("a"))], ["Checkout fails", "Acme/Shop#7"]);
  const goal = run("a", { issue: null, goal: "\nAdd a dark mode\nwith a switch" });
  assert.deepEqual([titleOf(goal), refOf(goal)], ["Add a dark mode", "Goal"]);
});

test("word: the stage, or what the run needs", () => {
  const w = (more, ts = [lead("a")]) => word(run("a", more), ts, NOW);
  assert.equal(w({}), "fix");
  assert.equal(w({ status: "needs-you" }), "asks you");
  assert.equal(w({}, [lead("a"), agent("t2", "a")]), "asks you");
  assert.equal(w({}, []), "failed"); // its orchestrator is gone
  assert.equal(w({ status: "failed" }), "failed");
  assert.equal(w({ status: "stopped" }), "stopped");
  assert.equal(w({ status: "done" }), "ready to push");
  assert.equal(w({ status: "done", stages: [{ id: "prepare", state: "done" }, { id: "report", state: "done" }] }), "done"); // investigate
});

test("condition: a run at an approval gate names it and gives its review, until it is answered", () => {
  const gate = { status: "needs-you", text: "Specs waits for your approval", asked: NOW, answered: null, review: { id: "specs-1" }, options: [] };
  const at = (more, ...ts) => state.condition(run("a", { ...gate, ...more }), ts.length ? ts : [lead("a")], NOW);
  assert.deepEqual(at(), { kind: "needs", text: "Specs waits for your approval", terminal: "lead-a", review: "specs-1" });
  assert.equal("review" in at({ answered: { delivered: false, at: NOW } }), false);
  assert.equal("review" in at({ answered: { delivered: true, at: NOW } }), false);
  assert.equal("review" in at({ review: null }), false);
});

test("gatesText: what a start dialog says about a runbook's gates", () => {
  const gates = (...on) => ({ gates: [{ title: "Specs", on: on[0] }, { title: "Implementation plan", on: on[1] }] });
  assert.equal(state.gatesText(gates(true, true)), "Stops for your approval at: Specs, Implementation plan.");
  assert.equal(state.gatesText(gates(false, true)), "Stops for your approval at: Implementation plan.");
  assert.equal(state.gatesText(gates(false, false)), "No approval gate is on.");
  assert.equal(state.gatesText({ ...gates(null, null), gatesError: "gates.json can't be used" }), "gates.json can't be used");
  for (const none of [{ gates: [] }, {}, undefined]) assert.equal(state.gatesText(none), "");
});

test("currentStage: the one being worked on, else the last that started, else the first", () => {
  const at = (...states) => currentStage({ stages: states.map((state, i) => ({ id: "s" + i, state })) })?.id;
  assert.equal(at("done", "working", "waiting"), "s1");
  assert.equal(at("done", "skipped", "waiting"), "s1");
  assert.equal(at("waiting", "waiting"), "s0");
  assert.equal(at("done", "done"), "s1");
});

test("bars: one per stage; an unfinished stage takes the run's state", () => {
  const stages = [{ id: "a", state: "done" }, { id: "b", state: "skipped" }, { id: "c", state: "failed" }, { id: "d", state: "working" }, { id: "e", state: "waiting" }];
  const states = (kind) => bars({ stages }, kind).map((b) => b.state);
  assert.deepEqual(bars({ stages }).map((b) => b.id), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(states(), ["done", "skipped", "failed", "working", "waiting"]);
  assert.deepEqual(states("needs"), ["done", "skipped", "failed", "needs", "waiting"]);
  assert.deepEqual(states("stopped")[3], "stopped");
});

test("asking: spaces whose run waits for the person", () => {
  const all = [space("s1"), space("s2"), space("s3"), space("s4", "/w/shop")];
  const runs = [run("a", { status: "needs-you" }), run("b", { space: "s2" }), run("c", { space: "s3" })];
  const ts = [lead("a"), lead("b"), lead("c"), agent("t9", "c")];
  assert.equal(asking(all, runs, ts, NOW), 2);
  assert.equal(asking([all[1]], runs, ts, NOW, all), 0);
  assert.equal(asking([all[3]], runs, ts, NOW, all), 0); // s1 is open, only not in this group
  assert.equal(asking(all, [], ts, NOW), 0);
});

test("toTell: one note each time an agent blocks", () => {
  const runs = [run("a")];
  const step = (told, ...ts) => toTell(runs, ts, told);
  const first = step({}, lead("a", "blocked"), agent("t2", "a"), agent("t3", "a", "working"));
  assert.deepEqual(first.notes, [{ title: "worker t2 needs you", body: "Acme/Shop#7: Checkout fails", level: "warning", action: { name: "terminal.peek", args: { terminal: "t2" } } }]);
  assert.deepEqual(first.told, { t2: "a" });
  const still = step(first.told, agent("t2", "a"));
  assert.deepEqual([still.notes, still.told], [[], { t2: "a" }]);
  const second = step(still.told, agent("t2", "a"), agent("t3", "a"));
  assert.deepEqual(second.notes.map((n) => n.action.args.terminal), ["t3"]);
  const on = step(second.told, agent("t2", "a", "working"), agent("t3", "a", "blocked", { state: "finished" }));
  assert.deepEqual([on.notes, on.told], [[], {}]);
  assert.equal(step(on.told, agent("t2", "a")).notes.length, 1);
});

test("toTell: only agents of runs that are going; a pause of the run doesn't repeat a note", () => {
  const told = (status, before = {}) => toTell([run("a", { status })], [agent("t2", "a"), agent("t8", "other")], before);
  assert.equal(told("needs-you").notes.length, 1);
  for (const status of ["done", "failed", "stopped"]) assert.deepEqual(told(status), { notes: [], told: {} });
  const paused = told("done", { t2: "a" });
  assert.deepEqual(told("running", paused.told).notes, []);
});

test("helpersFolded: a blocked helper shows, then the person's choice, then the layout, then the shown space", () => {
  const f = (o) => helpersFolded({ option: "show", active: false, forced: false, ...o });
  assert.equal(f({ choice: true, option: "folded", forced: true }), false);
  assert.equal(f({ choice: true, active: true }), true);
  assert.equal(f({ choice: false, option: "folded" }), false);
  assert.equal(f({ active: true }), false);
  assert.equal(f({ active: false }), true);
  assert.equal(f({ option: "folded", active: true }), true);
  assert.equal(f({ option: undefined, active: true }), false); // a layout without the option
});

const LEAD = { address: "t7", state: "live", status: "idle", labels: { "factory.run": "a" } };
const VIEWER = { address: "t8", state: "live", labels: { "factory.view": "a", "herdr.space": "s" } };
const OTHER = { address: "t1", state: "live", labels: {} };
const OVER = { id: "a", status: "done", ended: 1000, created: 0, terminal: "t7", stages: [] };

test("settled: a going run whose orchestrator is known not to live has failed; anything unsure is left alone", () => {
  const going = { ...OVER, status: "running", ended: null }, asks = { ...going, status: "needs-you", options: ["A"] };
  const status = (run, terminals, now = 1e6) => state.settled([run], terminals, now)[0].status;
  for (const run of [going, asks]) assert.equal(status(run, [OTHER]), "failed");
  assert.equal(status(going, [{ ...LEAD, state: "finished" }, OTHER]), "failed");
  assert.equal(status(going, [LEAD]), "running");
  assert.equal(status(going, [{ ...OTHER, address: "t7" }]), "running");
  assert.equal(status(going, [OTHER], 30e3), "running"); // starting
  assert.equal(status(going, [{ ...LEAD, state: "finished" }, OTHER], 30e3), "failed"); // listed as ended: no wait
  assert.equal(status({ ...going, terminal: null }, [OTHER]), "running");
  const remote = { ...OTHER, address: "vps/t7", labels: { "factory.run": "a" } };
  assert.equal(status(going, []), "running"); // Herdr knows no terminal of this computer: it can't tell
  assert.equal(status(going, [remote]), "running");
  assert.equal(status(going, [remote, OTHER]), "failed"); // another computer's says nothing
  assert.equal(status(OVER, [OTHER]), "done");
  assert.equal(state.settled(null, [OTHER], 0), null);
  const space = { id: "s", folder: "/w", machine: null }, run = { ...going, space: "s" };
  assert.equal(state.canHandOver(space, state.settled([run], [OTHER], 1e6), [space]), true);
});

test("toEnd: the hidden, idle orchestrator of a run that is over for 10 s, and nothing else", () => {
  const to = (terminals, run = OVER, now = 12e3) => state.toEnd([run], terminals, now);
  for (const status of ["done", "failed", "stopped"]) assert.deepEqual(to([LEAD], { ...OVER, status }), ["a"]);
  assert.deepEqual(to([LEAD, { ...VIEWER, state: "finished" }]), ["a"]);
  assert.deepEqual(to([LEAD, VIEWER]), []);
  assert.deepEqual(to([LEAD], OVER, 10e3), []);
  assert.deepEqual(to([LEAD], { ...OVER, status: "running", ended: null }), []);
  assert.deepEqual(to([LEAD], { ...OVER, status: "needs-you", ended: null }), []);
  assert.deepEqual(to([{ ...LEAD, status: "working" }]), []);
  assert.deepEqual(to([{ ...LEAD, labels: { "factory.run": "a", "herdr.space": "s" } }]), []); // in a pane of its own
  assert.deepEqual(to([{ ...LEAD, labels: {} }]), []);
});

test("viewed: each viewer and the orchestrator it shows", () => {
  assert.deepEqual([...state.viewed([LEAD, VIEWER, OTHER])], [["t8", "t7"]]);
  assert.deepEqual([...state.viewed([{ ...LEAD, state: "finished" }, VIEWER])], []);
});

test("another machine's run: its labels, spaces and terminals are only that machine's", () => {
  const far = state.runFrom("jarvis", run("a", { machine: null, terminal: "t7" })), here = run("a", { terminal: "t7" });
  assert.deepEqual([far.id, far.machine, far.space, far.terminal, state.machineOf(far.id), state.bareOf(far.id)], ["jarvis/a", "jarvis", "jarvis/s1", "jarvis/t7", "jarvis", "a"]);
  assert.equal(state.runFrom("jarvis", run("a", { space: null })).space, null);
  const ts = [{ ...lead("a"), address: "t7" }, { ...lead("a", "blocked"), address: "jarvis/t7" }, agent("t2", "a", "working"), agent("jarvis/t2", "a", "working")];
  assert.deepEqual([far, here].map((r) => state.orchestratorOf(r, ts).address), ["jarvis/t7", "t7"]);
  assert.deepEqual([far, here].map((r) => state.agentsOf(r, ts).map((t) => t.address)), [["jarvis/t2"], ["t2"]]);
  assert.deepEqual([far, here].map((r) => state.condition(r, ts, NOW).kind), ["needs", "working"]);

  const s1 = space("s1"), j1 = space("jarvis/s1", "/x", { machine: "jarvis" }), j2 = space("jarvis/s2", "/w/shop", { machine: "jarvis" }), s2 = space("s2", "/w/shop");
  assert.deepEqual([runOf(s1, [far, here], [s1, j1]), runOf(j1, [far, here], [s1, j1])], [here, far]);
  const unplaced = { ...far, space: null }; // a start from another machine doesn't know the space
  assert.deepEqual([runOf(j2, [unplaced], [s2, j2]), runOf(s2, [unplaced], [s2, j2])], [unplaced, null]);
  assert.deepEqual(goTo(unplaced, [s2]), { name: "space.new", args: { folder: "/w/shop", machine: "jarvis" } });
  assert.deepEqual(goTo(unplaced, [s2, j2]), { name: "space.select", args: { id: "jarvis/s2" } });
  assert.equal(canHandOver(j2, [], [j2]), false);

  const viewer = (address) => ({ address, state: "live", labels: { "factory.view": "a" } });
  assert.deepEqual([...state.viewed([...ts, viewer("t8"), viewer("jarvis/t8")])], [["t8", "t7"], ["jarvis/t8", "jarvis/t7"]]);
});

test("another machine's run: only that machine's terminals tell whether it ended", () => {
  const far = state.runFrom("jarvis", run("a", { terminal: "t7" })), status = (...ts) => state.settled([far], ts, NOW)[0].status;
  assert.equal(status({ address: "t1", state: "live", labels: {} }), "running");
  assert.equal(status({ address: "jarvis/t1", state: "live", labels: {} }), "failed");
  const over = { ...far, status: "done", ended: 0 }, idle = { address: "jarvis/t7", state: "live", status: "idle", labels: { "factory.run": "a" } };
  assert.deepEqual(state.toEnd([over], [idle], NOW), ["jarvis/a"]);
  assert.deepEqual(state.toEnd([over], [idle, { address: "jarvis/t8", state: "live", labels: { "factory.view": "a" } }], NOW), []);
});

test("condition: a going run of a machine that can't be reached says what was last seen; one that is over stays as it was", () => {
  const away = (more) => ({ ...state.runFrom("jarvis", run("a", more)), away: NOW - 180e3 });
  assert.deepEqual(state.condition(away(), [], NOW), { kind: "away", text: "Can't reach jarvis. Last seen 3 min ago, in fix. The run may still be going." });
  assert.equal(state.condition(away({ status: "needs-you", text: "Which?" }), [], NOW).kind, "away");
  assert.equal(state.condition(away({ status: "done" }), [], NOW).kind, "done");
  assert.deepEqual([word(away(), [], NOW), goTo(away(), []), state.settled([away()], [{ address: "jarvis/t1", labels: {} }], NOW)[0].status], ["not reached", null, "running"]);
});
