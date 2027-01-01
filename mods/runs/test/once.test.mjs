// Each thing once: the strip and the Run tab together say a run's title, its state and Stop one time. Both layouts
// (the strip above the terminals, and the Run tab alone), each state, and the Run tab's order, folds and full texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, resetHost, says, settle } from "../../../shared/testing/fakes.ts";

const { default: Runs } = await import("../main.ts");
const { showing } = await import("../logic/layout.ts");
const STORE = Symbol.for("herdr-factory.runs.v1");

const STAGES = [
  { id: "prepare", state: "done", started: 1, ended: 2, text: "Ready to go" },
  { id: "fix", state: "working", started: 2, ended: null, text: "Fixing it" },
  { id: "deliver", state: "waiting", started: null, ended: null, text: null },
];
const NOW = Date.now();
const RUN = {
  id: "a", dir: "/runs/a", created: NOW - 60e3, status: "running", text: null, space: "s1", worktree: "/w/a", terminal: "t1", runbookTitle: "Fix a bug", reportAt: null, events: [],
  branch: "feat/x", startedFrom: "origin/main", issue: { ref: "Acme/Shop#7", title: "Checkout fails", url: "https://example.com/7" }, stages: STAGES,
};
const GATE = { id: "specs-1", gate: "specs", rev: 1, title: "Specs", file: "criteria.md", doc: "reviews/specs-1.md", sha256: "x", at: 1, note: "n" };
const at = (state, text) => STAGES.map((s) => (s.id === "fix" ? { ...s, state, ended: state === "working" ? null : NOW, text } : s));
// `once`: what the state says, which the strip and the tab together say one time. `button`: what answers it.
const STATES = {
  working: { run: RUN, once: "Fixing it", stop: 1 },
  question: { run: { ...RUN, status: "needs-you", text: "Keep it?", asked: 9, options: ["Keep it", "Drop it"], answered: null }, once: "Keep it?", button: "answer", stop: 1 },
  review: { run: { ...RUN, status: "needs-you", text: "Specs waits for your approval", asked: 5, options: [], answered: null, review: GATE, reviews: [{ ...GATE, answer: null }] }, once: "Specs waits for your approval", button: "review", stop: 1 },
  failed: { run: { ...RUN, status: "failed", text: "Tests fail", ended: NOW, stages: at("failed", "Tests fail") }, once: "Tests fail", stop: 0 },
  stopped: { run: { ...RUN, status: "stopped", ended: NOW }, once: "Stopped at fix", stop: 0 },
  done: { run: { ...RUN, status: "done", text: "Fixed", ended: NOW, stages: at("done", "Bug repaired") }, once: "Fixed", stop: 0 },
};
const LEAD = { address: "t1", state: "live", status: "working", labels: { "factory.run": "a" } };
const HELPER = { address: "t2", name: "worker-1", state: "live", status: "working", labels: { shepherd: "a" } };

/** The layout's nodes as Herdr gives them: the strip, and the panel with a stack of tabs. */
const tree = ({ strip = false, front = "run", panel = false, node = true } = {}) => ({
  id: "root",
  children: [...(node ? [{ id: "run-strip", hidden: strip }] : []), { id: "panel", hidden: panel, children: [{ id: "panel-body", type: "stack", active: front, children: ["files", "changes", "run", "issue"].map((id) => ({ id })) }] }],
});
// The strip with the Run tab in front, in a way it isn't, and the Run tab alone.
const OPEN = { layout: tree() }, FILES = { layout: tree({ front: "files" }) }, HIDDEN = { layout: tree({ panel: true }) };
// Herdr's layout() leaves out what an option hides: the strip's node still says it is visible.
const TAB_ONLY = { layout: tree(), option: "tab" }, NO_STRIP = { layout: tree({ node: false }) }, UNKNOWN = { layout: null };

async function world({ runs = [RUN], terminals = [LEAD], place = OPEN, texts = {}, hash = null, files = {}, listFails = false } = {}) {
  const w = { runs, terminals, place, texts, hash, files, listFails, calls: [], commands: [], stopFails: null, textsFail: false, held: null, props: null, cxs: [] };
  resetHost({
    props: () => w.props, terminals: () => w.terminals, panes: () => [{ pane: "p1", terminal: "t1" }],
    spaces: () => ["s1", "s2"].map((id) => ({ id, folder: "/x", machine: null, active: id === "s1" })),
    layout: () => w.place.layout, layoutOptions: () => ({ run_strip: w.place.option }),
    readTextFile: async (path) => w.files[path] ?? null, run: (...a) => { w.commands.push(a); },
    exec: async (cmd, args) => {
      if (args[1] === "command -v node") return { code: 0, stdout: "/bin/node", stderr: "" };
      const [name, ...rest] = cmd === "/bin/node" ? args.slice(1) : [cmd, ...args];
      if (name === "list") return w.listFails ? { code: 1, stdout: "", stderr: "couldn't read the runs" } : { code: 0, stdout: JSON.stringify({ runs: w.runs }), stderr: "" };
      w.calls.push([name, ...rest]);
      if (name === "texts" && w.textsFail) return { code: 1, stdout: "", stderr: "couldn't read" };
      if (name === "texts" && w.held) { // answers when the test says: with what the texts were when it was asked, or (`late`) when it answers
        const snap = () => ({ code: 0, stdout: JSON.stringify({ texts: w.texts, textHash: w.hash }), stderr: "" }), asked = snap();
        return new Promise((done) => w.held.push((late) => done(late ? snap() : asked)));
      }
      if (name === "stop" && w.stopFails) return { code: 1, stdout: "", stderr: w.stopFails };
      const out = { stages: { stages: { prepare: "Read it.", fix: "Change it.", deliver: "Hand over." } }, texts: { texts: w.texts, textHash: w.hash }, diff: { diff: "1 file changed" } }[name];
      return { code: 0, stdout: out ? JSON.stringify(out) : "", stderr: "" };
    },
  });
  /** A copy of the mod: `draw` gives its tree after the reads that it started. */
  w.open = async (part, more = {}) => {
    w.props = { part, ...more };
    const cx = fakeCx(), v = new Runs();
    w.cxs.push(cx);
    v.init(null, cx); await settle();
    const draw = async () => { v.render(cx); await settle(); return v.render(cx); };
    return { cx, draw };
  };
  w.relist = async (list) => {
    if (list) w.runs = list;
    const s = globalThis[STORE]; s.wanted = s.loadedAt + 1;
    for (const cx of w.cxs) for (const [ms, f] of cx.timers) if (ms === 2000) f(cx);
    await settle();
  };
  return w;
}

const count = (el, text) => says(el).split(text).length - 1;
const ids = (el, id) => all(el).filter((x) => called(x, "id")?.[0] === id).length;
const has = (el, ...texts) => { for (const x of texts) assert.ok(says(el).includes(x), `says "${x}":\n${says(el)}`); };
const lacks = (el, ...texts) => { for (const x of texts) assert.ok(!says(el).includes(x), `doesn't say "${x}":\n${says(el)}`); };
const order = (el, ...texts) => {
  const s = says(el); let from = 0;
  for (const x of texts) { const i = s.indexOf(x, from); assert.ok(i >= 0, `"${x}" comes after the one before it:\n${s}`); from = i + x.length; }
};
const clipped = (el, text) => all(el).filter((x) => says(x).includes(text) && called(x, "truncate"));

test("showing: only a block that is there, not hidden and in front", () => {
  const body = (active, hidden) => ({ id: "root", children: [{ id: "panel", hidden, children: [{ id: "panel-body", type: "stack", active, children: [{ id: "files" }, { id: "run" }] }] }] });
  assert.equal(showing(body("run"), "run"), true);
  assert.equal(showing(null, "run"), false);
  assert.equal(showing(body("run"), "issue"), false, "not in the layout");
  assert.equal(showing(body("files"), "run"), false, "another tab in front");
  assert.equal(showing(body("run", true), "run"), false, "a hidden panel");
  assert.equal(showing({ id: "root", hidden: true, children: body("run").children }, "run"), false, "a hidden ancestor");
  const stack = body(undefined); delete stack.children[0].children[0].active;
  assert.equal(showing(stack, "run"), false, "a stack without a choice shows its first child");
  assert.equal(showing(stack, "files"), true);
  assert.equal(showing({ id: "root", children: [{ id: "run" }] }, "run"), true, "not in a stack");
});

for (const [state, { run, once, button, stop }] of Object.entries(STATES)) {
  test(`${state}, strip above the terminals and the Run tab in front: the title, the state and Stop show once`, async () => {
    const w = await world({ runs: [run], terminals: [LEAD] });
    const strip = await (await w.open("strip")).draw(), tab = await (await w.open("run")).draw();
    assert.equal(count(strip, "Checkout fails") + count(tab, "Checkout fails"), 1, "title");
    assert.equal(count(strip, once) + count(tab, once), 1, `${once}\n--- strip\n${says(strip)}\n--- tab\n${says(tab)}`);
    assert.equal(ids(strip, "stop") + ids(tab, "stop"), stop, "Stop");
    assert.equal(ids(strip, button ?? "none") + ids(tab, button ?? "none"), button ? 1 : 0, "its button");
    // The strip has the reference, title, stages, time and Stop; the tab none of them as a header.
    has(strip, "Acme/Shop#7", "Fix a bug · 1 min", "prepare", "fix", "deliver");
    lacks(tab, "Acme/Shop#7", "Fix a bug");
    assert.equal(all(tab).filter((x) => /^strip-stage-/.test(called(x, "id")?.[0] ?? "")).length, 0, "no second row of stage bars");
    lacks(strip, "ready to push", "failed", "stopped", once); // the tab says how the run stands
    assert.ok(byId(tab, "past-runs"));
  });

  for (const [place, name] of [[TAB_ONLY, "the Run tab only"], [NO_STRIP, "a layout without the strip"], [UNKNOWN, "a layout that isn't known"]]) {
    test(`${state}, ${name}: the tab has the title, reference, time, stages and Stop, and what the strip would`, async () => {
      const w = await world({ runs: [run], terminals: [LEAD], place });
      const tab = await (await w.open("run")).draw();
      assert.equal(count(tab, "Checkout fails"), 1);
      has(tab, "Acme/Shop#7 · Fix a bug · 1 min", once);
      assert.equal(count(tab, once), 1, says(tab));
      for (const id of ["prepare", "fix", "deliver"]) assert.ok(byId(tab, "strip-stage-" + id), id);
      assert.equal(ids(tab, "stop"), stop);
      if (button) assert.equal(ids(tab, button), 1);
      // What happens now comes before the agents and the finished stages.
      order(tab, once, ...(says(tab).includes("Agents") ? ["Agents"] : []), "Finished");
    });
  }

  if (!button) continue;
  for (const [place, shows, name] of [[OPEN, false, "the Run tab in front"], [FILES, true, "another tab in front"], [HIDDEN, true, "the panel hidden"], [UNKNOWN, true, "a layout that isn't known"]]) {
    test(`${state}, ${name}: the question ${shows ? "is in the strip" : "is only in the tab"}, with its button`, async () => {
      const w = await world({ runs: [run], place });
      const strip = await (await w.open("strip")).draw(), tab = await (await w.open("run")).draw();
      assert.equal(ids(strip, button), shows ? 1 : 0, "the strip's button");
      assert.equal(count(strip, once), shows ? 1 : 0, "the strip's question");
      assert.equal(ids(tab, button), 1, "the tab always has it, so that it is never nowhere");
      assert.equal(count(tab, once), 1);
      for (const id of ["prepare", "fix", "deliver"]) assert.ok(byId(strip, "strip-stage-" + id), id); // the stages, in the strip's header or its body
      if (!shows) has(strip, "prepare", "deliver"); // with their names under the bars
    });
  }
}

test("a result of 200 characters shows in full in the tab and the details, and nothing clips it", async () => {
  const result = "A result that is long enough ".repeat(8).slice(0, 200), stages = STAGES.map((s) => (s.id === "prepare" ? { ...s, text: result } : s));
  for (const [place, part] of [[OPEN, "run"], [TAB_ONLY, "run"], [UNKNOWN, "list"]]) {
    const w = await world({ runs: [{ ...RUN, stages }], place });
    const el = await (await w.open(part)).draw();
    assert.equal(count(el, result), 1, part);
    assert.deepEqual(clipped(el, result).map((x) => x.fake.tag), [], `${part} clips it`);
  }
});

const SHORT = (stages, textHash) => ({ ...RUN, short: true, textHash, events: [], stages });
const cutOf = (whole) => STAGES.map((s) => (whole[s.id] ? { ...s, text: whole[s.id].slice(0, 100) + "…" } : s));

test("an older run that is still going: its cut texts show until the whole ones are read, again when it changes, and a failed read is tried later", async () => {
  const whole = { prepare: "Prepared " + "x".repeat(150), fix: "Working on it " + "y".repeat(150) }, cut = cutOf(whole);
  const w = await world({ runs: [SHORT(cut, 5)], texts: whole, hash: 5 });
  const view = await w.open("run"), reads = () => w.calls.filter(([name]) => name === "texts").length;
  const el = await view.draw();
  has(el, whole.prepare, whole.fix); // the working text is in the box
  assert.deepEqual(clipped(el, whole.prepare), []);
  assert.equal(reads(), 1);
  await view.draw();
  assert.equal(reads(), 1, "not again while nothing changed");
  // The same first 100 characters, and a new end: only what names the last change moves.
  w.texts = { ...whole, fix: whole.fix.slice(0, 120) + " NEW END" }; w.hash = 6;
  await w.relist([SHORT(cut, 6)]);
  has(await view.draw(), "NEW END");
  assert.equal(reads(), 2);
  // A read that fails isn't repeated at every redraw, and is tried again later.
  w.textsFail = true; w.texts = { ...whole, fix: whole.fix.slice(0, 120) + " THIRD" }; w.hash = 7;
  await w.relist([SHORT(cut, 7)]);
  await view.draw(); await view.draw(); await view.draw();
  assert.equal(reads(), 3, "one try");
  lacks(await view.draw(), "THIRD");
  w.textsFail = false;
  has(await retry(view), "THIRD");
  assert.equal(reads(), 4);
  // Once the list gives the run whole, its own texts show, and nothing is read.
  await w.relist([{ ...RUN, stages: STAGES.map((s) => (s.id === "fix" ? { ...s, text: "Own " + "o".repeat(150) } : s)) }]);
  has(await view.draw(), "Own " + "o".repeat(150));
  assert.equal(reads(), 4);
  const plain = await world({ runs: [RUN] });
  await (await plain.open("run")).draw();
  assert.deepEqual(plain.calls.filter(([name]) => name === "texts"), [], "a run that the list gives whole isn't read");
});

test("the details of an older run that is still going read the whole texts too; a stage named like an Object method keeps its own text", async () => {
  const whole = { prepare: "Prepared " + "x".repeat(150) }, cut = cutOf(whole);
  const w = await world({ runs: [SHORT(cut, 5)], texts: whole, hash: 5, place: UNKNOWN });
  has(byId(await (await w.open("list", { overlay: "o1" })).draw(), "detail"), whole.prepare);
  const odd = [{ id: "constructor", state: "skipped", started: null, ended: 2, text: null }, ...cut];
  for (const [place, part] of [[TAB_ONLY, "run"], [UNKNOWN, "list"]]) {
    const x = await world({ runs: [SHORT(odd, 5)], texts: whole, hash: 5, place });
    const el = await (await x.open(part, { overlay: "o1" })).draw();
    lacks(el, "function"); assert.ok(byId(el, "stage-aconstructor"));
  }
});

test("the folds start shut, stay as they were opened while the run is updated, and are per run", async () => {
  const other = { ...RUN, id: "b", dir: "/runs/b", space: "s2", issue: { ref: "B#1", title: "Other" } };
  const w = await world({ runs: [RUN, other] });
  const view = await w.open("run");
  let el = await view.draw();
  has(el, "What the agent was told for fix", "Branch and start point");
  lacks(el, "Change it.", "Started from origin/main", "feat/x");
  click(el, "fold-told", view.cx); click(el, "fold-branch", view.cx);
  has(await view.draw(), "Change it.", "Started from origin/main", "feat/x");
  // The run goes on to its next stage and the tab is drawn again: what was opened stays open.
  await w.relist([{ ...RUN, stages: STAGES.map((s) => (s.id === "fix" ? { ...s, state: "done", ended: NOW } : s.id === "deliver" ? { ...s, state: "working", started: NOW } : s)) }, other]);
  el = await view.draw();
  has(el, "What the agent was told for deliver", "Hand over.", "Started from origin/main");
  click(el, "fold-told", view.cx); // and shut again by a click
  lacks(await view.draw(), "Hand over.");
  // The shown run changes, in this same view: the other one is folded, and this one is still as it was.
  const second = { ...RUN, id: "b", dir: "/runs/b", created: NOW, issue: { ref: "B#1", title: "Newer" } };
  await w.relist([second]);
  lacks(await view.draw(), "Change it.", "Started from");
  click(await view.draw(), "fold-branch", view.cx);
  await w.relist([RUN]);
  has(await view.draw(), "Started from origin/main"); lacks(await view.draw(), "Hand over.");
});

test("the Run tab's order: what happens now, the agents, the finished stages newest first, what is next, the folds, the goal, the report", async () => {
  const stages = [
    { id: "prepare", state: "done", started: 1, ended: 2, text: "Prepared it" }, { id: "build", state: "done", started: 2, ended: 5, text: "Built it" },
    { id: "fix", state: "working", started: 5, ended: null, text: "Fixing it" }, { id: "deliver", state: "waiting", started: null, ended: null, text: null },
  ];
  const files = { "/runs/a/goal.md": "Add a dark mode\n", "/runs/a/report.md": "The report text" };
  const w = await world({ runs: [{ ...RUN, issue: null, goal: "Add a dark mode", reportAt: 5, stages }], terminals: [LEAD, HELPER], place: TAB_ONLY, files });
  const el = await (await w.open("run")).draw();
  order(el, "Fixing it", "fix ·", "worker-1", "orchestrator", "Built it", "Prepared it", "Next: deliver", "What the agent was told for fix", "Branch and start point", "Goal", "Add a dark mode", "Report", "The report text", "Past runs…");
  for (const x of ["worker-1", "orchestrator"]) assert.ok(byId(el, "open-" + (x === "orchestrator" ? "t1" : "t2")), `Open terminal for ${x}`);
  assert.equal(count(el, "Open terminal"), 2);
  const done = await world({ runs: [{ ...STATES.done.run, stages, reportAt: 5, issue: null, goal: "Add a dark mode" }], terminals: [LEAD], place: TAB_ONLY, files });
  order(await (await done.open("run")).draw(), "Fixed", "The report text", "Agents", "Finished", "Built it", "Prepared it", "What the agent was told for");
  assert.equal(count(await (await done.open("run")).draw(), "The report text"), 1, "the report once");
});

test("failed shows the reason first, stopped says where, the agents' needs show in words", async () => {
  const failed = await world({ runs: [STATES.failed.run], place: TAB_ONLY });
  const tab = await (await failed.open("run")).draw();
  order(tab, "failed · Tests fail", "Finished");
  assert.ok(byId(tab, "stage-afix"), "the failed stage is a finished one");
  const stopped = await (await (await world({ runs: [STATES.stopped.run], place: TAB_ONLY })).open("run")).draw();
  has(stopped, "Stopped at fix");
  assert.ok(says(byId(stopped, "stage-afix")).includes("stopped · Fixing it"), "the selected stage's own text, which the box leaves out");
  const asking = await (await (await world({ runs: [RUN], terminals: [LEAD, { ...HELPER, status: "blocked" }], place: TAB_ONLY })).open("run")).draw();
  has(asking, "worker-1 is waiting for your answer", "needs you");
  const idle = await (await (await world({ runs: [RUN], terminals: [{ ...LEAD, status: "idle" }, HELPER], place: TAB_ONLY })).open("run")).draw();
  has(idle, "waiting");
});

test("a stage clicked in the strip shows in the tab: its result, its text under a fold; one that hasn't started is a row; the current one follows the run", async () => {
  const w = await world();
  const strip = await w.open("strip"), tab = await w.open("run");
  click(await strip.draw(), "strip-stage-prepare", strip.cx);
  let el = await tab.draw();
  assert.deepEqual(called(byId(el, "stage-aprepare"), "bg"), ["<selected>"], "its row is marked");
  assert.deepEqual(called(byId(el, "stage-afix") ?? byId(el, "stage-aprepare"), "bg").length, 1);
  has(el, "What the agent was told for prepare", "Ready to go"); lacks(el, "Read it.");
  click(el, "fold-told", tab.cx);
  has(await tab.draw(), "Read it.");
  click(await strip.draw(), "strip-stage-deliver", strip.cx);
  el = await tab.draw();
  has(el, "What the agent was told for deliver", "Hand over.", "not started");
  assert.deepEqual(called(byId(el, "stage-adeliver"), "bg"), ["<selected>"]);
  click(await strip.draw(), "strip-stage-fix", strip.cx); // the current one
  has(await tab.draw(), "What the agent was told for fix", "Change it.");
  // Alone, the tab's own bars do it.
  const only = await world({ place: TAB_ONLY }), view = await only.open("run");
  click(await view.draw(), "strip-stage-prepare", view.cx);
  has(await view.draw(), "What the agent was told for prepare");
  assert.deepEqual(called(byId(await view.draw(), "stage-aprepare"), "bg"), ["<selected>"]);
});

test("an error shows once, where its Stop is, and never hides the question", async () => {
  const asks = STATES.question.run;
  // The strip is up: the error is in the strip, beside Stop; its question stays when the tab isn't in front.
  const w = await world({ runs: [asks], place: FILES });
  w.stopFails = "couldn't end t5";
  const strip = await w.open("strip"), tab = await w.open("run");
  let el = await strip.draw();
  click(el, "stop", strip.cx); click(el, "stop", strip.cx); await settle();
  el = await strip.draw();
  has(el, "Keep it?", "couldn't end t5"); assert.ok(byId(el, "answer"));
  assert.equal(count(el, "couldn't end t5"), 1);
  assert.equal(count(await tab.draw(), "couldn't end t5"), 0, "not in the tab, which has no Stop");
  // With the tab in front the strip has the error and the tab the question.
  w.place = OPEN;
  const [s2, t2] = [await strip.draw(), await tab.draw()];
  assert.equal(count(s2, "couldn't end t5") + count(t2, "couldn't end t5"), 1);
  assert.ok(byId(t2, "answer")); lacks(s2, "Keep it?");
  // Alone, the tab has Stop: the error is under what happens now, after the question.
  const alone = await world({ runs: [asks], place: TAB_ONLY });
  alone.stopFails = "couldn't end t5";
  const view = await alone.open("run"), page = await view.draw();
  click(page, "stop", view.cx); click(page, "stop", view.cx); await settle();
  const failed = await view.draw();
  order(failed, "Keep it?", "couldn't end t5");
  assert.equal(count(failed, "couldn't end t5"), 1); assert.ok(byId(failed, "answer"));
  // The runs that couldn't be read: once, over both, with the question where it is.
  const broken = await world({ runs: [asks], place: FILES });
  const [bs, bt] = [await broken.open("strip"), await broken.open("run")];
  await bs.draw(); broken.listFails = true; await broken.relist();
  const [x, y] = [await bs.draw(), await bt.draw()];
  assert.equal(count(x, "couldn't read the runs"), 1); assert.ok(byId(x, "answer")); has(x, "Keep it?");
  assert.equal(count(y, "couldn't read the runs"), 0, "the tab isn't in front");
});

test("details: the working text once, the result in full, the title and Stop; failed says its reason once", async () => {
  const result = "Result words ".repeat(16).trim().slice(0, 200), stages = STAGES.map((s) => (s.id === "prepare" ? { ...s, text: result } : s));
  const w = await world({ runs: [{ ...RUN, stages }], place: UNKNOWN });
  const el = byId(await (await w.open("list", { overlay: "o1" })).draw(), "detail"); // the list beside it has the title and state too
  assert.deepEqual([count(el, result), count(el, "Fixing it"), count(el, "Checkout fails"), ids(el, "stop")], [1, 1, 1, 1]);
  assert.deepEqual(clipped(el, result), []);
  const failed = await world({ runs: [STATES.failed.run], place: UNKNOWN });
  assert.equal(count(byId(await (await failed.open("list", { overlay: "o1" })).draw(), "detail"), "Tests fail"), 1);
});

test("a click on a stage in the strip opens the Run tab when another tab is in front", async () => {
  const w = await world({ place: FILES });
  const strip = await w.open("strip");
  click(await strip.draw(), "strip-stage-prepare", strip.cx);
  assert.deepEqual(w.commands, [["layout.select", { stack: "panel-body", child: "run" }], ["layout.show", { id: "panel" }]]);
});

test("a failed Stop shows at the view that has Stop now, also after the setting changed, and the question stays", async () => {
  const asks = STATES.question.run, press = async (view) => { const el = await view.draw(); click(el, "stop", view.cx); click(el, "stop", view.cx); await settle(); };
  // Pressed in the tab (Run tab only); then the strip comes back.
  const alone = await world({ runs: [asks], place: TAB_ONLY });
  alone.stopFails = "couldn't end t5";
  const tab = await alone.open("run"), strip = await alone.open("strip");
  await press(tab);
  has(await tab.draw(), "couldn't end t5");
  alone.place = OPEN;
  const [s1, t1] = [await strip.draw(), await tab.draw()];
  assert.deepEqual([count(s1, "couldn't end t5"), count(t1, "couldn't end t5")], [1, 0]);
  assert.ok(byId(t1, "answer"));
  // Pressed in the strip; then the Run tab alone.
  const up = await world({ runs: [asks], place: FILES });
  up.stopFails = "couldn't end t5";
  const strip2 = await up.open("strip"), tab2 = await up.open("run");
  await press(strip2);
  up.place = TAB_ONLY;
  const t2 = await tab2.draw();
  assert.equal(count(t2, "couldn't end t5"), 1);
  order(t2, "Keep it?", "couldn't end t5"); assert.ok(byId(t2, "answer"));
});

test("the selected stage has a row when its own text is nowhere else, and the box stays first", async () => {
  // A question, a stopped run: the box says that, and the stage's text is in its row.
  const asking = await (await (await world({ runs: [STATES.question.run], place: TAB_ONLY })).open("run")).draw();
  order(asking, "Keep it?", "Fixing it");
  assert.equal(count(asking, "Fixing it"), 1);
  const stopped = await (await (await world({ runs: [STATES.stopped.run], place: TAB_ONLY })).open("run")).draw();
  order(stopped, "Stopped at fix", "Fixing it");
  // Two stages working at once: the box has the first one's text; the other one, selected, has a row.
  const two = [STAGES[0], { id: "review", state: "working", started: 2, ended: null, text: "Reviewing it" }, { id: "verify", state: "working", started: 2, ended: null, text: "Verifying it" }];
  const w = await world({ runs: [{ ...RUN, stages: two }], place: TAB_ONLY });
  const view = await w.open("run");
  let el = await view.draw();
  assert.deepEqual([count(el, "Reviewing it"), count(el, "Verifying it")], [1, 0]);
  click(el, "strip-stage-verify", view.cx);
  el = await view.draw();
  assert.deepEqual([count(el, "Reviewing it"), count(el, "Verifying it")], [1, 1]);
  order(el, "Reviewing it", "Verifying it");
});

test("a finished stage keeps its result when it matches what the current stage says; only the current stage's row leaves it out", async () => {
  const same = "No changes needed", stages = STAGES.map((s) => (s.id === "prepare" ? { ...s, text: same } : s.id === "fix" ? { ...s, text: same } : s));
  const tab = await (await (await world({ runs: [{ ...RUN, stages }], place: TAB_ONLY })).open("run")).draw();
  assert.equal(count(tab, same), 2, "the box and the finished stage");
  const detail = byId(await (await (await world({ runs: [{ ...RUN, stages }], place: UNKNOWN })).open("list", { overlay: "o1" })).draw(), "detail");
  assert.equal(count(detail, same), 2, "the box and the finished stage");
});

test("a live agent that is done says done, an idle one waits", async () => {
  const el = await (await (await world({ terminals: [LEAD, { ...HELPER, status: "done" }, { ...HELPER, address: "t3", name: "worker-2", status: "idle" }], place: TAB_ONLY })).open("run")).draw();
  assert.ok(/worker-1\ndone/.test(says(el)) && /worker-2\nwaiting/.test(says(el)), says(el));
});

test("an older run whose entry has no texts hash renders, and reads nothing", async () => {
  const w = await world({ runs: [SHORT(STAGES, null)], texts: {} });
  for (const [part, pick] of [["run", (el) => el], ["list", (el) => byId(el, "detail")]]) {
    has(pick(await (await w.open(part, { overlay: "o1" })).draw()), "Fixing it");
  }
  assert.deepEqual(w.calls.filter(([name]) => name === "texts"), [], "no read, and no merge from a cache that isn't there");
});

// Older full-text reads, held and answered by the test. `hash`/`texts`: what the list entry and the helper say.
const A = { fix: "Alpha " + "a".repeat(150) }, B = { fix: "Beta " + "b".repeat(150) }, cutFix = (t) => cutOf({ fix: t.fix });
const holding = async (hash, texts, more = {}) => { const w = await world({ runs: [SHORT(cutFix(texts), hash)], texts, hash, ...more }); w.held = []; return w; };
const entry = (w, hash, texts) => { w.runs = [SHORT(cutFix(texts), hash)]; return w.relist(); }; // the list moves on; the helper's log is as it is
const retry = async (view) => { // what the delay set goes off, with no redraw of the view
  for (const [ms, fire] of view.cx.timers.filter(([ms]) => ms === 10e3)) fire(view.cx);
  await settle();
  return view.draw();
};
const asked = (w) => w.held.length;

test("a read on its way for one hash doesn't hold back the next: the new entry is asked for at once, and the old answer isn't kept", async () => {
  const w = await holding("hA", A), view = await w.open("run");
  await view.draw(); // A, slow
  w.hash = "hB"; w.texts = B;
  await entry(w, "hB", B);
  await view.draw();
  assert.equal(asked(w), 2, "B is asked for without waiting for A");
  w.held[1](); await settle();
  has(await view.draw(), B.fix);
  w.held[0](true); await settle(); // A's answer comes late, with what the log says now
  has(await view.draw(), B.fix);
  assert.equal(asked(w), 2, "nothing is asked again");
});

test("A is cached, B is asked for, the entry goes back to A, and B's answer comes late: A stays", async () => {
  const w = await holding("hA", A), view = await w.open("run");
  await view.draw(); w.held[0](); await settle();
  has(await view.draw(), A.fix);
  w.hash = "hB"; w.texts = B;
  await entry(w, "hB", B);
  lacks(await view.draw(), A.fix); // A's texts aren't B's
  assert.equal(asked(w), 2);
  w.hash = "hA"; w.texts = A;
  await entry(w, "hA", A);
  has(await view.draw(), A.fix);
  w.held[1](); await settle();
  has(await view.draw(), A.fix);
  assert.equal(asked(w), 2, "A was never asked for again");
});

test("nothing is cached, A is asked for, then B, then A again, and the first answer holds B's texts: it isn't kept, and A is asked for again after the delay", async () => {
  const w = await holding("hA", A), view = await w.open("run");
  await view.draw();
  w.hash = "hB"; w.texts = B;
  await entry(w, "hB", B); await view.draw(); // B is asked for at once
  await entry(w, "hA", A); await view.draw(); // A is on its way: not again
  assert.equal(asked(w), 2);
  w.held[0](true); w.held[1](true); await settle(); // both read while the log said B
  lacks(await view.draw(), B.fix, A.fix);
  assert.equal(asked(w), 2, "not at every redraw");
  w.hash = "hA"; w.texts = A;
  await retry(view);
  assert.equal(asked(w), 3);
  w.held[2](true); await settle();
  has(await view.draw(), A.fix); lacks(await view.draw(), B.fix);
});

test("A was read, then B was, then the entry is A again: A is asked for again", async () => {
  const w = await holding("hA", A), view = await w.open("run");
  await view.draw(); w.held[0](); await settle();
  w.hash = "hB"; w.texts = B;
  await entry(w, "hB", B); await view.draw(); w.held[1](); await settle();
  has(await view.draw(), B.fix);
  w.hash = "hA"; w.texts = A;
  await entry(w, "hA", A); await view.draw();
  assert.equal(asked(w), 3);
  w.held[2](); await settle();
  has(await view.draw(), A.fix);
});

test("an answer that is newer than the entry isn't kept, and the next entry, which it fits, is asked for at once", async () => {
  const w = await holding("hA", A), view = await w.open("run");
  w.hash = "hB"; w.texts = B; // the log has moved on; the list has not
  await view.draw(); w.held[0](); await settle();
  lacks(await view.draw(), B.fix);
  await entry(w, "hB", B);
  await view.draw();
  assert.equal(asked(w), 2, "without waiting for the delay of A");
  w.held[1](); await settle();
  has(await view.draw(), B.fix);
});

test("the shown run changes to another and back while a read is on its way: the old answer isn't kept for the other run", async () => {
  const other = { ...RUN, id: "b", dir: "/runs/b", created: NOW, short: true, textHash: "hA", events: [], stages: cutFix(B) };
  const w = await holding("hA", A), view = await w.open("run");
  await view.draw(); // a, slow
  w.runs = [other]; await w.relist();
  await view.draw();
  assert.equal(asked(w), 2);
  w.held[0](); await settle(); // a's answer has the hash that b's entry has
  lacks(await view.draw(), A.fix);
  w.runs = [SHORT(cutFix(A), "hA")]; await w.relist();
  await view.draw();
  assert.equal(asked(w), 3, "a again, from the start");
  w.held[2](); await settle();
  has(await view.draw(), A.fix);
});

test("a failed read is asked for again by a redraw that the delay sets, once, and not at every redraw", async () => {
  const w = await holding("hA", A, {}), view = await w.open("run");
  w.textsFail = true; w.held = null;
  await view.draw(); await view.draw(); await view.draw();
  assert.equal(w.calls.filter(([name]) => name === "texts").length, 1);
  assert.equal(view.cx.timers.filter(([ms]) => ms === 10e3).length, 1, "one redraw is set");
  w.textsFail = false;
  has(await retry(view), A.fix);
  assert.equal(w.calls.filter(([name]) => name === "texts").length, 2);
  await view.draw(); await view.draw();
  assert.equal(view.cx.timers.filter(([ms]) => ms === 10e3).length, 1, "none is set once the texts are there");
});

test("Past runs: a failed read is tried again by its timer alone, with no redraw and no load; not once the run isn't cut any more", async () => {
  const w = await world({ runs: [SHORT(cutFix(A), "hA")], texts: A, hash: "hA", place: UNKNOWN });
  w.textsFail = true;
  const view = await w.open("list", { overlay: "o1" }), reads = () => w.calls.filter(([name]) => name === "texts").length;
  assert.equal(reads(), 1);
  lacks(byId(await view.draw(), "detail"), A.fix);
  w.textsFail = false;
  await retry(view); // nothing draws the details with a load: only the timer reads
  assert.equal(reads(), 2);
  has(byId(await view.draw(), "detail"), A.fix);
  assert.equal(view.cx.timers.filter(([ms]) => ms === 10e3).length, 1, "no timer is set again");
  // The run isn't cut any more when the delay ends: nothing is read.
  const x = await world({ runs: [SHORT(cutFix(A), "hA")], texts: A, hash: "hA", place: UNKNOWN });
  x.textsFail = true;
  const second = await x.open("list", { overlay: "o1" });
  await x.relist([{ ...RUN, stages: STAGES.map((s) => (s.id === "fix" ? { ...s, text: A.fix } : s)) }]);
  x.textsFail = false;
  await retry(second);
  assert.equal(x.calls.filter(([name]) => name === "texts").length, 1);
  has(byId(await second.draw(), "detail"), A.fix);
});

test("the timer of another run's failed read reads nothing for the run that is shown now", async () => {
  const other = { ...RUN, id: "b", dir: "/runs/b", created: NOW, short: true, textHash: "hA", events: [], stages: cutFix(B) };
  const w = await holding("hA", A), view = await w.open("run"), reads = () => w.calls.filter(([name]) => name === "texts").length;
  w.textsFail = true; const held = w.held; w.held = null;
  await view.draw(); // a's read fails: a timer is set
  w.textsFail = false; w.held = held;
  w.runs = [other]; await w.relist(); await view.draw(); // b, which has the same hash, is being read
  assert.equal(reads(), 2);
  await retry(view);
  assert.equal(reads(), 2, "b isn't read twice");
});

test("the selected stage has its row after an answer ('Answer sent') and before anything has started", async () => {
  const answered = { ...STATES.question.run, answered: { delivered: true, at: Date.now(), option: 0, text: "Keep it" } };
  const w = await world({ runs: [answered], place: TAB_ONLY });
  const el = await (await w.open("run")).draw();
  order(el, "Answer sent", "Fixing it");
  const waiting = STAGES.map((s) => ({ ...s, state: "waiting", started: null, ended: null, text: null }));
  const fresh = await (await (await world({ runs: [{ ...RUN, stages: waiting }], place: TAB_ONLY })).open("run")).draw();
  assert.ok(says(byId(fresh, "stage-aprepare")).includes("not started"), says(fresh));
});

test("a failed Stop is forgotten once the run no longer offers Stop, in every view", async () => {
  const asks = STATES.question.run, w = await world({ runs: [asks], place: FILES });
  w.stopFails = "couldn't end t5";
  const strip = await w.open("strip"), el = await strip.draw();
  click(el, "stop", strip.cx); click(el, "stop", strip.cx); await settle();
  has(await strip.draw(), "couldn't end t5");
  await w.relist([STATES.done.run]);
  for (const [part, pick] of [["strip", (x) => x], ["run", (x) => x], ["list", (x) => byId(x, "detail")]]) {
    lacks(pick(await (await w.open(part, { overlay: "o1" })).draw()), "couldn't end t5");
  }
});

test("a second working stage with the same text as the first still has its row when selected", async () => {
  const two = [STAGES[0], { id: "review", state: "working", started: 2, ended: null, text: "Checking changes" }, { id: "verify", state: "working", started: 2, ended: null, text: "Checking changes" }];
  const view = await (await world({ runs: [{ ...RUN, stages: two }], place: TAB_ONLY })).open("run");
  let el = await view.draw();
  assert.equal(count(el, "Checking changes"), 1);
  click(el, "strip-stage-verify", view.cx);
  el = await view.draw();
  assert.equal(count(el, "Checking changes"), 2, says(el));
  assert.ok(byId(el, "stage-averify"));
});

test("another machine that can't be reached: the tab says it once, the strip in a word while the tab isn't open, and neither has Stop or its error", async () => {
  const away = { ...RUN, id: "jarvis/a", machine: "jarvis", space: "s1", terminal: "jarvis/t1" };
  for (const [place, word] of [[OPEN, 0], [FILES, 1]]) {
    const w = await world({ runs: [], place, terminals: [] }), views = [await w.open("strip"), await w.open("run")];
    Object.assign(globalThis[STORE], { far: { jarvis: { runs: [away], error: "", none: false, stamp: null, seen: NOW - 120e3, next: Infinity, busy: 0, place: null } }, stops: { "jarvis/a": "still running" } });
    globalThis.fakeHost.machines = () => [{ name: null, layout: "ready" }, { name: "jarvis", layout: "connecting" }];
    const strip = await views[0].draw(), tab = await views[1].draw();
    assert.match(says(tab), /Can't reach jarvis\. Last seen 2 min ago, in fix/);
    assert.equal(says(strip).split("not reached").length - 1, word, says(strip));
    for (const el of [strip, tab]) assert.ok(!byId(el, "stop") && !says(el).includes("still running"), says(el));
  }
});

test("an older run on another machine: its whole texts are read there, by its id there, and only once the machine is reached", async () => {
  const w = await world({ runs: [], terminals: [] }), asked = [], { cx, draw } = await w.open("run");
  let layout = "connecting";
  const cut = { ...RUN, id: "jarvis/a", machine: "jarvis", space: "s1", terminal: "jarvis/t1", short: true, textHash: "h1", stages: at("done", "The start…") };
  Object.assign(globalThis[STORE], { far: { jarvis: { runs: [cut], error: "", none: false, stamp: null, seen: NOW, next: Infinity, busy: 0, place: { node: "/j/node", path: "/j/bin", app: "/j/app", home: "/home/j" } } } });
  const { exec } = globalThis.fakeHost;
  Object.assign(globalThis.fakeHost, {
    machines: () => [{ name: null, layout: "ready" }, { name: "jarvis", layout }],
    exec: async (cmd, args, options) => {
      if (!options?.on) return exec(cmd, args, options);
      asked.push([options.on, ...args.slice(2)]);
      const out = args[3] === "texts" ? { texts: { fix: "The start and the end" }, textHash: "h1" } : { stages: {} };
      return { code: 0, stdout: JSON.stringify(out), stderr: "" };
    },
  });
  const texts = () => asked.filter((x) => x.includes("texts"));
  assert.ok(says(await draw()).includes("The start…"));
  assert.deepEqual(texts(), []);
  layout = "ready";
  cx.timers.filter(([ms]) => ms === 10e3).at(-1)[1](cx); await settle();
  assert.deepEqual(texts(), [["jarvis", "/j/app/mods/runs/helper/runs.mjs", "texts", "a"]]);
  assert.ok(says(await draw()).includes("The start and the end"));
});
