// The Dashboard: every run in three groups, its filters and search, Answer, and the selected run's details.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../runs/test/fakes.mjs";
import { FILE, file, hold, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.js");

const NOW = Date.now(), MIN = 60e3, HOUR = 60 * MIN;
const STAGES = (at = "working") => [{ id: "prepare", state: "done", started: 1, ended: 2, text: "Ready" }, { id: "review", state: at, started: 2, ended: null, text: null }, { id: "deliver", state: "waiting", started: null, ended: null, text: null }];
const run = (id, more) => ({
  id, dir: "/runs/" + id, created: NOW - HOUR, status: "running", text: null, ended: null, space: "gone-" + id, worktree: "/w/" + id, repo: "/code/app", branch: "fix/" + id,
  terminal: "t-" + id, runbookTitle: "Fix a bug", reportAt: null, events: [], stages: STAGES(), issue: { ref: "A#" + id, title: "Title " + id, url: "https://example.com/" + id }, ...more,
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
  const ids = (re) => all($("run-list")).map((x) => called(x, "id")?.[0]).filter((id) => re.test(id ?? ""));
  const listed = () => ids(/^(group|card|row)-/);
  const key = async (name) => { called($("factory"), "on_key_down")[0]({ key: name }, cx); await settle(); };
  const escape = async () => { view.escape(cx); await settle(); };
  const search = () => all($("run-search-field")).find((x) => x.fake.tag === "input").fake.args[0];
  const find = async (words) => { search().set_value(words); await settle(); };
  const choose = async (option) => { called($("run-projects"), "on_open_change")[0](true, cx); await tap(option); };
  /** The list was laid out this wide. */
  const resize = async (width) => { called($("run-column"), "on_size_change")[0]({ width, height: 600 }, cx); await settle(); };
  const every = async (ms) => { for (const [n, f] of timers) if (n === ms) f(cx); await settle(); };
  /** The runs' files changed: the next list brings `next`. */
  const relist = async (next) => { w.runs = next; const s = globalThis[Symbol.for("herdr-factory.runs.v1")]; s.wanted = s.loadedAt + 1; await every(2000); };
  const helped = () => w.commands.filter((c) => c[0] === "/usr/bin/node" && c[2] !== "list").map((c) => c.slice(2));
  return { w, cx, view, did, draw, $, tap, text, ids, listed, key, escape, search, find, choose, resize, every, relist, helped };
}

// One of each: needs (two), working, and ended by finishing, failing, stopping and a dead orchestrator.
const MIXED = () => ({
  runs: [
    run("w", { created: NOW - 72 * MIN }),
    asks("a", { created: NOW - 2 * HOUR }),
    asks("b", { created: NOW - HOUR, repo: "/code/lib" }),
    done("d", 3 * HOUR, { created: NOW - 4 * HOUR, gone: true }),
    run("f", { status: "failed", text: "Tests fail", ended: NOW - 2 * HOUR, created: NOW - 9 * HOUR }),
    run("s", { status: "stopped", ended: NOW - 5 * HOUR }),
    run("x", { created: NOW - 8 * HOUR, events: [{ type: "stage", stage: "review", state: "working", at: NOW - 30 * MIN }] }),
  ],
  terminals: [lead("w"), lead("a", { status: "idle" }), lead("b", { status: "idle" })],
});

test("every run, in three groups with their counts, newest first: by start, ended ones by their end", async () => {
  const s = await open(MIXED());
  assert.deepEqual(s.listed(), ["group-needs", "card-b", "card-a", "group-working", "row-w", "group-ended", "row-x", "row-f", "row-d", "row-s"]);
  assert.deepEqual(["needs", "working", "ended"].map((g) => s.text("group-" + g)), ["Needs you 2", "Working 1", "Ended 4"]);
  assert.match(s.text("row-x"), /failed · The orchestrator's terminal ended before the run did\n30 min ago/);
  assert.match(s.text("row-d"), /ready to push · Fixed\n3 h ago/);
  assert.match(s.text("row-s"), /(^|\n)stopped\n5 h ago/);
  const only = await open({ runs: [done("d", HOUR)] });
  assert.deepEqual(only.listed(), ["group-ended", "row-d"], "an empty group has no heading");
});

test("a card says the whole question; a row the state, the text behind it and how long", async () => {
  const s = await open(MIXED());
  const card = s.text("card-a");
  for (const x of ["Title a", "app · A#a · Fix a bug", QUESTION, "Answer", "Go to its space"]) assert.ok(card.includes(x), x);
  assert.match(s.text("row-w"), /Title w\napp · A#w · Fix a bug\nreview · Working on review\n1 h 12 min\nGo to its space/);
  assert.equal(all(s.$("row-w")).filter((x) => called(x, "h")?.[0] === 4).length, 3, "a bar per stage");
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

test("details: beside the list for the selected run only, which alone has its report and changes read", async () => {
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
  await s.tap("row-d");
  const detail = s.text("run-detail");
  for (const x of ["Title d", "Stages", "fix/d", "2 files changed", "Report of d", "Activity", "Open issue", "Go to its space"]) assert.ok(detail.includes(x), x);
  assert.equal(s.$("stop"), null, "it has ended");
  assert.deepEqual([s.helped(), read], [[["diff", "d"]], ["/runs/d/report.md"]]);
  await s.tap("row-e");
  assert.equal(s.$("issue"), null, "no web address");
  assert.deepEqual(s.helped(), [["diff", "d"], ["diff", "e"]]);
  await s.tap("run-detail-close");
  assert.equal(s.$("run-detail"), null);
});

test("Stop: two presses, while the run is going; a failure shows on the run and in its details", async () => {
  const s = await open({ ...MIXED(), helper: (args) => (args[1] === "stop" ? { code: 1, stderr: "couldn't end t5" } : null) });
  await s.tap("row-w");
  await s.tap("stop");
  assert.match(s.text("stop"), /Press again/);
  assert.deepEqual(s.helped().filter(([c]) => c === "stop"), []);
  await s.tap("card-a");
  assert.equal(s.text("stop"), "Stop", "the first press went with its run");
  await s.tap("row-w");
  await s.tap("stop");
  await s.tap("stop");
  assert.deepEqual(s.helped().filter(([c]) => c === "stop"), [["stop", "w"]]);
  assert.match(s.text("row-w"), /couldn't end t5/);
  assert.match(s.text("run-side"), /couldn't end t5/);
  assert.ok(!s.text("card-a").includes("couldn't"));
  await s.tap("row-x");
  assert.equal(s.$("stop"), null, "one whose orchestrator ended is over");
});

test("state chips and the search combine; counts follow the search; each empty result says why", async () => {
  const s = await open(MIXED());
  const chips = () => ["all", "needs", "working", "ended"].map((x) => s.text("state-" + x));
  assert.deepEqual(chips(), ["All 7", "Needs you 2", "Working 1", "Ended 4"]);
  await s.tap("state-ended");
  assert.deepEqual(s.listed(), ["group-ended", "row-x", "row-f", "row-d", "row-s"]);
  await s.find("title F");
  assert.deepEqual(chips(), ["All 1", "Needs you 0", "Working 0", "Ended 1"]);
  await s.find("a#b lib");
  assert.equal(s.text("run-empty"), "No run matching “a#b lib” has ended.");
  await s.tap("state-all");
  assert.deepEqual(s.listed(), ["group-needs", "card-b"], "title, reference and project");
  await s.find("nothing");
  assert.equal(s.text("run-empty"), "No runs matching “nothing”.");
});

test("project choice: each project and Other folders, which only shows when a run matches none", async () => {
  const s = await open({ runs: [done("d", HOUR), done("o", HOUR, { repo: "/code/other" })] });
  assert.match(s.text("run-project"), /All projects/);
  await s.choose("run-project:app");
  assert.deepEqual(s.listed(), ["group-ended", "row-d"]);
  await s.choose("run-project:lib");
  assert.equal(s.text("run-empty"), "No runs in lib.");
  await s.tap("state-working");
  assert.equal(s.text("run-empty"), "No run in lib is working.");
  await s.tap("state-all");
  await s.choose("run-project-other");
  assert.deepEqual(s.listed(), ["group-ended", "row-o"]);
  assert.match(s.text("row-o"), /other · A#o/);
  const none = await open({ runs: [done("d", HOUR)] });
  called(none.$("run-projects"), "on_open_change")[0](true, none.cx);
  assert.equal(none.$("run-project-other"), null);
});

test("projects: a root that is a subfolder or a linked worktree; a folder that is gone; git once per folder, never in a draw", async () => {
  const folders = { "/code/app/web": { top: "/code/app", common: "/code/app/.git", remotes: {} }, "/code/app": APP, "/wt/lib": { top: "/wt/lib", common: "/code/lib/.git", remotes: {} }, "/code/lib": LIB };
  const projects = [project("web", { root: "/code/app/web" }), project("side", { root: "/wt/lib" }), project("old", { root: "/code/old" })];
  const runs = [done("a", HOUR), done("b", HOUR), done("c", HOUR, { repo: "/code/lib" }), done("o", HOUR, { repo: "/code/old" }), done("g", HOUR, { repo: "/code/gone" })];
  const s = await open({ runs, projects, folders });
  const meta = (id) => s.text("row-" + id).split("\n").find((x) => x.includes(" · A#"));
  assert.deepEqual(["a", "b", "c", "o", "g"].map((id) => meta(id).split(" · ")[0]), ["web", "web", "side", "old", "gone"]);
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
  await s.tap("row-a");
  await s.tap("state-working");
  const real = Date.now;
  Date.now = () => real() + 2 * MIN;
  try {
    const redraws = s.cx.redraws;
    await s.every(30000);
    assert.ok(s.cx.redraws > redraws);
    assert.equal(s.text("needs-count"), "1");
    assert.equal(s.$("row-a"), null);
    assert.ok(s.$("run-detail"), "the details stay");
    await s.tap("state-all");
    assert.deepEqual(s.listed(), ["group-needs", "card-a"]);
    await s.relist([done("a", 0)]);
    assert.deepEqual(s.listed(), ["group-ended", "row-a"]);
    assert.ok(s.$("run-detail"));
  } finally { Date.now = real; }
});

test("a filter or a search that leaves the selected run out closes its details", async () => {
  const s = await open(MIXED());
  await s.tap("row-w");
  await s.tap("state-working");
  assert.ok(s.$("run-detail"));
  await s.tap("state-ended");
  assert.equal(s.$("run-detail"), null);
  await s.tap("state-all");
  await s.tap("row-w");
  await s.find("title d");
  assert.equal(s.$("run-detail"), null);
});

// Each of these leaves the selected run out without anyone touching the filters; what brought it back doesn't reopen it.
test("details close when the run's title or project name no longer has the search's words", async () => {
  const s = await open({ runs: [done("d", HOUR)] });
  const rename = async (name) => { s.w.files.set(FILE, file(project("app", { name }), project("lib"))); await s.every(10000); };
  await s.find("app");
  await s.tap("row-d");
  await rename("Shop");
  assert.equal(s.$("run-detail"), null);
  assert.equal(s.view.runSelected, null);
  await rename("app");
  assert.ok(s.$("row-d"));
  assert.equal(s.$("run-detail"), null);

  await s.find("title d");
  await s.tap("row-d");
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
  await s.tap("row-d");
  assert.ok(s.$("run-detail"));
  release();
  await settle();
  assert.equal(s.$("run-detail"), null);
  assert.equal(s.view.runSelected, null);
});

test("a removed project is no longer chosen, also when a new one gets its id; Other folders stays", async () => {
  const s = await open({ runs: [done("d", HOUR), done("o", HOUR, { repo: "/code/other" })] });
  const write = async (...projects) => { s.w.files.set(FILE, file(...projects)); await s.every(10000); };
  await s.choose("run-project:lib");
  await write(project("app"));
  await write(project("app"), project("lib"));
  assert.match(s.text("run-project"), /All projects/);
  assert.deepEqual(s.listed(), ["group-ended", "row-d", "row-o"]);
  await s.choose("run-project-other");
  await write(project("app"));
  assert.match(s.text("run-project"), /Other folders/);
});

const kidsOf = (el) => el.fake.calls.filter(([k]) => k === "child").map(([, x]) => x).filter((x) => x?.fake);
/** The widths of a row's columns, "rest" for the one that takes what is left. */
const columns = (row) => kidsOf(row).map((x) => called(x, "w")?.[0] ?? called(x, "size")?.[0] ?? (called(x, "flex_1") ? "rest" : "fixed"));

test("a narrow list stacks a row: title, project, state and Go to its space, one under the other", async () => {
  const s = await open(MIXED());
  const stacked = (id) => !!byId(s.$("lines-w"), id);
  assert.ok(!stacked("go-w") && !stacked("run-state:w"));
  await s.resize(320);
  for (const x of ["Title w", "app · A#w · Fix a bug", "review · Working on review", "1 h 12 min", "Go to its space"]) assert.ok(s.text("lines-w").includes(x), x);
  assert.ok(stacked("go-w") && stacked("run-state:w"));
  await s.resize(720);
  assert.ok(!stacked("go-w"));
});

test("a narrow list keeps the selected run in view when its rows grow", async () => {
  const s = await open(MIXED()), shown = [];
  s.view.runScroll.scroll_to_item = (i) => shown.push(i);
  await s.tap("row-d");
  await s.resize(320);
  // the needs heading, two cards, the working heading, its row, the ended heading, x, f, d
  assert.deepEqual(shown, [8]);
  // Later sizes are the person's: they may have read on down the list meanwhile.
  await s.resize(800);
  await s.resize(1300);
  await s.tap("row-f");
  await s.resize(320);
  assert.deepEqual(shown, [8], "once per opening, not for another run or a resized window");
  await s.tap("run-detail-close");
  await s.resize(720);
  assert.deepEqual(shown, [8], "nor for closing");
  await s.tap("row-d");
  await s.resize(730);
  assert.deepEqual(shown, [8, 8], "opening again, also without another layout: the cards above are one to a line now");
});

test("the list's width counts in the app's zoom", async () => {
  const s = await open(MIXED());
  const stacked = () => !!byId(s.$("lines-w"), "go-w");
  host.settings = () => ({ zoom: 1.5 });
  await s.resize(900);
  assert.ok(stacked(), "600 px of the app's");
  host.settings = () => ({ zoom: 1 });
  await s.resize(900);
  assert.ok(!stacked());
  assert.equal(called(kidsOf(s.$("row-w")).find((x) => byId(x, "run-state:w")), "w")[0], 340);
});

test("columns line up, also for a row without Go to its space or without a project", async () => {
  const s = await open({ runs: [done("d", HOUR), done("g", HOUR, { gone: true }), done("o", HOUR, { repo: "/code/other" })] });
  for (const width of [320, 720, 1300]) {
    await s.resize(width);
    assert.deepEqual(columns(s.$("row-g")), columns(s.$("row-d")), "no Go, " + width);
    assert.deepEqual(columns(s.$("row-o")), columns(s.$("row-d")), "no project, " + width);
  }
});

test("a wide list gives the state more room, and its tooltip has all of it", async () => {
  const s = await open(MIXED());
  const width = () => called(kidsOf(s.$("row-x")).find((x) => byId(x, "run-state:x")), "w")[0];
  await s.resize(720);
  const before = width();
  await s.resize(1300);
  assert.ok(width() > before, `${width()} > ${before}`);
  assert.deepEqual(called(s.$("run-state:x"), "tooltip"), ["failed · The orchestrator's terminal ended before the run did"]);
});

test("keys: j, k and arrows select, / searches, Escape closes the details, the search, then the screen", async () => {
  const s = await open(MIXED());
  const selected = () => s.text("run-detail")?.split("\n")[0] ?? null;
  await s.key("j");
  assert.equal(selected(), "Title b");
  await s.key("down");
  await s.key("j");
  assert.equal(selected(), "Title w");
  await s.key("k");
  assert.equal(selected(), "Title a");
  await s.key("/");
  assert.equal(s.view.editing, "runs");
  await s.key("j");
  assert.equal(selected(), "Title a", "the field has the keys");
  s.view.leave();
  await s.find("title");
  await s.escape();
  assert.equal(selected(), null);
  assert.equal(s.search().value(), "title");
  await s.escape();
  assert.equal(s.search().value(), "");
  assert.deepEqual(s.did, []);
  await s.escape();
  assert.deepEqual(s.did, ["close"]);
});

test("loading says so; a failed list says why and keeps the runs; no runs says how to start one", async () => {
  const s = await open();
  assert.match(s.text("run-empty"), /No runs yet\. Start one with Start work…/);
  assert.equal(s.$("run-filters"), null);

  const real = host.exec;
  const fail = () => { host.exec = async (cmd, args, o) => (args[1] === "list" ? { code: 1, stdout: "", stderr: "disk on fire" } : real(cmd, args, o)); };
  fail();
  await s.relist([]);
  assert.equal(s.text("runs-error"), "Couldn't list the runs: disk on fire");
  host.exec = real;
  await s.relist([done("d", HOUR)]);
  assert.equal(s.$("runs-error"), null);
  fail();
  await s.relist([]);
  assert.ok(s.$("runs-error"));
  assert.ok(s.$("row-d"), "kept");

  host.exec = real;
  globalThis[Symbol.for("herdr-factory.runs.v1")].runs = null; // as before the first list
  globalThis[Symbol.for("herdr-factory.runs.v1")].error = "";
  assert.equal(s.text("run-empty"), "Loading…");
});

test("no projects: the offer to add one comes above the runs", async () => {
  const s = await open({ projects: [], runs: [done("d", HOUR)] });
  const list = all(s.$("run-list")).map((x) => called(x, "id")?.[0]).filter(Boolean);
  assert.ok(list.indexOf("empty") >= 0 && list.indexOf("empty") < list.indexOf("row-d"), list.join());
  assert.ok(s.$("empty-add"));
});

test("200 runs are all there, and drawing them starts no process and reads no file", async () => {
  const s = await open({ runs: Array.from({ length: 200 }, (_, i) => done("r" + i, i * MIN, { reportAt: 1 })) });
  const touched = () => [s.w.ran.length, s.w.commands.length];
  const before = touched();
  host.readTextFile = () => assert.fail("read while drawing");
  assert.equal(s.ids(/^row-/).length, 200);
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
  for (const act of [(s) => s.tap("row-w"), (s) => s.tap("state-ended"), (s) => s.find("title")]) {
    const s = await open(MIXED());
    s.view.landing = true; // the current space's project is still to be shown
    await act(s);
    await s.view.openHere(s.cx);
    assert.equal(s.view.page, null);
  }
});
