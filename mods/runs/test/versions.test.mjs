// The helper of another machine can be older or newer than these views: its runs still show, through the store, in the
// strip and in the details. And what it answers to the other commands is looked at before it is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, fakeCx, host, resetHost, says, settle } from "../../../shared/testing/fakes.ts";

const { default: Runs } = await import("../main.js");
const { RunDetail } = await import("../../../shared/runs/detail.ts");
const { runsError, runsNow } = await import("../../../shared/runs/store.ts");
const { openTerminal } = await import("../../../shared/runs/ui.ts");

// Without any of the optional fields of `Run` but its issue, which every version lists.
const OLD = {
  id: "a", created: Date.now() - 60e3, runbook: "bug", runbookTitle: "Fix a bug", status: "running", text: null, ended: null,
  issue: { key: "github:Acme/Shop#7", ref: "Acme/Shop#7", title: "Checkout fails" },
  stages: [{ id: "prepare", state: "done", started: 1, ended: 2, text: "Ready to go" }, { id: "fix", state: "working", started: 2, ended: null, text: "Fixing it" }],
  events: [{ type: "stage", stage: "fix", state: "working", at: 2 }],
  repo: "/r", worktree: "/w/a", branch: "fix-7", base: "0123", terminal: "t1", space: "s1", dir: "/runs/a", reportAt: null, gone: false,
};
const LEAD = { address: "t1", state: "live", status: "working", labels: { "factory.run": "a" } };

/** The strip of the shown space, over a helper that prints `runs` and `answers[command]`. */
async function strip(runs, answers = {}) {
  const w = { calls: [], notes: [], cx: fakeCx() };
  resetHost({
    props: () => ({ part: "strip" }), terminals: () => [LEAD], spaces: () => [{ id: "s1", folder: "/w/a", machine: null, active: true }], notify: (n) => { w.notes.push(n); },
    exec: async (cmd, args) => {
      if (args[1] === "command -v node") return { code: 0, stdout: "/bin/node", stderr: "" };
      const name = cmd === "/bin/node" ? args[1] : cmd;
      w.calls.push(name);
      const answer = name === "list" ? { runs } : answers[name];
      return { code: 0, stdout: answer === undefined ? "" : JSON.stringify(answer), stderr: "" };
    },
  });
  const v = new Runs(); v.init(null, w.cx); await settle();
  w.strip = () => v.render(w.cx);
  w.details = async () => {
    const detail = new RunDetail(() => {}, () => {}), [r] = runsNow();
    detail.load(r, w.cx); await settle();
    return detail.draw(host.theme(), r, host.terminals());
  };
  return w;
}
const has = (el, ...texts) => { for (const x of texts) assert.ok(says(el).includes(x), `says "${x}":\n${says(el)}`); };

test("a run as an older version lists it shows in the strip and in its details", async () => {
  const w = await strip([OLD], { diff: { diff: "1 file changed" } });
  assert.deepEqual(runsNow(), [OLD]); // nothing is added or changed
  has(w.strip(), "Checkout fails", "Acme/Shop#7", "Fix a bug · 1 min", "prepare", "fix", "Stop");
  const el = await w.details();
  has(el, "Checkout fails", "Acme/Shop#7 · Fix a bug", "Fixing it", "Ready to go", "fix-7", "1 file changed", "fix working");
  assert.ok(!says(el).includes("Approvals"));
  assert.ok(!w.calls.includes("reviews")); // it has no history to read
});

test("a newer version's status, stage state and event show too; what isn't a run is left out", async () => {
  const run = { ...OLD, status: "paused", stages: [OLD.stages[0], { ...OLD.stages[1], state: "parked", text: "Parked for now" }], events: [{ type: "moved", at: 3, text: "to another branch" }] };
  const w = await strip([null, "x", { created: 1 }, run], { diff: { diff: null } });
  assert.deepEqual([runsError(), runsNow()], ["", [run]]);
  has(w.strip(), "Checkout fails", "prepare", "fix");
  assert.ok(byId(w.strip(), "strip-stage-fix"));
  has(await w.details(), "Checkout fails", "Parked for now", "moved: to another branch", "Couldn't count the changes");
});

test("an answer that isn't what was asked for isn't used", async () => {
  const w = await strip([{ ...OLD, reviewsVersion: 1 }], { reviews: { reviews: "none" }, diff: {}, viewer: {} });
  has(await w.details(), "Couldn't read all of them: runs.mjs printed no reviews", "Couldn't count the changes");
  host.panes = () => [];
  runsNow()[0].machine = "jarvis"; // its viewer is asked for
  openTerminal("t1"); await settle();
  assert.deepEqual(w.notes.map((n) => n.body), ["runs.mjs didn't say what opens a viewer"]);
});

const LISTED = { id: "specs-1", gate: "specs", rev: 1, title: "Specs", answer: { delivered: true, at: 1, answer: "approved" } };

test("a history as an older or a newer version answers it shows whole", async () => {
  const older = { ...LISTED, answer: { delivered: true, at: 1, answer: "approved" } }; // no `text`, `via` or `file`
  const newer = { ...LISTED, id: "plan-1", gate: "plan", title: "Plan", weight: 2, answer: { delivered: true, at: 2, answer: "deferred", text: null, file: "reviews/plan-1.answer.md", via: "voice", by: "x" } };
  const open = { ...LISTED, id: "plan-2", gate: "plan", rev: 2, title: "Plan", answer: null };
  const unsure = { ...LISTED, id: "code-1", gate: "code", title: "Code", answer: { option: null, text: null, delivered: false, at: 3, claimed: false } };
  const w = await strip([{ ...OLD, reviewsVersion: 1 }], { reviews: { reviews: [older, newer, open, unsure] }, diff: { diff: null } });
  const el = await w.details();
  has(el, "Specs, revision 1: approved", "Plan, revision 1: commented", "Code, revision 1: not sure that the answer arrived");
  assert.ok(!says(el).includes("Couldn't read all of them"));
});

test("a history with a review that can't be shown is an error, and the listed reviews stay", async () => {
  const bad = [
    {},
    { ...LISTED, answer: { answer: "approved", delivered: "false", at: 1 } },
    { ...LISTED, answer: { answer: "approved", delivered: true } },
    { ...LISTED, answer: { answer: "comment", delivered: true, at: 1, text: { all: "no" } } },
    { ...LISTED, answer: "approved" },
    { ...LISTED, answer: { answer: "comment", delivered: true, at: 1, claimed: "false" } },
    { ...LISTED, answer: { answer: "comment", delivered: true, at: 1, file: { name: "no" } } },
    { ...LISTED, id: undefined },
    { ...LISTED, title: undefined },
    { ...LISTED, rev: undefined },
  ];
  for (const review of bad) {
    const listed = { ...LISTED, answer: { delivered: true, at: 1, answer: "comment", text: "Shorter" } };
    const w = await strip([{ ...OLD, reviewsVersion: 1, reviews: [listed] }], { reviews: { reviews: [LISTED, review] }, diff: { diff: null } });
    const el = await w.details();
    has(el, "Couldn't read all of them: runs.mjs printed no reviews", "Specs, revision 1: commented", "Shorter");
    assert.ok(!says(el).includes("approved"), JSON.stringify(review));
  }
});

test("a list without runs is an error that says so", async () => {
  await strip(undefined);
  assert.deepEqual([runsError(), runsNow()], ["runs.mjs printed no list of runs", null]);
});
