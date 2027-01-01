// How the views of a run look: one meaning per colour, a shape of its own per state, readable text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { all, byId, called, click, fakeCx, host, resetHost, says, settle } from "../../../shared/testing/fakes.ts";
import { THEMES, faint } from "./contrast.mjs";

const { default: Runs } = await import("../main.ts");
const { mark } = await import("../../../shared/runs/ui.ts");
const { SpaceList } = await import("../../factory-side/spaces.js");

const STAGES = (at) => [["prepare", "done"], ["review", at], ["fix", "skipped"], ["deliver", "waiting"]]
  .map(([id, state]) => ({ id, state, started: state === "waiting" ? null : 1, ended: state === "done" ? 2 : null, text: id + " text" }));
const run = (id, more) => ({
  id, dir: "/runs/" + id, created: Date.now() - 60e3, status: "running", text: null, space: "s-" + id, worktree: "/w/" + id, terminal: "t-" + id, branch: "fix/" + id, base: "abcdef123",
  runbookTitle: "Fix a bug", reportAt: null, events: [{ type: "stage", stage: "review", state: "working", at: 1 }], issue: { ref: "A#" + id, title: "Title " + id, url: "https://x.test" },
  stages: STAGES("working"), ...more,
});
const answer = { delivered: true, answer: "comment", text: "Shorter", at: 3, via: "terminal", file: null };
const RUNS = {
  working: run("working"),
  needs: run("needs", { status: "needs-you", text: "Keep it?", answered: null, reviews: [{ id: "r1", title: "Specs", rev: 1, answer }] }),
  done: run("done", { status: "done", text: "Fixed", ended: Date.now() }),
  failed: run("failed", { status: "failed", text: "Tests fail", ended: Date.now(), stages: STAGES("failed") }),
  stopped: run("stopped", { status: "stopped", ended: Date.now() }),
};
const TERMINALS = [
  ...Object.keys(RUNS).map((id) => ({ address: "t-" + id, state: "live", status: id === "needs" ? "idle" : "working", labels: { "factory.run": id } })),
  ...["blocked", "working", "done", "error", "idle"].map((status) => ({ address: "h-" + status, name: status + "-1", state: "live", status, labels: { shepherd: "done" } })),
];

/** A copy of the mod with `colors` as the theme and `runs` as the list; `active`: the run whose space is shown. */
async function view(props, colors, { runs = Object.values(RUNS), active = "working", exec, files = {} } = {}) {
  const cx = fakeCx();
  resetHost({
    theme: () => colors, props: () => props, terminals: () => TERMINALS, panes: () => [{ pane: "p1", tab: "tab", terminal: "t-needs", cwd: "/w" }],
    spaces: () => Object.keys(RUNS).map((id) => ({ id: "s-" + id, folder: "/x", machine: null, active: id === active, tabs: [] })),
    readTextFile: async (path) => files[path] ?? null,
    exec: async (cmd, args) => {
      if (args[1] === "command -v node") return { code: 0, stdout: "/bin/node", stderr: "" };
      const [name] = cmd === "/bin/node" ? args.slice(1) : [cmd];
      return exec?.(name) ?? { code: 0, stdout: name === "list" ? JSON.stringify({ runs }) : name === "stages" ? '{"stages":{}}' : name === "diff" ? '{"diff":"1 file"}' : name === "reviews" ? '{"reviews":[]}' : "{}", stderr: "" };
    },
  });
  const v = new Runs(); v.init(null, cx); await settle();
  const draw = async () => { v.render(cx); await settle(); return v.render(cx); };
  return { v, cx, draw };
}
const failing = (name) => () => ({ code: 1, stdout: "", stderr: name });

const OPTIONS = {
  suggested: "bug", missing: ["The shepherd skill isn't installed."], problem: "A rebase is going on.",
  tree: { top: "/w", branch: "main", isDefault: true, changed: 4, files: ["a.txt"] },
  runbooks: [{ name: "bug", title: "Fix a bug", description: "Broken", gates: [{ title: "Specs", on: true }] }, { name: "new", title: "Feature", description: "New" }, { name: "own", title: "Mine", error: "no stages" }],
};

/** Every view in every state: [name, the tree, what it is drawn on]. */
async function trees(colors) {
  const out = [];
  const add = async (name, w, page) => out.push([name, await w.draw(), page]);
  for (const id of Object.keys(RUNS)) {
    await add("strip " + id, await view({ part: "strip" }, colors, { active: id }));
    const tab = await view({ part: "run" }, colors, { active: id });
    await add("run " + id, tab);
    const past = await view({ part: "list" }, colors);
    past.v.selected = id;
    past.v.detail.stopper.failed = { id, text: "couldn't end t5" };
    await add("past runs, " + id + " selected", past, "surface");
  }
  const stopped = await view({ part: "strip" }, colors);
  stopped.v.view.stopper.failed = { id: "working", text: "couldn't end t5" };
  await add("strip error", stopped);
  for (const part of ["strip", "run", "list"]) await add(part + " without a list", await view({ part }, colors, { exec: (name) => (name === "list" ? failing("disk on fire")() : null) }), part === "list" ? "surface" : "background");
  await add("no run", await view({ part: "run" }, colors, { active: "none" }));
  await add("issue", await view({ part: "issue" }, colors));
  await add("hand band", await view({ part: "hand" }, colors));

  for (const options of [OPTIONS, { ...OPTIONS, missing: [], problem: null, tree: { ...OPTIONS.tree, changed: 0 }, runbooks: [{ ...OPTIONS.runbooks[0], gatesError: "gates.json is broken" }] }]) {
    const w = await view({ part: "handover", space: "s-working" }, colors, { exec: (name) => (name === "options" ? { code: 0, stdout: JSON.stringify(options), stderr: "" } : null) });
    w.v.view.onDefault = true;
    w.v.view.goal.set_value("x".repeat(4001));
    w.v.view.error = "That branch is gone.";
    await add("handover", w, "surface");
  }

  const specs = { id: "r1", gate: "specs", rev: 1, title: "Specs", doc: "specs.md", note: "First", at: 1 };
  const waits = run("needs", { status: "needs-you", answered: null, review: specs, reviews: [specs] });
  const windows = {
    open: [waits, {}],
    approved: [{ ...waits, reviews: [{ ...specs, answer: { ...answer, answer: "approved" } }] }, {}],
    "not sure": [{ ...waits, reviews: [{ ...specs, answer: { ...answer, delivered: false } }] }, {}],
    "a newer one": [waits, { shown: { ...specs, id: "r0", rev: 0 } }],
    "no document": [waits, { doc: { problem: "The document isn't there" } }],
    "a history that failed": [waits, { pastError: "node broke" }],
  };
  for (const [name, [r, state]] of Object.entries(windows)) {
    const w = await view({ part: "review", run: "needs" }, colors, { runs: [r], files: { "/runs/needs/specs.md": "# Specs" } });
    await w.draw();
    Object.assign(w.v.view, state);
    w.v.view.commenting = true;
    w.v.view.comment.set_value("x".repeat(8001));
    await add("review, " + name, w, "surface");
  }

  // The sidebar's run line, in a row that is selected and one that isn't.
  const list = new SpaceList(fakeCx(), false);
  for (const id of Object.keys(RUNS)) for (const on of [true, false]) {
    const line = list.runLine({ kind: id, word: id === "needs" ? "asks you" : id, bars: STAGES(id === "done" ? "done" : id).map((s) => ({ id: s.id, state: s.state })) }, colors, 24, on);
    const row = globalThis.fakeElement("div").text_color(colors.foreground).child(line);
    out.push([`sidebar ${id}${on ? ", selected" : ""}`, on ? row.bg(colors.selected) : row, "chrome"]);
  }
  return out;
}

for (const [theme, colors] of THEMES) test(`${theme}: every text reads, every mark and bar shows`, async () => {
  const found = [];
  for (const [name, tree, page] of await trees(colors)) {
    found.push(...faint(tree, colors, page).map((x) => `${name}: ${x}`));
  }
  assert.deepEqual(found, []);
});

test("the contrast check finds what is too faint: an old look, a later colour, a field's text, a pulse's low point", () => {
  const [, colors] = THEMES.find(([name]) => name === "paper"), div = () => globalThis.fakeElement("div");
  assert.equal(faint(div().child(div().h(4).bg(colors.border)), colors).length, 1);
  assert.equal(faint(div().bg(colors.selected).text_color(colors.dim).child("deliver"), colors).length, 1);
  assert.equal(faint(div().bg(colors.selected).text_color(colors.muted).child("1 min"), colors, "chrome").length, 1);
  assert.equal(faint(div().bg(colors.background).bg(colors.blocked).text_color(colors.muted).child("On"), colors).length, 1); // muted on the fill that counts
  assert.equal(faint(div().text_color(colors.foreground).text_color(colors.dim).bg(colors.selected).child("Off"), colors).length, 1);
  assert.equal(faint(globalThis.fakeElement("input").bg(colors.background).text_color(colors.border), colors).length, 1);
  const dot = (from) => div().bg(colors.selected).child(div().loop("opacity", { from }).text_color(colors.working).child("●"));
  assert.deepEqual([0.35, 0.8].map((from) => faint(dot(from), colors).length), [1, 0]);
});

const STATES = ["needs", "working", "done", "failed", "stopped"];
test("each of the five states has a mark of its own, and working alone pulses", () => {
  const colors = THEMES[0][1];
  assert.equal(new Set(STATES.map((kind) => says(mark(colors, kind)))).size, 5);
  assert.deepEqual(STATES.filter((kind) => called(mark(colors, kind), "loop")), ["working"]);
});

test("only the run that needs the person has a filled box; a failed one has no coloured border or line", async () => {
  const colors = THEMES[0][1];
  for (const part of ["strip", "run", "list"]) for (const id of STATES) {
    const w = await view({ part }, colors, { runs: [RUNS[id]], active: id });
    const tree = await w.draw(), elements = all(tree);
    const sign = { needs: "!", working: "●", done: "✓", failed: "✕", stopped: "–" }[id];
    assert.ok(elements.some((x) => says(x) === sign), `${part} ${id} has its mark`);
    const panels = elements.filter((x) => called(x, "bg")?.[0] === colors.blocked && !/^!?$/.test(says(x)));
    assert.equal(panels.length, id === "needs" ? 1 : 0, `${part} ${id}`);
    for (const x of elements) {
      if (id !== "needs") assert.notEqual(called(x, "border_color")?.[0], colors.blocked, `${part} ${id}`);
      if (called(x, "text_color")?.[0] === colors.blocked) assert.equal(says(x), "✕", `${part} ${id}`);
    }
    if (part === "list") assert.ok(byId(tree, "run-" + id));
  }
});

test("the sidebar's run line: a mark or a word per state, and only asks you is filled", () => {
  const colors = THEMES[0][1], list = new SpaceList(fakeCx(), false);
  const lines = STATES.map((kind) => list.runLine({ kind, word: kind === "needs" ? "asks you" : "review", bars: [] }, colors, 24, false));
  assert.deepEqual(lines.map(says), ["asks you", "●\nreview", "✓\nreview", "✕\nreview", "–\nreview"]);
  assert.deepEqual(lines.map((line) => all(line).filter((x) => called(x, "bg")?.[0] === colors.blocked).map(says)), [["asks you"], [], [], [], []]);
});

test("a stage that nobody works on any more shows the run's state, in the Run tab and the details", async () => {
  const colors = THEMES[0][1];
  for (const [id, sign, word] of [["needs", "!", "asks you"], ["stopped", "–", "stopped"], ["failed", "✕", "failed"], ["working", "●", null]]) {
    const stages = STAGES("working"), r = { ...RUNS[id], stages };
    for (const part of ["run", "list"]) {
      const tree = await (await view({ part }, colors, { runs: [r], active: id })).draw(), row = byId(tree, `stage-${id}review`);
      // The Run tab lists finished stages. The one being worked on is what the state box says; the selected one that the box leaves out has a row.
      if (part === "run" && id === "working") assert.equal(row, null, "its text is in the box");
      else {
        assert.ok(all(row).some((x) => says(x) === sign), `${part} ${id}: ${says(row)}`);
        // The text of the stage that the run's state says already isn't said again.
        assert.equal(says(row).includes("review text"), id !== "working", `${part} ${id}: ${says(row)}`);
        if (word) assert.ok(says(row).includes(word), says(row));
      }
      assert.ok(says(tree).includes("review text") || id !== "working", "the working text shows once");
      assert.ok(says(byId(tree, `stage-${id}fix`)).startsWith("○\n"), "skipped isn't stopped");
      assert.ok(says(byId(tree, `stage-${id}fix`)).includes("skipped · fix text"));
    }
  }
});

test("a failed run says so beside its reason; what couldn't be read is an error line", async () => {
  const colors = THEMES[0][1];
  for (const part of ["run", "list"]) {
    const w = await view({ part }, colors, { runs: [RUNS.failed], active: "failed" });
    assert.ok(says(await w.draw()).includes("failed · Tests fail"), part);
    const bare = await view({ part }, colors, { runs: [{ ...RUNS.failed, text: null }], active: "failed" });
    const lines = says(await bare.draw()).split("\n"); // the ref is "A#failed"
    assert.ok(lines.some((x) => x.endsWith("Failed")) && !lines.some((x) => /(^| )failed · Failed$/.test(x)), part);
    const lower = says(await (await view({ part }, colors, { runs: [{ ...RUNS.failed, text: "failed" }], active: "failed" })).draw()).split("\n");
    assert.ok(lower.some((x) => x.endsWith("failed")) && !lower.some((x) => /(^| )failed · failed$/.test(x)), part);
    const broken = await view({ part }, colors, { runs: [RUNS.working], exec: (name) => (name === "stages" || name === "diff" ? failing("node broke")() : null) });
    if (part === "run") click(await broken.draw(), "fold-told", broken.cx); // the runbook's text is under a fold
    const tree = await broken.draw(), why = part === "run" ? "node broke" : "Couldn't count the changes";
    assert.ok(all(tree).some((x) => says(x) === "✕\n" + why), `${part}: ${says(tree)}`);
  }
});

test("a selected hand-over choice has the border of the others, filled with selected", async () => {
  const colors = THEMES[0][1];
  const w = await view({ part: "handover", space: "s-working" }, colors, { exec: (name) => (name === "options" ? { code: 0, stdout: JSON.stringify(OPTIONS), stderr: "" } : null) });
  const tree = await w.draw();
  for (const [on, off] of [["existing-draft", "existing-keep"], ["runbook-bug", "runbook-new"]]) {
    assert.deepEqual(called(byId(tree, on), "border_color"), called(byId(tree, off), "border_color"));
    assert.deepEqual(called(byId(tree, on), "bg"), [colors.selected]);
  }
});

test("text comes in four sizes: 12 details, 13 text, 15 headings and questions, 20 titles", () => {
  for (const mod of ["runs", "factory"]) {
    const dir = new URL(`../../${mod}/`, import.meta.url);
    for (const file of readdirSync(dir, { recursive: true }).filter((f) => /\.[jt]s$/.test(f) && !f.endsWith(".d.ts") && !f.startsWith("test/")))
      for (const [call, size] of readFileSync(new URL(file, dir), "utf8").matchAll(/text_size\(([^)]*)\)/g))
        assert.ok(["12", "13", "15", "20"].includes(size), `${mod}/${file}: ${call}`);
  }
});
