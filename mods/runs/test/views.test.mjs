// The Run and Issue tabs and an old Runs pane, drawn from the exported view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, host, resetHost, says, settle } from "../../../shared/testing/fakes.ts";

const { default: Runs } = await import("../main.ts");
const { openTerminal } = await import("../../../shared/runs/ui.ts");
const { AgentList, listAgents } = await import("../../factory-side/agents.js");
const RUN = {
  id: "a", dir: "/runs/a", created: Date.now() - 60e3, status: "running", text: null, space: "s1", worktree: "/w/a", terminal: "t1", runbookTitle: "Fix a bug", reportAt: null, events: [],
  issue: { ref: "Acme/Shop#7", title: "Checkout fails", url: "https://example.com/7" },
  stages: [{ id: "prepare", state: "done", started: 1, ended: 2, text: "Ready to go" }, { id: "fix", state: "working", started: 2, ended: null, text: "Fixing it" }, { id: "deliver", state: "waiting", started: null, ended: null, text: null }],
};
const LEAD = { address: "t1", state: "live", status: "working", labels: { "factory.run": "a" } };
const HELPER = { address: "t2", name: "worker-1", state: "live", status: "blocked", labels: { shepherd: "a" } };

async function view(props, { runs = [RUN], terminals = [LEAD], stages = { prepare: "Read it.", fix: "Change it.", deliver: "Hand over." }, files = {}, active = "s1" } = {}) {
  const w = { calls: [], commands: [], runs, terminals, files, cx: fakeCx() };
  resetHost({
    props: () => props, terminals: () => w.terminals, panes: () => [{ pane: "p1", terminal: "t1" }],
    spaces: () => ["s1", "s2"].map((id) => ({ id, folder: "/x", machine: null, active: id === active })),
    readTextFile: async (path) => w.files[path] ?? null, run: (...a) => { w.commands.push(a); },
    exec: async (cmd, args) => {
      if (args[1] === "command -v node") return { code: 0, stdout: "/bin/node", stderr: "" };
      const [name, ...rest] = cmd === "/bin/node" ? args.slice(1) : [cmd, ...args];
      if (!["list", "mkdir"].includes(name)) w.calls.push([name, ...rest]);
      return { code: 0, stdout: name === "list" ? JSON.stringify({ runs: w.runs }) : name === "stages" ? JSON.stringify({ stages }) : name === "diff" ? '{"diff":"1 file changed"}' : "", stderr: "" };
    },
  });
  const v = new Runs(); v.init(null, w.cx); await settle();
  w.draw = async () => { v.render(w.cx); await settle(); return v.render(w.cx); };
  return w;
}
/** The Run tab with its folds `names` opened. */
const unfolded = async (w, ...names) => { const el = await w.draw(); for (const n of names) click(el, "fold-" + n, w.cx); return w.draw(); };
const has = (el, ...texts) => { for (const x of texts) assert.ok(says(el).includes(x), `says "${x}":\n${says(el)}`); };
const lacks = (el, ...texts) => { for (const x of texts) assert.ok(!says(el).includes(x), `doesn't say "${x}"`); };

const ASKS = { ...RUN, status: "needs-you", text: "Keep the old\nbehavior? " + "Really? ".repeat(30), asked: 9, options: ["Keep it", "-rf $(x)"], answered: null };
const WAITS = { ...LEAD, status: "done" };
const sent = (w) => w.calls.filter(([name]) => name !== "stages");

test("strip: the issue, the stages and Stop; a stage opens in the Run tab", async () => {
  const w = await view({ part: "strip" });
  let el = await w.draw();
  has(el, "Checkout fails", "Acme/Shop#7", "Fix a bug · 1 min", "prepare", "fix", "deliver", "Stop");
  lacks(el, "Fixing it");
  click(el, "strip-stage-prepare", w.cx);
  assert.deepEqual(w.commands, [["layout.select", { stack: "panel-body", child: "run" }], ["layout.show", { id: "panel" }]]);
  assert.deepEqual(globalThis[Symbol.for("herdr-factory.runs.v1")].stage, { a: "prepare" });
  click(el, "strip-stage-fix", w.cx); // the current one: follow the run
  assert.deepEqual(globalThis[Symbol.for("herdr-factory.runs.v1")].stage, {});
  click(el, "stop", w.cx); await settle();
  el = await w.draw();
  has(el, "Press again to end its agents");
  w.cx.timers.find(([ms]) => ms === 5000)[1](w.cx);
  el = await w.draw(); lacks(el, "Press again"); // forgotten
  click(el, "stop", w.cx); click(el, "stop", w.cx); await settle();
  assert.deepEqual(w.calls, [["stop", "a"]]); // no other process of its own
});

test("strip: empty without a run; a finished one says how it ended and has no Stop", async () => {
  const none = await view({ part: "strip" }, { active: "s2" });
  assert.equal(says(await none.draw()), "");
  const el = await (await view({ part: "strip" }, { runs: [{ ...RUN, status: "done", ended: Date.now() }] })).draw();
  has(el, "ready to push"); assert.equal(byId(el, "stop"), null);
});

for (const part of ["strip", "run"]) {
  test(`${part}: a question shows with only Answer, which opens the terminal that waits`, async () => {
    const w = await view({ part }, { runs: [ASKS], terminals: [WAITS] });
    const el = await w.draw();
    has(el, part === "strip" ? ASKS.text.replace(/\s+/g, " ").trim() : ASKS.text, "Answer"); lacks(el, "Keep it", "-rf $(x)");
    click(el, "answer", w.cx); await settle();
    assert.deepEqual(w.commands, [["pane.focus", { terminal: "t1" }]]);
    assert.deepEqual(sent(w), []); // nothing is typed for the person
    host.panes = () => []; w.commands.length = 0;
    click(await w.draw(), "answer", w.cx); await settle();
    assert.deepEqual([w.commands, sent(w)], [[], [["show", "a", "--space", "s1"]]]); // its pane was closed: a viewer again
  });

  test(`${part}: no Answer once the run goes on`, async () => {
    const w = await view({ part }, { runs: [{ ...ASKS, status: "running", text: null, asked: null, options: [] }] });
    assert.equal(byId(await w.draw(), "answer"), null);
  });
}

test("a failed Stop shows with its own run only", async () => {
  const w = await view({ part: "strip" }, { runs: [RUN, { ...RUN, id: "b", space: "s2", issue: { ref: "B#1", title: "Other" } }] });
  const { exec, spaces } = host;
  host.exec = async (cmd, args) => (args.includes("stop") ? { code: 1, stdout: "", stderr: "couldn't end t5" } : exec(cmd, args));
  const el = await w.draw(); click(el, "stop", w.cx); click(el, "stop", w.cx); await settle();
  has(await w.draw(), "couldn't end t5");
  host.spaces = () => spaces().map((s) => ({ ...s, active: s.id === "s2" }));
  const other = await w.draw(); has(other, "Other"); lacks(other, "couldn't end");
});

test("Run: what happens now, the agents, the finished stages, what is next; the runbook's text for any stage by a click", async () => {
  const w = await view({ part: "run" }, { terminals: [LEAD, { ...HELPER, status: "working" }] });
  let el = await w.draw();
  has(el, "Checkout fails", "Acme/Shop#7 · Fix a bug", "Fixing it", "worker-1", "orchestrator", "Ready to go", "Next: deliver", "What the agent was told for fix");
  lacks(el, "Read it.", "Change it.", "Report"); // folded
  click(el, "fold-told", w.cx);
  has(await w.draw(), "Change it.");
  click(el, "stage-aprepare", w.cx);
  el = await w.draw();
  has(el, "What the agent was told for prepare", "Read it."); lacks(el, "Change it.");
  click(el, "strip-stage-fix", w.cx); // the current one, in the tab's bars: follow the run again
  w.runs = [{ ...RUN, stages: RUN.stages.map((s) => (s.id === "fix" ? { ...s, state: "done" } : s.id === "deliver" ? { ...s, state: "working" } : s)) }];
  const s = globalThis[Symbol.for("herdr-factory.runs.v1")]; s.wanted = s.loadedAt + 1; w.cx.timers.find(([ms]) => ms === 2000)[1](w.cx); await settle();
  has(await w.draw(), "Hand over.");
  assert.deepEqual(w.calls, [["stages", "a"]]); // once per run
});

test("Run: the question, the terminals and Stop", async () => {
  const question = "Which one? ".repeat(40).trim();
  const w = await view({ part: "run" }, { runs: [{ ...RUN, status: "needs-you", text: question }] });
  let el = await w.draw();
  has(el, question);
  click(el, "answer", w.cx);
  assert.deepEqual(w.commands.pop(), ["pane.focus", { terminal: "t1" }]);
  assert.equal(byId(el, "lead"), null); // the orchestrator is in the list of agents
  click(el, "stop", w.cx); await settle();
  assert.deepEqual(w.calls, [["stages", "a"]]);
  el = await w.draw();
  has(el, "Press again to end its agents");
  click(el, "stop", w.cx); await settle();
  assert.deepEqual(w.calls.at(-1), ["stop", "a"]);

  const helper = await view({ part: "run" }, { terminals: [LEAD, HELPER] });
  el = await helper.draw();
  has(el, "worker-1 is waiting for your answer");
  click(el, "answer", helper.cx); click(el, "open-t1", helper.cx);
  assert.deepEqual(helper.commands, [["terminal.peek", { terminal: "t2" }], ["pane.focus", { terminal: "t1" }]]);
});

test("Run: the report when there is one, and no Stop after the end", async () => {
  const w = await view({ part: "run" }, { runs: [{ ...RUN, status: "done", text: "Fixed", ended: Date.now(), reportAt: 5 }], files: { "/runs/a/report.md": "All <b>good</b>" } });
  const el = await w.draw();
  has(el, "Report", "All <b>good</b>", "Fixed");
  assert.equal(byId(el, "stop"), null);
});

test("Run: an old run whose text wasn't kept, a space without a run", async () => {
  has(await unfolded(await view({ part: "run" }, { stages: null }), "told"), "The runbook's text wasn't kept for this run.");
  has(await (await view({ part: "run" }, { active: "s2" })).draw(), "This space has no factory run.");
});

test("Runs pane: one that is still open shows its run, whichever space is active", async () => {
  const el = await unfolded(await view({ run: "a" }, { active: "s2" }), "told");
  has(el, "Checkout fails", "Change it.", "Runs now show in their space's Run tab");
});

test("Issue: the text without raw HTML, and only web addresses open", async () => {
  const files = { "/runs/a/issue.md": "# Title\n<script>x</script>" };
  const w = await view({ part: "issue" }, { files });
  const el = await w.draw();
  has(el, "Acme/Shop#7", "<script>x</script>");
  const texts = all(el).filter((x) => x.fake.tag === "markdown");
  assert.deepEqual([texts.length, called(texts[0], "raw_html")], [1, [false]]);
  click(el, "open-issue", w.cx);
  const follow = called(texts[0], "on_link_click")[0];
  for (const url of ["https://a.example", "file:///etc/passwd", "javascript:x", "ssh://h", "--help"]) follow(url, w.cx);
  assert.deepEqual(w.calls, [["xdg-open", "https://example.com/7"], ["xdg-open", "https://a.example"]]);
  const bad = await view({ part: "issue" }, { files, runs: [{ ...RUN, issue: { ...RUN.issue, url: "file:///etc/passwd" } }] });
  assert.equal(byId(await bad.draw(), "open-issue"), null);
  has(await (await view({ part: "issue" })).draw(), "The issue's text wasn't kept.");
});

test("a run's details say which branch it started from; one without the field still shows", async () => {
  for (const part of ["run", "list"]) {
    const show = async (startedFrom) => { const w = await view({ part }, { runs: [{ ...RUN, startedFrom }] }); return part === "run" ? unfolded(w, "branch") : w.draw(); };
    has(await show("origin/release/2.4"), "Started from origin/release/2.4");
    for (const startedFrom of [null, undefined]) {
      const el = await show(startedFrom);
      has(el, "Checkout fails"); lacks(el, "Started from");
    }
  }
});

test("Past runs: opened from the foot of the Run tab, also without a run", async () => {
  for (const active of ["s1", "s2"]) {
    const w = await view({ part: "run" }, { active }), opened = [];
    host.openOverlay = (o) => { opened.push(o); };
    click(await w.draw(), "past-runs", w.cx);
    assert.deepEqual(opened, [{ mod: "runs", kind: "dialog", width: 0.8, height: 0.8, props: { part: "list" } }]);
  }
});

for (const props of [{}, { part: "list" }]) test(`Past runs ${JSON.stringify(props)}: every run, with the report and the changes of the shown one`, async () => {
  const old = { ...RUN, id: "b", dir: "/runs/b", space: "gone", gone: true, status: "done", reportAt: 1, issue: { ref: "B#1", title: "Old one" } };
  const w = await view({ ...props, overlay: "o1" }, { runs: [RUN, old], files: { "/runs/b/report.md": "Old report" } });
  let el = await w.draw();
  has(el, "Checkout fails", "Old one", "1 file changed", "orchestrator");
  click(el, "go", w.cx);
  assert.deepEqual(w.commands, [["space.select", { id: "s1" }]]);
  click(el, "run-b", w.cx);
  el = await w.draw();
  has(el, "Old report", "The worktree is gone", "Ready to go");
  assert.equal(byId(el, "go"), null); // nowhere to go
});

test("Past runs: a slow report or diff shows until a newer one has ended, and never replaces a newer one", async () => {
  const w = await view({ part: "list" }, { runs: [{ ...RUN, reportAt: 1 }], files: { "/runs/a/report.md": "First report" } });
  const reads = [], diffs = [], { exec } = host;
  const later = (list) => new Promise((done) => list.push(done));
  host.readTextFile = () => later(reads);
  host.exec = async (cmd, args) => (args[1] === "diff" ? { code: 0, stdout: JSON.stringify({ diff: await later(diffs) }), stderr: "" } : exec(cmd, args));
  const relist = async (reportAt) => {
    w.runs = [{ ...RUN, reportAt }];
    const s = globalThis[Symbol.for("herdr-factory.runs.v1")]; s.wanted = s.loadedAt + 1; w.cx.timers.find(([ms]) => ms === 2000)[1](w.cx); await settle();
  };
  const end = async (i, report, diff) => { reads[i](report); diffs[i](diff); await settle(); return w.draw(); };

  await relist(2);
  await relist(3);
  assert.deepEqual([reads.length, diffs.length], [2, 2]);
  let el = await end(0, "Report A", "diff A");
  has(el, "Report A", "diff A"); // although the next is on its way
  el = await end(1, "Report B", "diff B");
  has(el, "Report B", "diff B"); lacks(el, "Report A", "diff A");

  await relist(4);
  await relist(5);
  el = await end(3, "Report D", "diff D");
  has(el, "Report D", "diff D");
  el = await end(2, "Report C", "diff C");
  has(el, "Report D", "diff D"); lacks(el, "Report C", "diff C");
});

test("Activity: hours and minutes, two digits each, whatever the engine's locale times look like", async () => {
  const real = Date.prototype.toLocaleTimeString;
  Date.prototype.toLocaleTimeString = () => "6:05:09 PM"; // the app's engine ignores the options
  try {
    const events = [{ type: "stage", stage: "fix", state: "working", at: new Date(2026, 0, 2, 7, 4).getTime() }, { type: "finish", state: "done", at: new Date(2026, 0, 2, 18, 5, 9).getTime() }];
    const el = await (await view({ part: "list" }, { runs: [{ ...RUN, events }] })).draw();
    has(el, "07:04", "18:05"); lacks(el, "6:05:09");
  } finally { Date.prototype.toLocaleTimeString = real; }
});

test("Activity: a check, an answer and an exception in words", async () => {
  const events = [
    { type: "check", command: "npm test", code: 0, at: 1 }, { type: "check", command: "npm run lint", code: 2, at: 2 }, { type: "check", command: "make", code: null, signal: "SIGINT", at: 3 },
    { type: "check", command: "slow", code: 0, moved: true, at: 4 }, { type: "answer", text: "Go on", delivered: true, via: "button", at: 5 }, { type: "answer", text: "Once", delivered: true, via: "terminal", at: 6 },
    { type: "answer", text: "Stop", delivered: false, at: 7 }, { type: "stage", stage: "build", state: "working", exception: "q1x2", answer: "Once more", text: "again", at: 8 },
  ];
  const el = await (await view({ part: "list" }, { runs: [{ ...RUN, events }] })).draw();
  has(el, "check passed: npm test", "check failed (exit 2): npm run lint", "check failed (SIGINT): make", "check doesn't count: slow", "answered: Go on",
    "answered in the orchestrator's terminal: Once", "not sure that the answer arrived: Stop", "build working, an exception on answer q1x2 “Once more”: again");
});

test("an older run that is going comes in short: its question and buttons are there, its activity says why not", async () => {
  const old = { ...ASKS, short: true, stages: RUN.stages.map((s) => ({ ...s, text: s.text && "Begins with…" })) };
  for (const part of ["strip", "run"]) {
    const w = await view({ part }, { runs: [old], terminals: [WAITS] }), el = await w.draw();
    has(el, "Really?"); assert.ok(byId(el, "answer")); assert.ok(byId(el, "stop"));
  }
  const list = await (await view({ part: "list" }, { runs: [old] })).draw();
  has(list, "Begins with…", "Not listed for an older run that is still going"); lacks(list, "Nothing reported yet");
});

const VIEWER = { address: "t9", state: "live", labels: { "factory.view": "a" } };

test("an orchestrator without a pane: its viewer is focused, else one is opened in the run's space", async () => {
  const w = await view({ part: "run" }, { terminals: [LEAD, VIEWER, HELPER] });
  host.panes = () => [{ pane: "p9", terminal: "t9" }];
  openTerminal("t1");
  assert.deepEqual(w.commands.splice(0), [["pane.focus", { terminal: "t9" }]]);
  host.panes = () => [];
  openTerminal("t1"); openTerminal("t1"); await settle(); // one at a time
  assert.deepEqual([w.commands, sent(w)], [[], [["show", "a", "--space", "s1"]]]);
  openTerminal("t2");
  assert.deepEqual(w.commands.splice(0), [["terminal.peek", { terminal: "t2" }]]);
  const notes = [];
  host.notify = (n) => notes.push(n);
  host.exec = async () => ({ code: 1, stdout: "", stderr: "Herdr couldn't run tab.new" });
  openTerminal("t1"); await settle(); // never the peek: its Keep button gives a pane that a close ends
  assert.deepEqual([w.commands, notes.map((n) => n.body)], [[], ["Herdr couldn't run tab.new"]]);
});

test("strip: a button for an orchestrator that no pane shows", async () => {
  const w = await view({ part: "strip" });
  assert.equal(byId(await w.draw(), "lead"), null);
  host.panes = () => [];
  click(await w.draw(), "lead", w.cx); await settle();
  assert.deepEqual(sent(w), [["show", "a", "--space", "s1"]]);
  w.terminals = [LEAD, VIEWER]; host.panes = () => [{ pane: "p9", terminal: "t9" }];
  assert.equal(byId(await w.draw(), "lead"), null);
});

test("a run whose orchestrator ended has no Stop", async () => {
  for (const part of ["strip", "run"]) {
    const el = await (await view({ part }, { terminals: [{ address: "t5", state: "live" }] })).draw();
    has(el, part === "strip" ? "failed" : "ended before the run did"); assert.equal(byId(el, "stop"), null);
  }
});

test("Past runs: the orchestrator's row and Answer open it the same way", async () => {
  for (const id of ["agent-t1", "answer"]) {
    const w = await view({ part: "list", overlay: "o1" }, { terminals: [{ ...LEAD, status: "blocked" }] });
    host.panes = () => [];
    click(await w.draw(), id, w.cx); await settle();
    assert.deepEqual(w.calls.filter(([name]) => name === "show"), [["show", "a", "--space", "s1"]]);
  }
});

test("sidebar: a viewer's row has the helpers of the orchestrator it shows", () => {
  const space = { id: "s1", name: "Shop", active: true, tabs: [{ id: "tb", name: "Factory" }] };
  resetHost({
    spaces: () => [space], focused: () => null, shared: () => null,
    agents: () => [{ address: "t9", pane: "p9", space: "s1", space_name: "Shop", tab: "tb", tab_index: 0, tab_name: "Factory", status: "working", seq: 0 }],
    terminals: () => [LEAD, VIEWER, { ...HELPER, parent: "t1" }],
  });
  const rows = new AgentList(fakeCx(), false).rows(host.theme(), false);
  assert.ok(rows.some((el) => byId(el, "helper-t9-t2")));
});

test("sidebar: a Claude (ACP) session of another machine is listed under its tab there", () => {
  const tabs = [{ id: "jarvis/tb", name: "Claude (ACP)" }];
  resetHost({
    spaces: () => [{ id: "jarvis/s1", name: "Shop", machine: "jarvis", tabs }], focused: () => null, agents: () => [],
    panes: () => [{ pane: "jarvis/p1", tab: "jarvis/tb", mod: "acp-view" }],
    terminals: () => [{ address: "jarvis/t5", state: "live", status: "working", labels: { "acp-view.tab": "tb" } }, { address: "t5", state: "live", labels: { "acp-view.tab": "tb" } }],
  });
  assert.deepEqual(listAgents().map((a) => [a.address, a.pane, a.space, a.status]), [["jarvis/t5", "jarvis/p1", "jarvis/s1", "working"]]);
});

test("a run on another machine: its strip and tab, its files and commands there, and its viewer opened from here", async () => {
  const calls = [], commands = [], reads = [], cx = fakeCx(), there = { ...RUN, reportAt: 5, id: "a", space: null };
  const terminals = [{ ...LEAD, address: "jarvis/t1" }];
  resetHost({
    props: () => ({ part: "run" }), terminals: () => terminals, panes: () => [], run: (...a) => { commands.push(a); },
    machines: () => [{ name: null, layout: "ready" }, { name: "jarvis", layout: "ready" }],
    spaces: () => [{ id: "s1", folder: "/w/a", machine: null, active: false }, { id: "jarvis/s4", folder: "/w/a", machine: "jarvis", active: true }],
    readTextFile: async (path, options) => { reads.push([path, options?.on ?? null]); return "All good"; },
    exec: async (_cmd, args, { on } = {}) => {
      const out = (x) => ({ code: 0, stdout: typeof x === "string" ? x : JSON.stringify(x), stderr: "" });
      if (args[1] === "command -v node") return out("/bin/node");
      if (!on) return out({ runs: [] });
      if (args[1]?.includes("@herdr-factory")) return out("\n@herdr-factory\n/j/node\n/j/bin\n/j/app\n/home/j\n");
      const [name, ...rest] = args.slice(3);
      if (name === "list") return out({ runs: [there] });
      calls.push([name, ...rest]);
      return out(name === "viewer" ? { folder: "/w/a", argv: ["sh", "-c", "view"] } : name === "stages" ? { stages: { fix: "Change it." } } : "");
    },
  });
  const v = new Runs(); v.init(null, cx); await settle();
  v.render(cx); await settle();
  click(v.render(cx), "fold-told", cx);
  const el = v.render(cx);
  has(el, "Checkout fails", "Fixing it", "Change it.", "All good");
  assert.deepEqual([calls, reads], [[["stages", "a"]], [["/runs/a/report.md", "jarvis"]]]);
  openTerminal("jarvis/t1"); await settle();
  assert.deepEqual(calls.at(-1), ["viewer", "a"]);
  assert.deepEqual(commands, [["tab.new", { space: "jarvis/s4", name: "Factory", folder: "/w/a", argv: ["sh", "-c", "view"] }]]);
  click(el, "stop", cx); click(v.render(cx), "stop", cx); await settle();
  assert.deepEqual(calls.at(-1), ["stop", "a"]);
});
