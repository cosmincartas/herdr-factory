// The Run and Issue tabs and an old Runs pane, drawn from the exported view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, resetHost, says, settle } from "./fakes.mjs";

const { default: Runs } = await import("../main.js");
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
const has = (el, ...texts) => { for (const x of texts) assert.ok(says(el).includes(x), `says "${x}":\n${says(el)}`); };
const lacks = (el, ...texts) => { for (const x of texts) assert.ok(!says(el).includes(x), `doesn't say "${x}"`); };

test("Run: the current stage with its text and result, no agents, and any stage by a click", async () => {
  const w = await view({ part: "run" }, { terminals: [LEAD, { ...HELPER, status: "working" }] });
  let el = await w.draw();
  has(el, "Checkout fails", "Acme/Shop#7 · Fix a bug", "prepare", "Ready to go", "Fixing it", "Change it.", "in progress");
  lacks(el, "Read it.", "worker-1", "Report");
  click(el, "stage-aprepare", w.cx);
  el = await w.draw();
  has(el, "Read it.", "Result"); lacks(el, "Change it.");
  click(el, "stage-afix", w.cx); // the current one: follow the run again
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
  assert.equal(byId(el, "lead"), null);
  click(el, "stop", w.cx); await settle();
  assert.deepEqual(w.calls, [["stages", "a"]]);
  el = await w.draw();
  has(el, "Press again to end its agents");
  click(el, "stop", w.cx); await settle();
  assert.deepEqual(w.calls.at(-1), ["stop", "a"]);

  const helper = await view({ part: "run" }, { terminals: [LEAD, HELPER] });
  el = await helper.draw();
  has(el, "worker-1 is waiting for your answer");
  click(el, "answer", helper.cx); click(el, "lead", helper.cx);
  assert.deepEqual(helper.commands, [["terminal.peek", { terminal: "t2" }], ["pane.focus", { terminal: "t1" }]]);
});

test("Run: the report when there is one, and no Stop after the end", async () => {
  const w = await view({ part: "run" }, { runs: [{ ...RUN, status: "done", text: "Fixed", ended: Date.now(), reportAt: 5 }], files: { "/runs/a/report.md": "All <b>good</b>" } });
  const el = await w.draw();
  has(el, "Report", "All <b>good</b>", "Fixed");
  assert.equal(byId(el, "stop"), null);
});

test("Run: an old run whose text wasn't kept, a space without a run", async () => {
  has(await (await view({ part: "run" }, { stages: null })).draw(), "The runbook's text wasn't kept for this run.");
  has(await (await view({ part: "run" }, { active: "s2" })).draw(), "This space has no factory run.");
});

test("Runs pane: one that is still open shows its run, whichever space is active", async () => {
  const el = await (await view({ run: "a" }, { active: "s2" })).draw();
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

test("Factory runs window: every run, with the report and the changes of the shown one", async () => {
  const old = { ...RUN, id: "b", dir: "/runs/b", space: "gone", gone: true, status: "done", reportAt: 1, issue: { ref: "B#1", title: "Old one" } };
  const w = await view({}, { runs: [RUN, old], files: { "/runs/b/report.md": "Old report" } });
  let el = await w.draw();
  has(el, "Checkout fails", "Old one", "1 file changed", "orchestrator");
  click(el, "run-b", w.cx);
  el = await w.draw();
  has(el, "Old report", "The worktree is gone");
});
