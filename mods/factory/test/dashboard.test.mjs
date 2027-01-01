// The Dashboard: every run on a board with a column per state, its filters, search and keys, Answer, and
// the selected run's details.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, file, hold, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const NOW = Date.now(), MIN = 60e3, HOUR = 60 * MIN;
const STAGES = (at = "working") => [{ id: "prepare", state: "done", started: 1, ended: 2, text: "Ready" }, { id: "review", state: at, started: 2, ended: null, text: null }, { id: "deliver", state: "waiting", started: null, ended: null, text: null }];
const run = (id, more) => ({
  id, dir: "/runs/" + id, created: NOW - HOUR, status: "running", text: null, ended: null, space: "gone-" + id, worktree: "/w/" + id, repo: "/code/app", branch: "fix/" + id,
  terminal: "t-" + id, runbook: "bug", runbookTitle: "Fix a bug", reportAt: null, events: [], stages: STAGES(), issue: { ref: "A#" + id, title: "Title " + id, url: "https://example.com/" + id }, ...more,
});
const lead = (id, more) => ({ address: "t-" + id, state: "live", status: "working", labels: { "factory.run": id }, ...more });
const QUESTION = "Remove it silently,\nor show a message? " + "Really? ".repeat(40);
const asks = (id, more) => run(id, { status: "needs-you", text: QUESTION, asked: 5, options: [], answered: null, ...more });
const done = (id, ago, more) => run(id, { status: "done", text: "Fixed", ended: NOW - ago, ...more });

const APP = repo("/code/app"), LIB = repo("/code/lib");

/** The screen on the Dashboard, with these runs and terminals. */
async function open({ runs = [], terminals = [], projects = [project("app"), project("lib")], folders = { "/code/app": APP, "/code/lib": LIB }, more = {}, helper, files = {}, before } = {}) {
  const w = world({ files: { [FILE]: file(...projects), ...files }, folders, more });
  w.runs = runs;
  w.terminals = terminals;
  w.helper = (args) => helper?.(args) ?? { code: 0, stdout: args[1] === "diff" ? '{"diff":"no changes yet"}' : "" };
  const did = []; // what the screen did to the window, in order
  Object.assign(host, {
    props: () => ({ overlay: "o1" }), terminals: () => w.terminals, panes: () => [{ pane: "p1", tab: "tab1", terminal: "t-a" }],
    closeOverlay: () => did.push("close"), run: (...a) => did.push(a),
  });
  const cx = fakeCx(), view = new Factory(), timers = [];
  cx.bind_keys = () => {};
  cx.timer.every = (ms, f) => { timers.push([ms, f]); return { cancel() {} }; };
  before?.(); // to watch or hold what opening does
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const $ = (id) => byId(draw(), id);
  const tap = async (id) => { assert.ok($(id), "no " + id); click(draw(), id, cx); await settle(); };
  const text = (id) => ($(id) ? says($(id)) : null);
  const ids = (re, within = "dashboard") => ($(within) ? all($(within)) : []).map((x) => called(x, "id")?.[0]).filter((id) => re.test(id ?? ""));
  /** The cards of each column, by run id, top down. */
  const board = () => Object.fromEntries(["needs", "working", "ready", "ended"].map((c) => [c, ids(/^card-/, "column-" + c).map((id) => id.slice(5))]));
  const heads = () => ids(/^head-/).map(text);
  const selected = () => text("run-detail")?.split("\n")[0] ?? null;
  const key = async (name) => { called($("factory"), "on_key_down")[0]({ key: name }, cx); await settle(); };
  const escape = async () => { view.escape(cx); await settle(); };
  const search = () => all($("run-search-field")).find((x) => x.fake.tag === "input").fake.args[0];
  const find = async (words) => { search().set_value(words); await settle(); };
  const choose = async (option) => { called($("run-projects"), "on_open_change")[0](true, cx); await tap(option); };
  /** What the board and each column were told to scroll to, from now on. */
  const scrolls = () => {
    const seen = [];
    view.dashboard.pairScroll.scroll_to_item = (i) => seen.push(["pair", i]);
    view.dashboard.boardScroll.scroll_to_item = (i) => seen.push(["board", i]);
    for (const [id, handle] of Object.entries(view.dashboard.scrolls)) handle.scroll_to_item = (i) => seen.push([id, i]);
    return seen;
  };
  /** The board's column was laid out this wide. */
  const resize = async (width) => { called($("run-column"), "on_size_change")[0]({ width, height: 600 }, cx); await settle(); };
  const every = async (ms) => { for (const [n, f] of timers) if (n === ms) f(cx); await settle(); };
  /** The runs' files changed: the next list brings `next`. */
  const relist = async (next) => { w.runs = next; const s = globalThis[Symbol.for("herdr-factory.runs.v1")]; s.wanted = s.loadedAt + 1; await every(2000); };
  const helped = () => w.commands.filter((c) => c[0] === "/usr/bin/node" && c[2] !== "list").map((c) => c.slice(2));
  return { w, cx, view, did, draw, $, tap, text, ids, board, heads, selected, scrolls, key, escape, search, find, choose, resize, every, relist, helped };
}

// Needs you (two), working, ready to push, and ended by finishing, failing, stopping and a dead orchestrator.
const MIXED = () => ({
  runs: [
    run("w", { created: NOW - 72 * MIN }),
    asks("a", { created: NOW - 2 * HOUR }),
    asks("b", { created: NOW - HOUR, repo: "/code/lib" }),
    done("p", 4 * HOUR, { created: NOW - 5 * HOUR }),
    done("d", 3 * HOUR, { created: NOW - 4 * HOUR, gone: true }),
    run("f", { status: "failed", text: "Tests fail", ended: NOW - 2 * HOUR, created: NOW - 9 * HOUR }),
    run("s", { status: "stopped", ended: NOW - 5 * HOUR }),
    run("x", { created: NOW - 8 * HOUR, events: [{ type: "stage", stage: "review", state: "working", at: NOW - 30 * MIN }] }),
  ],
  terminals: [lead("w"), lead("a", { status: "idle" }), lead("b", { status: "idle" })],
});

/** A list of `n` ended runs, e0 the latest. */
const ended = (n, more) => Array.from({ length: n }, (_, i) => run("e" + i, { status: "stopped", ended: NOW - (i + 1) * MIN, ...more }));

test("four columns with their counts, each its own scroll; Ready to push is done, with a deliver stage and a worktree", async () => {
  const s = await open(MIXED());
  assert.deepEqual(s.heads(), ["Needs you 2", "Working 1", "Ready to push 1", "Ended 4"]);
  assert.deepEqual(s.board(), { needs: ["b", "a"], working: ["w"], ready: ["p"], ended: ["x", "f", "d", "s"] });
  for (const c of ["needs", "working", "ready", "ended"]) assert.ok(called(s.$("cards-" + c), "overflow_y_scrollbar"), c);
  const noDeliver = STAGES().slice(0, 2);
  const only = await open({ runs: [done("i", HOUR, { stages: noDeliver }), done("p", HOUR), done("g", 2 * HOUR, { gone: true })] });
  assert.deepEqual(only.board(), { needs: [], working: [], ready: ["p"], ended: ["i", "g"] });
  assert.match(only.text("card-i"), /(^|\n)done · Fixed/);
  assert.match(only.text("card-g"), /(^|\n)done · Fixed/);
});

test("Needs you and Working are newest first by start, Ready to push and Ended by end", async () => {
  const s = await open({ runs: [done("p", 2 * HOUR, { created: NOW }), done("q", HOUR, { created: NOW - 9 * HOUR }), run("v", { created: NOW - 2 * HOUR }), run("w")], terminals: [lead("v"), lead("w")] });
  assert.deepEqual(s.board(), { needs: [], working: ["w", "v"], ready: ["q", "p"], ended: [] });
});

test("a card: project, reference, runbook, time, title, a bar per stage, the state and its button; the question in full", async () => {
  const s = await open(MIXED());
  const card = s.text("card-a");
  for (const x of ["Title a", "A#a · Fix a bug", "2 h 0 min", "review · " + QUESTION, "Answer", "Go to its space"]) assert.ok(card.includes(x), x);
  assert.match(s.text("card-w"), /app\n1 h 12 min\nA#w · Fix a bug\nTitle w\nreview · Working on review\nGo to its space/);
  assert.match(s.text("card-p"), /4 h ago\nA#p · Fix a bug\nTitle p\nready to push · Fixed\n/);
  assert.match(s.text("card-x"), /30 min ago\nA#x · Fix a bug\nTitle x\n✕\nfailed · The orchestrator's terminal ended before the run did/);
  assert.match(s.text("card-s"), /(^|\n)stopped(\n|$)/);
  assert.equal(all(s.$("card-w")).filter((x) => called(x, "h")?.[0] === 4).length, 3, "a bar per stage");
  assert.ok(!called(s.$("run-state:a"), "truncate"), "the question is wrapped");
  assert.ok(called(s.$("run-state:x"), "truncate"));
  assert.deepEqual(called(s.$("run-state:x"), "tooltip"), ["failed · The orchestrator's terminal ended before the run did"]);
  assert.deepEqual(called(s.$("run-state:a"), "bg"), ["<blocked>"], "Needs you stands out: its question is filled");
  assert.equal(called(s.$("run-state:w"), "bg"), undefined);
});

test("a card never cuts its reference; the project may be cut", async () => {
  const s = await open({ runs: [done("d", HOUR)] });
  const line = (words) => all(s.$("card-d")).find((x) => called(x, "child")?.[0] === words);
  assert.ok(called(line("app"), "truncate"));
  assert.ok(line("A#d · Fix a bug") && !called(line("A#d · Fix a bug"), "truncate"));
});

test("a card without a button has no row for them", async () => {
  const s = await open({ runs: [done("d", HOUR), done("g", HOUR, { gone: true })] });
  const rows = (id) => all(s.$("card-" + id)).filter((x) => called(x, "flex_wrap")).length;
  assert.deepEqual([rows("d"), rows("g")], [1, 0]);
});

test("small windows: the board keeps a column and some height; details and board scroll sideways together", async () => {
  const s = await open({ ...MIXED(), projects: [] });
  const above = s.$("run-above");
  assert.ok(byId(above, "run-filters") && byId(above, "empty-add"), "filters and offer are above the board");
  for (const call of ["max_h_1_2", "overflow_y_scroll"]) assert.ok(called(above, call), call);
  assert.ok(called(above, "min_h")[0] >= 30, "about a row of filters stays, however low the window");
  const body = s.$("run-body");
  assert.ok(called(body, "flex_basis")[0] > 100 && called(body, "min_h")[0] === 0, "the board's least height, which gives way");
  assert.ok(called(above, "flex_shrink")[0] > called(body, "flex_shrink")[0], "after what is above it");
  await s.tap("card-w");
  const pair = s.$("run-pair");
  assert.ok(called(pair, "overflow_x_scroll") && byId(pair, "run-column") && byId(pair, "run-side"));
  assert.ok(called(s.$("run-column"), "min_w")[0] >= called(s.$("column-working"), "min_w")[0]);
  assert.equal(called(s.$("run-side"), "w")[0], 400);
  assert.equal(called(s.$("run-side"), "min_w")[0], 320);
  assert.ok(!called(s.$("run-side"), "flex_none"), "it may shrink");
});

test("the board's least width holds only beside the details; a column's always does", async () => {
  const s = await open(MIXED());
  const least = () => [called(s.$("run-column"), "min_w")[0], called(s.$("column-ended"), "min_w")[0]];
  const [, column] = least();
  assert.deepEqual(least(), [0, column], "alone, the board shrinks with the window and scrolls inside");
  await s.tap("card-w");
  assert.deepEqual(least(), [column, column]);
  await s.tap("run-detail-close");
  assert.deepEqual(least(), [0, column]);
});

// The host's own scrolling is stopped by a handler on the element that scrolls: it is on a parent.
test("the wheel is held around what scrolls, not on it", async () => {
  const s = await open(MIXED());
  await s.tap("card-w");
  const tree = s.draw();
  for (const id of ["cards-ended", "run-board", "run-detail"]) {
    assert.ok(!called(byId(tree, id), "on_scroll_wheel"), id);
    const around = all(tree).find((x) => called(x, "on_scroll_wheel") && called(x, "child")?.[0] === byId(tree, id));
    assert.ok(around, "nothing holds the wheel of " + id);
  }
});

test("columns keep a minimum width and the board scrolls sideways; cards are not squeezed", async () => {
  const s = await open(MIXED());
  assert.ok(called(s.$("run-board"), "overflow_x_scroll") && called(s.$("run-board"), "track_scroll"));
  for (const c of ["needs", "working", "ready", "ended"]) assert.ok(called(s.$("column-" + c), "min_w")[0] >= 240, c);
  assert.ok(called(s.$("card-w"), "flex_none"));
});

test("Ended shows 10, the count is of all, Show all shows the rest until the Dashboard is left", async () => {
  const s = await open({ runs: ended(13) });
  assert.equal(s.board().ended.length, 10);
  assert.equal(s.text("head-ended"), "Ended 13");
  assert.equal(s.text("show-all"), "Show all 13");
  await s.find("title e12");
  assert.deepEqual(s.board().ended, ["e12"], "the search looks at all runs");
  assert.equal(s.$("show-all"), null);
  await s.find("");
  await s.tap("show-all");
  assert.equal(s.board().ended.length, 13);
  assert.equal(s.$("show-all"), null);
  await s.find("title");
  assert.equal(s.board().ended.length, 13, "a filter keeps it");
  await s.tap("nav-dashboard");
  assert.equal(s.board().ended.length, 13);
  await s.tap("project-app");
  await s.tap("nav-dashboard");
  assert.equal(s.board().ended.length, 10);
  const ten = await open({ runs: ended(10) });
  assert.equal(ten.$("show-all"), null);
});

test("Answer: only when a terminal waits; it closes the Factory, then opens that terminal", async () => {
  const s = await open(MIXED());
  assert.equal(s.$("answer-x"), null, "its orchestrator's terminal ended");
  assert.equal(s.$("answer-w"), null);
  await s.tap("answer-a");
  assert.deepEqual(s.did, ["close", ["pane.focus", { terminal: "t-a" }]]);
  host.panes = () => [];
  s.did.length = 0;
  await s.tap("answer-a");
  const shown = () => s.helped().filter(([c]) => c === "show");
  assert.deepEqual([s.did, shown()], [["close"], [["show", "a"]]], "its pane was closed: a viewer again");
  await s.tap("card-a");
  s.did.length = 0;
  await s.tap("answer");
  assert.deepEqual([s.did, shown().length], [["close"], 2], "the details' Answer too");
  assert.deepEqual(s.helped().filter(([c]) => c === "answer"), [], "nothing is typed for the person");
});

test("a run at an approval gate: the gate, and Review in place of Answer, which opens over the screen", async () => {
  const review = { id: "specs-1", gate: "specs", rev: 1, title: "Specs", file: "criteria.md", doc: "reviews/specs-1.md", note: "first", at: 5 };
  const at = asks("a", { text: "Specs waits for your approval", review, reviews: [{ ...review, answer: null }] });
  const s = await open({ runs: [at], terminals: [lead("a", { status: "done" })] });
  const opened = [];
  host.openOverlay = (spec) => opened.push(spec);
  assert.deepEqual(s.board().needs, ["a"]);
  assert.match(s.text("card-a"), /review · Specs waits for your approval\nReview/);
  assert.equal(s.$("answer-a"), null);
  const card = () => byId(s.draw(), "card-a");
  click(card(), "review", s.cx);
  await s.tap("card-a");
  assert.equal(s.$("answer"), null, "nor in the details");
  click(byId(s.draw(), "run-detail"), "review", s.cx);
  assert.deepEqual(opened.map((o) => [o.mod, o.kind, o.modal, o.props]), Array(2).fill(["runs", "dialog", true, { part: "review", run: "a", under: "o1" }]));
  assert.deepEqual(s.did, [], "the screen stays");
});

test("Go to its space: goes there and closes; not offered when space and worktree are gone", async () => {
  const s = await open(MIXED());
  assert.equal(s.$("go-d"), null);
  await s.tap("go-w");
  assert.deepEqual(s.did, [["space.new", { folder: "/w/w", machine: "" }], "close"]);
  s.did.length = 0;
  host.spaces = () => [{ id: "gone-d", tabs: [], folder: "/w/d" }];
  await s.tap("go-d");
  assert.deepEqual(s.did, [["space.select", { id: "gone-d" }], "close"]);
});

test("Go to its space: whether the worktree is there is looked at when the Dashboard loads, not by the poll", async () => {
  const s = await open({ runs: [done("d", HOUR)] });
  assert.ok(s.$("go-d"));
  s.w.runs = [done("d", HOUR, { gone: true })]; // removing a worktree changes none of the run's own files
  await s.every(10000);
  await s.every(2000);
  assert.ok(s.$("go-d"));
  await s.tap("project-app"); // away and back
  await s.tap("nav-dashboard");
  await s.every(2000);
  assert.equal(s.$("go-d"), null);
  s.w.runs = [done("d", HOUR)];
  const later = fakeCx();
  later.bind_keys = () => {};
  later.timer.every = () => ({ cancel() {} });
  new Factory().init({}, later); // the screen opens again; the first copy still leads and lists
  await s.every(2000);
  assert.ok(s.$("go-d"));
});

test("details: beside the board for the selected run only, which alone has its report and changes read", async () => {
  const read = [];
  const s = await open({ runs: [done("d", HOUR, { reportAt: 1 }), done("e", 2 * HOUR, { reportAt: 1, issue: { ref: "E#1", title: "E", url: "file:///etc/passwd" } })],
    files: { "/runs/d/report.md": "Report of d", "/runs/e/report.md": "Report of e" },
    helper: (args) => (args[1] === "diff" ? { code: 0, stdout: JSON.stringify({ diff: "2 files changed" }) } : null),
    before: () => {
      const real = host.readTextFile;
      host.readTextFile = (path) => { if (path.startsWith("/runs/")) read.push(path); return real(path); };
    } });
  assert.equal(s.$("run-detail"), null);
  assert.deepEqual([s.helped(), read], [[], []]);
  await s.tap("card-d");
  const detail = s.text("run-detail");
  for (const x of ["Title d", "Stages", "fix/d", "2 files changed", "Report of d", "Activity", "Open issue", "Go to its space"]) assert.ok(detail.includes(x), x);
  assert.equal(s.$("stop"), null, "it has ended");
  assert.deepEqual([s.helped(), read], [[["diff", "d"]], ["/runs/d/report.md"]]);
  await s.tap("card-e");
  assert.equal(s.$("issue"), null, "no web address");
  assert.deepEqual(s.helped(), [["diff", "d"], ["diff", "e"]]);
  await s.tap("run-detail-close");
  assert.equal(s.$("run-detail"), null);
});

test("Stop: two presses, while the run is going; a failure shows on the run and in its details", async () => {
  const s = await open({ ...MIXED(), helper: (args) => (args[1] === "stop" ? { code: 1, stderr: "couldn't end t5" } : null) });
  await s.tap("card-w");
  await s.tap("stop");
  assert.match(s.text("stop"), /Press again/);
  assert.deepEqual(s.helped().filter(([c]) => c === "stop"), []);
  await s.tap("card-a");
  assert.equal(s.text("stop"), "Stop", "the first press went with its run");
  await s.tap("card-w");
  await s.tap("stop");
  await s.tap("stop");
  assert.deepEqual(s.helped().filter(([c]) => c === "stop"), [["stop", "w"]]);
  assert.match(s.text("card-w"), /couldn't end t5/);
  assert.match(s.text("run-side"), /couldn't end t5/);
  assert.ok(!s.text("card-a").includes("couldn't"));
  await s.tap("card-x");
  assert.equal(s.$("stop"), null, "one whose orchestrator ended is over");
});

test("details: a stage's text in full, and the working one's text once", async () => {
  const result = "Result words ".repeat(16).trim().slice(0, 200), working = "Fixing the checkout page";
  const stages = [{ id: "prepare", state: "done", started: 1, ended: 2, text: result }, { id: "review", state: "working", started: 2, ended: null, text: working }, { id: "deliver", state: "waiting", started: null, ended: null, text: null }];
  const s = await open({ runs: [run("w", { stages })], terminals: [lead("w")] });
  await s.tap("card-w");
  const text = s.text("run-detail"), count = (x) => text.split(x).length - 1;
  assert.deepEqual([count(result), count(working)], [1, 1], "the result in full, the working text in the box only");
  assert.ok(!all(s.$("run-detail")).some((x) => says(x).includes(result) && called(x, "truncate")), "nothing clips the result");
  assert.ok(s.$("stop"), "it keeps Stop");
});

test("details: an older run that is still going shows its stages' whole texts", async () => {
  const whole = "Whole result words ".repeat(12).trim(), cut = whole.slice(0, 100) + "…";
  const stages = STAGES().map((s) => (s.id === "prepare" ? { ...s, text: cut } : s));
  const s = await open({ runs: [run("w", { short: true, textHash: "h5", events: [], stages })], terminals: [lead("w")],
    helper: (args) => (args[1] === "texts" ? { code: 0, stdout: JSON.stringify({ texts: { prepare: whole }, textHash: "h5" }) } : null) });
  await s.tap("card-w");
  await s.tap("card-w");
  assert.ok(s.text("run-detail").includes(whole), s.text("run-detail"));
});

test("details: a failed read of an older run's texts is tried again by its timer, with no redraw", async () => {
  const whole = "Whole result words ".repeat(12).trim(), stages = STAGES().map((s) => (s.id === "prepare" ? { ...s, text: whole.slice(0, 100) + "…" } : s));
  let fails = true;
  const s = await open({ runs: [run("w", { short: true, textHash: "h5", events: [], stages })], terminals: [lead("w")],
    helper: (args) => (args[1] === "texts" ? (fails ? { code: 1, stderr: "no" } : { code: 0, stdout: JSON.stringify({ texts: { prepare: whole }, textHash: "h5" }) }) : null) });
  await s.tap("card-w");
  const reads = () => s.helped().filter(([c]) => c === "texts").length;
  assert.equal(reads(), 1);
  fails = false;
  s.cx.timers.filter(([ms]) => ms === 10e3).at(-1)[1](s.cx); await settle(); // the delay ends; nothing else draws first
  assert.equal(reads(), 2);
  assert.ok(s.text("run-detail").includes(whole));
});

const FEATURE = { runbook: "feature", runbookTitle: "Build a feature" };

test("runbook buttons, project and search combine; counts follow them; the state filter is gone", async () => {
  const mixed = MIXED();
  const s = await open({ ...mixed, runs: mixed.runs.map((r) => (["b", "f"].includes(r.id) ? { ...r, ...FEATURE } : r)) });
  assert.deepEqual(s.ids(/^(state-|runbook)/), ["runbook-all", "runbook:feature", "runbook:bug"]);
  assert.deepEqual(["runbook-all", "runbook:feature", "runbook:bug"].map(s.text), ["All runbooks", "Build a feature", "Fix a bug"]);
  assert.ok(called(s.$("run-runbooks"), "flex_wrap"));
  await s.tap("runbook:feature");
  assert.deepEqual(s.board(), { needs: ["b"], working: [], ready: [], ended: ["f"] });
  assert.deepEqual(s.heads(), ["Needs you 1", "Working 0", "Ready to push 0", "Ended 1"]);
  assert.equal(s.text("none-working"), "Nothing matches.");
  await s.choose("run-project:app");
  assert.deepEqual(s.board().needs, []);
  await s.find("title f");
  assert.deepEqual(s.board().ended, ["f"]);
  await s.find("nothing");
  assert.equal(s.text("run-empty"), "No runs in app with the runbook “Build a feature” matching “nothing”.");
  assert.deepEqual(s.heads(), ["Needs you 0", "Working 0", "Ready to push 0", "Ended 0"], "the columns stay");
  await s.tap("runbook-all");
  await s.find("a#b lib");
  assert.equal(s.text("run-empty"), "No runs in app matching “a#b lib”.");
  await s.choose("run-project-all");
  assert.deepEqual(s.board().needs, ["b"], "title, reference and project");
  assert.equal(s.$("run-empty"), null);
});

test("a runbook's button has the newest run's title, else its name; one that no run has is let go", async () => {
  const runs = [done("d", HOUR, { created: NOW - HOUR, runbookTitle: "New title" }), done("e", HOUR, { created: NOW - 2 * HOUR }), done("g", HOUR, { runbook: "docs", runbookTitle: undefined })];
  const s = await open({ runs });
  assert.deepEqual(s.ids(/^runbook:/).map(s.text), ["docs", "New title"]);
  await s.tap("runbook:docs");
  await s.relist(runs.slice(0, 2));
  assert.equal(s.view.dashboard.filters.runbook, null);
  assert.deepEqual(s.board().ready, ["d", "e"]);
  await s.relist(runs);
  assert.deepEqual(s.board().ready, ["d", "e", "g"], "it doesn't come back chosen");
  await s.tap("runbook:docs"); // and with another page open when the list arrives
  await s.tap("project-app");
  await s.relist(runs.slice(0, 2));
  await s.relist(runs);
  await s.tap("nav-dashboard");
  assert.deepEqual(s.board().ready, ["d", "e", "g"]);
});

test("an empty column stays and says so", async () => {
  const s = await open({ runs: [done("d", HOUR)] });
  assert.deepEqual(["needs", "working", "ready", "ended"].map((c) => s.text("none-" + c)), ["No run needs you.", "No run is working.", null, "No run has ended."]);
});

test("project choice: each project and Other folders, which only shows when a run matches none", async () => {
  const s = await open({ runs: [done("d", HOUR), done("o", HOUR, { repo: "/code/other" })] });
  assert.match(s.text("run-project"), /All projects/);
  await s.choose("run-project:app");
  assert.deepEqual(s.board().ready, ["d"]);
  await s.choose("run-project:lib");
  assert.equal(s.text("run-empty"), "No runs in lib.");
  await s.choose("run-project-other");
  assert.deepEqual(s.board().ready, ["o"]);
  assert.match(s.text("card-o"), /^✓\nother\n1 h ago\nA#o ·/);
  const none = await open({ runs: [done("d", HOUR)] });
  called(none.$("run-projects"), "on_open_change")[0](true, none.cx);
  assert.equal(none.$("run-project-other"), null);
});

test("projects: a root that is a subfolder or a linked worktree; a folder that is gone; git once per folder, never in a draw", async () => {
  const folders = { "/code/app/web": { top: "/code/app", common: "/code/app/.git", remotes: {} }, "/code/app": APP, "/wt/lib": { top: "/wt/lib", common: "/code/lib/.git", remotes: {} }, "/code/lib": LIB };
  const projects = [project("web", { root: "/code/app/web" }), project("side", { root: "/wt/lib" }), project("old", { root: "/code/old" })];
  const runs = [done("a", HOUR), done("b", HOUR), done("c", HOUR, { repo: "/code/lib" }), done("o", HOUR, { repo: "/code/old" }), done("g", HOUR, { repo: "/code/gone" })];
  const s = await open({ runs, projects, folders });
  // the project is two lines above the reference: the time is between them
  const place = (id) => { const lines = s.text("card-" + id).split("\n"); return lines[lines.findIndex((x) => x.startsWith("A#")) - 2]; };
  assert.deepEqual(["a", "b", "c", "o", "g"].map(place), ["web", "web", "side", "old", "gone"]);
  assert.equal(s.$("note"), null);
  const asked = () => s.w.ran.filter(([c]) => c === "rev-parse").map(([, f]) => f).sort();
  const once = ["/code/app", "/code/app/web", "/code/gone", "/code/lib", "/code/old", "/wt/lib"];
  assert.deepEqual(asked(), once);
  await s.every(10000);
  await s.relist([done("n", MIN, { repo: "/code/new" }), ...runs]);
  assert.deepEqual(asked(), [...once, "/code/new"].sort(), "a new run's folder, once");
  const before = [s.w.ran.length, s.w.commands.length];
  s.draw();
  await settle();
  assert.deepEqual([s.w.ran.length, s.w.commands.length], before);
});

test("the side menu says how many runs need you, and nothing at zero", async () => {
  const s = await open(MIXED());
  assert.equal(s.text("needs-count"), "2");
  await s.relist([done("d", HOUR)]);
  assert.equal(s.$("needs-count"), null);
});

test("a run moves by itself: a new list, or only time that passed", async () => {
  const sent = asks("a", { answered: { delivered: true, at: Date.now() - MIN } });
  const s = await open({ runs: [sent], terminals: [lead("a", { status: "idle" })] });
  assert.deepEqual(s.board().working, ["a"]);
  await s.tap("card-a");
  const real = Date.now;
  Date.now = () => real() + 2 * MIN;
  try {
    const redraws = s.cx.redraws;
    await s.every(30000);
    assert.ok(s.cx.redraws > redraws);
    assert.equal(s.text("needs-count"), "1");
    assert.deepEqual(s.board(), { needs: ["a"], working: [], ready: [], ended: [] });
    await s.relist([done("a", 0)]);
    assert.deepEqual(s.board(), { needs: [], working: [], ready: ["a"], ended: [] });
    await s.relist([done("a", 0, { gone: true })]); // its worktree was removed
    assert.deepEqual(s.board(), { needs: [], working: [], ready: [], ended: ["a"] });
    assert.ok(s.$("run-detail"), "the details stay");
  } finally { Date.now = real; }
});

test("a filter or a search that leaves the selected run out closes its details", async () => {
  const mixed = MIXED();
  const s = await open({ ...mixed, runs: mixed.runs.map((r) => (r.id === "f" ? { ...r, ...FEATURE } : r)) });
  await s.tap("card-w");
  await s.tap("runbook:bug");
  assert.ok(s.$("run-detail"));
  await s.tap("runbook:feature");
  assert.equal(s.$("run-detail"), null);
  await s.tap("runbook-all");
  await s.tap("card-w");
  await s.find("title d");
  assert.equal(s.$("run-detail"), null);
});

// Each of these leaves the selected run out without anyone touching the filters; what brought it back doesn't reopen it.
test("details close when the run's title or project name no longer has the search's words", async () => {
  const s = await open({ runs: [done("d", HOUR)] });
  const rename = async (name) => { s.w.files.set(FILE, file(project("app", { name }), project("lib"))); await s.every(10000); };
  await s.find("app");
  await s.tap("card-d");
  await rename("Shop");
  assert.equal(s.$("run-detail"), null);
  assert.equal(s.view.dashboard.selected, null);
  await rename("app");
  assert.ok(s.$("card-d"));
  assert.equal(s.$("run-detail"), null);

  await s.find("title d");
  await s.tap("card-d");
  await s.relist([done("d", HOUR, { issue: { ref: "A#d", title: "Renamed" } })]);
  assert.equal(s.$("run-detail"), null);
  await s.relist([done("d", HOUR)]);
  assert.equal(s.$("run-detail"), null);
});

test("details close when a git lookup that ends moves the run out of Other folders", async () => {
  let release;
  const s = await open({
    runs: [done("d", HOUR)], projects: [project("web", { root: "/code/app/web" })], folders: { "/code/app/web": { top: "/code/app", common: "/code/app/.git", remotes: {} }, "/code/app": APP },
    before: () => { release = hold("exec", (cmd, args) => cmd === "git" && args[1] === "/code/app/web"); },
  });
  await s.choose("run-project-other");
  await s.tap("card-d");
  assert.ok(s.$("run-detail"));
  release();
  await settle();
  assert.equal(s.$("run-detail"), null);
  assert.equal(s.view.dashboard.selected, null);
});

test("a removed project is no longer chosen, also when a new one gets its id; Other folders stays", async () => {
  const s = await open({ runs: [done("d", HOUR), done("o", HOUR, { repo: "/code/other" })] });
  const write = async (...projects) => { s.w.files.set(FILE, file(...projects)); await s.every(10000); };
  await s.choose("run-project:lib");
  await write(project("app"));
  await write(project("app"), project("lib"));
  assert.match(s.text("run-project"), /All projects/);
  assert.deepEqual(s.board().ready, ["d", "o"]);
  await s.choose("run-project-other");
  await write(project("app"));
  assert.match(s.text("run-project"), /Other folders/);
});

test("keys: j and k move within a column, h and l to the next one that has cards", async () => {
  const s = await open(MIXED());
  const press = async (...keys) => { for (const k of keys) await s.key(k); return s.selected(); };
  for (const first of ["j", "k", "h", "l", "down", "up", "left", "right"]) {
    assert.equal(await press(first), "Title b", first + " with nothing selected");
    await s.escape();
  }
  assert.equal(await press("j", "down"), "Title a");
  assert.equal(await press("j"), "Title a", "the column's end");
  assert.equal(await press("k"), "Title b");
  assert.equal(await press("up"), "Title b");
  assert.equal(await press("h"), "Title b", "no column to the left");
  assert.equal(await press("j", "l"), "Title w", "a shorter column: its last card");
  assert.equal(await press("right", "l"), "Title x");
  assert.equal(await press("l"), "Title x", "no column to the right");
  assert.equal(await press("j", "j", "h"), "Title p");
  assert.equal(await press("left", "h"), "Title b");
});

test("keys: past empty columns, at the same position", async () => {
  const s = await open({ runs: [asks("a"), asks("b", { created: NOW - 2 * HOUR }), ...ended(3)], terminals: [lead("a", { status: "idle" }), lead("b", { status: "idle" })] });
  await s.key("j");
  await s.key("j");
  await s.key("l");
  assert.equal(s.selected(), "Title e1");
  await s.key("h");
  assert.equal(s.selected(), "Title b");
});

test("keys move over the shown cards; a selected run that fell below the cap, moved or was filtered out", async () => {
  const s = await open({ runs: ended(12) });
  for (let i = 0; i < 15; i++) await s.key("j");
  assert.equal(s.selected(), "Title e9");
  await s.relist([run("n", { status: "stopped", ended: NOW }), ...ended(12)]); // e9 is the eleventh now
  assert.ok(!s.board().ended.includes("e9"));
  assert.equal(s.selected(), "Title e9", "its details stay");
  await s.key("j");
  assert.equal(s.selected(), "Title e8", "the last shown card");
  await s.relist([done("e8", MIN), ...ended(8)]); // it moved to Ready to push
  await s.key("l");
  assert.equal(s.selected(), "Title e0");
  await s.find("title e3");
  assert.equal(s.selected(), null);
  await s.key("k");
  assert.equal(s.selected(), "Title e3");
});

test("keys: / searches, Escape closes the details, the search, then the screen", async () => {
  const s = await open(MIXED());
  await s.key("j");
  await s.key("/");
  assert.equal(s.view.keyboard.typing, s.view.dashboard.search);
  await s.key("j");
  assert.equal(s.selected(), "Title b", "the field has the keys");
  s.view.keyboard.leave();
  await s.find("title");
  await s.escape();
  assert.equal(s.selected(), null);
  assert.equal(s.search().value(), "title");
  await s.escape();
  assert.equal(s.search().value(), "");
  assert.deepEqual(s.did, []);
  await s.escape();
  assert.deepEqual(s.did, ["close"]);
});

test("the selected card scrolls into view: its column and the board; again once the details narrowed the board", async () => {
  const s = await open(MIXED()), seen = s.scrolls();
  await s.key("j");
  await s.key("j");
  assert.deepEqual(seen.splice(0), [["pair", 0], ["board", 0], ["needs", 0], ["pair", 0], ["board", 0], ["needs", 1]]);
  await s.resize(600);
  assert.deepEqual(seen.splice(0), [["pair", 0], ["board", 0], ["needs", 1]], "the details opened");
  await s.resize(900);
  assert.deepEqual(seen, [], "a resized window doesn't scroll");
  await s.escape();
  await s.tap("card-d");
  assert.deepEqual(seen, [], "a click: nothing before the layout");
  await s.resize(500);
  assert.deepEqual(seen.splice(0), [["pair", 0], ["board", 3], ["ended", 2]]);
  await s.tap("card-f"); // the details are open: there is no layout to wait for
  assert.deepEqual(seen.splice(0), [["pair", 0], ["board", 3], ["ended", 1]]);
  await s.tap("card-f");
  assert.deepEqual(seen, [], "the same run again: the person may have scrolled to its details");
  await s.resize(400);
  assert.deepEqual(seen, [], "once per opening");
});

test("loading says so; a failed list says why and keeps the runs; no runs says how to start one", async () => {
  const s = await open();
  assert.match(s.text("run-empty"), /No runs yet\. Start one with Start work…/);
  assert.equal(s.$("run-filters"), null);
  assert.equal(s.$("run-board"), null);

  const real = host.exec;
  const fail = () => { host.exec = async (cmd, args, o) => (args[1] === "list" ? { code: 1, stdout: "", stderr: "disk on fire" } : real(cmd, args, o)); };
  fail();
  await s.relist([]);
  assert.equal(s.text("runs-error"), "✕\nCouldn't list the runs: disk on fire");
  host.exec = real;
  await s.relist([done("d", HOUR)]);
  assert.equal(s.$("runs-error"), null);
  fail();
  await s.relist([]);
  assert.ok(s.$("runs-error"));
  assert.ok(s.$("card-d"), "kept");

  host.exec = real;
  globalThis[Symbol.for("herdr-factory.runs.v1")].runs = null; // as before the first list
  globalThis[Symbol.for("herdr-factory.runs.v1")].error = "";
  assert.equal(s.text("run-empty"), "Loading…");
});

test("no projects: the offer to add one comes above the runs, outside what scrolls to a card", async () => {
  const s = await open({ projects: [], runs: [done("d", HOUR)] });
  const drawn = s.ids(/./);
  assert.ok(drawn.indexOf("empty") >= 0 && drawn.indexOf("empty") < drawn.indexOf("run-board"), drawn.join());
  assert.ok(s.$("empty-add"));
  assert.deepEqual(s.ids(/^empty/, "run-board"), []);
  const none = await open({ projects: [] });
  assert.ok(none.$("empty-add") && none.$("run-empty"));
});

test("200 runs: Ended draws 10 until Show all, and drawing starts no process and reads no file", async () => {
  const s = await open({ runs: Array.from({ length: 200 }, (_, i) => done("r" + i, i * MIN, { reportAt: 1, gone: true })) });
  const touched = () => [s.w.ran.length, s.w.commands.length];
  const before = touched();
  host.readTextFile = () => assert.fail("read while drawing");
  assert.equal(s.ids(/^card-/).length, 10);
  await s.tap("show-all");
  assert.equal(s.ids(/^card-/).length, 200);
  await settle();
  assert.deepEqual(touched(), before);
});

test("Past runs…: closes the screen and opens the dialog; only on the Dashboard", async () => {
  const s = await open(MIXED());
  host.openOverlay = (o) => s.did.push([o.mod, o.props.part]);
  await s.tap("past-runs");
  assert.deepEqual(s.did, ["close", ["runs", "list"]]);
  s.view.show("app", s.cx);
  assert.equal(s.$("past-runs"), null);
});

test("From an issue…: a run selected or a filter used before git has answered keeps the Dashboard", async () => {
  for (const act of [(s) => s.tap("card-w"), (s) => s.tap("runbook:bug"), (s) => s.find("title")]) {
    const s = await open(MIXED());
    s.view.landing = true; // the current space's project is still to be shown
    await act(s);
    await s.view.openHere(s.cx);
    assert.equal(s.view.page, null);
  }
});

test("Escape on the Dashboard, one step at a time: the open choice, the field, the details, the search's text, the screen", async () => {
  const s = await open(MIXED());
  const escape = async () => { called(s.$("factory"), "on_action")[1]({}, s.cx); await settle(); };
  const chosen = () => called(s.$("run-projects"), "open")[0];
  const inField = () => called(all(s.$("run-search-field")).find((x) => x.fake.tag === "input"), "border_color")[0] === "<accent>";
  await s.key("j");
  await s.find("title");
  s.search().focus();
  called(s.$("run-projects"), "on_open_change")[0](true, s.cx);
  await escape();
  assert.deepEqual([chosen(), inField(), s.search().value(), s.selected(), s.did], [false, true, "title", "Title b", []], "the choice");
  await escape();
  assert.deepEqual([inField(), s.search().value(), s.selected(), s.did], [false, "", "Title b", []], "the field");
  await s.find("title");
  await escape();
  assert.deepEqual([s.search().value(), s.selected(), s.did], ["title", null, []], "the details");
  await escape();
  assert.deepEqual([s.search().value(), s.did], ["", []], "the search's text");
  await escape();
  assert.deepEqual(s.did, ["close"]);
});

test("while a project's page is shown: a runbook no run has and a removed project are let go, and the menu counts a new list", async () => {
  const runs = [done("d", HOUR), done("g", HOUR, { runbook: "docs", runbookTitle: "Docs" })];
  const s = await open({ runs });
  const write = async (...projects) => { s.w.files.set(FILE, file(...projects)); await s.every(10000); };
  await s.tap("runbook:docs");
  await s.choose("run-project:lib");
  await s.tap("project-app");
  await s.relist(runs.slice(0, 1));
  await s.relist(runs);
  await write(project("app"));
  await write(project("app"), project("lib"));
  assert.equal(s.$("needs-count"), null);
  await s.relist([asks("a"), ...runs]);
  assert.equal(s.text("needs-count"), "1");
  assert.ok(s.$("page-project-app"));
  await s.tap("nav-dashboard");
  assert.match(s.text("run-project"), /All projects/);
  assert.deepEqual(s.board().ready, ["d", "g"], "no runbook is chosen");
});

test("a dialog keeps the Dashboard's selection; another page lets the selection and the open list go, not the runbook or the read report", async () => {
  const read = [];
  const s = await open({ runs: [done("d", HOUR, { reportAt: 1 }), done("g", HOUR, { runbook: "docs", runbookTitle: "Docs" })], files: { "/runs/d/report.md": "Report of d" },
    before: () => {
      const real = host.readTextFile;
      host.readTextFile = (path) => { if (path.startsWith("/runs/")) read.push(path); return real(path); };
    } });
  const chosen = (id) => s.$(id).fake.calls.filter(([k]) => k === "bg").at(-1)[1] === "<selected>";
  const listOpen = () => called(s.$("run-projects"), "open")[0];
  await s.tap("runbook:bug");
  await s.tap("card-d");
  const detail = called(s.$("run-detail"), "track_scroll")[0];
  detail.set_offset(70);
  await s.tap("projects-add");
  await s.tap("add-cancel");
  assert.deepEqual([s.selected(), called(s.$("run-detail"), "track_scroll")[0] === detail, detail.offset().y], ["Title d", true, 70]);
  called(s.$("run-projects"), "on_open_change")[0](true, s.cx);
  assert.equal(listOpen(), true);
  await s.tap("project-app");
  await s.tap("nav-dashboard");
  assert.deepEqual([s.selected(), listOpen(), chosen("runbook:bug"), s.board().ready], [null, false, true, ["d"]]);
  await s.tap("card-d");
  assert.ok(s.text("run-detail").includes("Report of d"));
  assert.deepEqual(read, ["/runs/d/report.md"], "the report isn't read again");
  assert.deepEqual([called(s.$("run-detail"), "track_scroll")[0] === detail, detail.offset().y], [true, 0], "the details start at the top");
});
