// The Start work dialog of the Issues tab: what it shows, its keys, the start, and the way to a run's space.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../runs/test/fakes.mjs";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.js");

const issue = (ref) => ({ key: `jira:${ref}`, source: "jira", provider: "jira", ref, title: "Title " + ref, url: "https://x.test/" + ref,
  status: "Open", category: "todo", type: null, priority: null, assignees: [], labels: [], updated: Date.now() - 3600e3, body: "", assignedToMe: false });
const APP = project("app", { jira: ["APP"] });
const cache = () => JSON.stringify({ version: 1, generated: Date.now(), projects: [{ id: "app", github: [], jira: ["APP"], units: ["jira:APP"] }],
  units: [{ id: "jira:APP", provider: "jira", name: "APP", source: "jira", host: "https://jira.test", limit: 100, fetched: Date.now(), truncated: false, error: null, issues: [issue("APP-1"), issue("APP-2")] }] });
const TREES = "/home/me/.herdr/worktrees/app/";
const runbook = (name, more) => ({ name, title: name.toUpperCase(), description: "About " + name, stages: ["plan", "build"], error: null, branch: name + "/app-1", folder: TREES + name + "-app-1", ...more });
const options = (more) => ({ issue: { key: "jira:APP-1", ref: "APP-1", title: "Title APP-1" }, root: { folder: "/code/app", problem: null }, missing: [], going: null, suggested: "fix",
  runbooks: [runbook("feature"), runbook("fix"), runbook("broken", { error: "it has no stages", branch: null, folder: null })], ...more });
const going = (more) => ({ id: "r1", status: "running", worktree: TREES + "old", space: "sp9", created: 1, issue: { key: "jira:APP-1" }, stages: [], ...more });

/** `s.options` and `s.started` are what the helper answers next: an object, an Error, or a promise of one. */
async function open({ answer = options(), runs = [], spaces = [] } = {}) {
  const w = world({ files: { [FILE]: file(APP), [ISSUES]: cache() }, folders: { "/code/app": repo("/code/app") } });
  w.runs = runs;
  const s = { w, options: answer, started: { id: "r2", worktree: TREES + "fix-app-1", space: "sp2", stages: [] }, closed: [], ran: [], focused: 0 };
  w.helper = async (args) => {
    const got = await (args[1] === "options" ? s.options : s.started);
    return got instanceof Error ? { code: 1, stderr: got.message } : { stdout: JSON.stringify(got) };
  };
  host.spaces = () => spaces;
  host.props = () => ({ overlay: "o1" });
  host.closeOverlay = (id) => s.closed.push(id);
  host.run = async (name, args) => { s.ran.push([name, args]); };
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.every = (ms, f) => { cx.timers.push([ms, f]); return { cancel() {} }; };
  cx.timer.after = () => ({ cancel() {} }); // the wait before an issue's comments are fetched: it never passes here
  cx.focus_handle = () => ({ focus: () => { s.focused++; } });
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  const text = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  const key = async (name, modifiers = {}) => { called(byId(draw(), "factory"), "on_key_down")[0]({ key: name, modifiers }, cx); await settle(); };
  const escape = async () => { called(byId(draw(), "factory"), "on_action")[1]({}, cx); await settle(); };
  const sent = (what) => w.commands.filter(([, script, command]) => script?.endsWith("runs.mjs") && command === what).map((c) => c.slice(3));
  const off = (id) => called(byId(draw(), id), "opacity") !== undefined;
  Object.assign(s, { cx, view, draw, tap, text, key, escape, sent, off, starts: () => sent("start") });
  await tap("project-app");
  await key("j"); // APP-1
  return s;
}
/** The answer of a helper command, given later. */
function later() {
  let give;
  const answer = new Promise((done) => { give = done; });
  return { answer, give: async (value) => { give(value); await settle(); } };
}
const START = ["--issue", "jira:APP-1", "--runbook", "fix", "--root", "/code/app", "--branch", "fix/app-1", "--folder", TREES + "fix-app-1"];

test("the button and s open it; s does nothing with no issue, in the search or with a modifier", async () => {
  const s = await open();
  for (const modifier of ["control", "alt", "platform", "shift"]) await s.key("s", { [modifier]: true });
  s.view.fields.search.focus();
  await s.key("s");
  await s.escape();
  s.view.selected = null;
  await s.key("s");
  assert.equal(byId(s.draw(), "start-work"), null);
  await s.key("j");
  await s.key("s");
  assert.ok(byId(s.draw(), "start-work"));
  await s.escape();
  await s.tap("issue-start");
  assert.ok(byId(s.draw(), "start-work"));
  assert.deepEqual(s.sent("options"), Array(2).fill(["--issue", "jira:APP-1", "--root", "/code/app"]));
});

test("it says it is looking, then shows the issue, the suggested runbook, and where the run goes", async () => {
  const look = later(), s = await open({ answer: look.answer });
  await s.key("s");
  assert.match(s.text("start-looking"), /Looking up/);
  assert.match(s.text("start-work"), /APP-1 · Title APP-1/);
  assert.ok(s.off("start-go-ahead"));
  await s.tap("start-go-ahead");
  await s.key("enter");
  assert.deepEqual(s.starts(), []);
  await look.give(options());
  assert.equal(s.text("start-looking"), null);
  assert.ok(!s.off("start-go-ahead"));
  assert.match(s.text("runbook-fix"), /suggested\nAbout fix\nplan  →  build/);
  assert.match(s.text("start-where"), /new space under the root, in ~\/\.herdr\/worktrees\/app\/fix-app-1 on branch fix\/app-1,/);
  assert.match(s.text("runbook-broken"), /Can't be used: it has no stages/);
  assert.equal(byId(s.draw(), "runbook-broken") && called(byId(s.draw(), "runbook-broken"), "on_click"), undefined);
  await s.tap("runbook-feature");
  assert.match(s.text("start-where"), /feature-app-1 on branch feature\/app-1,/);
});

test("Start uses the root and the shown branch and folder, writes no file, and leaves the message in the details", async () => {
  const s = await open();
  await s.key("s");
  await s.tap("start-go-ahead");
  assert.deepEqual(s.starts(), [START]);
  assert.equal(byId(s.draw(), "start-work"), null);
  assert.deepEqual([s.w.writes, s.closed], [[], []]);
  assert.match(s.text("handed"), /Handed to the factory\nGo to its space/);
  assert.doesNotMatch(s.text("issue-list"), /Handed|factory/);
  await s.tap("handed-go");
  assert.deepEqual([s.ran, s.closed], [[["space.new", { folder: TREES + "fix-app-1", machine: "" }]], ["o1"]]);
});

test("the message's way takes the run's newest state from the list, and it goes for good with another issue", async () => {
  const s = await open({ spaces: [{ id: "sp7", tabs: [], folder: "/x" }] });
  await s.key("s");
  await s.key("enter");
  s.w.runs = [going({ id: "r2", space: "sp7" })];
  globalThis[Symbol.for("herdr-factory.runs.v1")].runs = s.w.runs;
  await s.tap("handed-go");
  assert.deepEqual(s.ran, [["space.select", { id: "sp7" }]]);
  await s.key("j");
  assert.equal(byId(s.draw(), "handed"), null);
  await s.key("k");
  assert.equal(byId(s.draw(), "handed"), null);
});

test("Escape closes only the dialog, and the keys of the tab work again", async () => {
  const s = await open();
  s.view.fields.search.set_value("APP");
  await s.key("s");
  const before = s.focused;
  await s.escape();
  assert.deepEqual([byId(s.draw(), "start-work"), s.closed, s.view.selected, s.view.fields.search.value()], [null, [], "jira:APP-1", "APP"]);
  assert.ok(s.focused > before, "the screen has the keyboard");
  await s.key("j");
  assert.equal(s.view.selected, "jira:APP-2");
  await s.key("s");
  assert.ok(byId(s.draw(), "start-work"));
  await s.tap("start-cancel");
  assert.equal(byId(s.draw(), "start-work"), null);
});

test("nothing reaches the screen behind: keys, a press and the wheel", async () => {
  const s = await open();
  await s.key("s");
  for (const k of ["j", "k", "down", "/", "r", "o", "s"]) await s.key(k);
  for (const modifier of ["control", "alt", "platform", "shift"]) await s.key("enter", { [modifier]: true });
  assert.deepEqual([s.view.selected, s.view.editing, s.starts(), s.sent("options").length], ["jira:APP-1", null, [], 1]);
  assert.deepEqual(s.w.commands.filter(([c, script]) => c === "xdg-open" || script?.endsWith("issues.mjs")), []);
  const backdrop = byId(s.draw(), "start-backdrop");
  assert.ok(called(backdrop, "absolute") && called(backdrop, "inset_0"));
  assert.equal(called(backdrop, "on_click"), undefined);
  for (const event of ["on_mouse_down", "on_scroll_wheel"]) {
    let stopped = 0;
    called(backdrop, event).at(-1)({}, { stop_propagation: () => { stopped++; } });
    assert.equal(stopped, 1, event);
  }
});

test("while a start is going, Enter, Escape, Cancel and Start do nothing", async () => {
  const start = later(), s = await open();
  s.started = start.answer;
  await s.key("s");
  await s.key("enter");
  assert.match(s.text("start-go-ahead"), /Starting…/);
  assert.ok(s.off("start-go-ahead") && s.off("start-cancel"));
  await s.key("enter");
  await s.escape();
  await s.tap("start-cancel");
  await s.tap("start-go-ahead");
  await s.tap("runbook-feature");
  assert.ok(byId(s.draw(), "start-work"));
  assert.deepEqual([s.starts(), s.closed], [[START], []]);
  await start.give({ id: "r2", worktree: TREES + "x", stages: [] });
  assert.equal(byId(s.draw(), "start-work"), null);
});

test("a failed start keeps the reason, shows the new name, and can start again", async () => {
  const s = await open();
  await s.key("s");
  s.started = new Error("the branch was taken meanwhile");
  s.options = options({ runbooks: [runbook("fix", { branch: "fix/app-1-2", folder: "/trees/fix-app-1-2" })] });
  await s.key("enter");
  assert.equal(s.text("start-error"), "the branch was taken meanwhile");
  assert.match(s.text("start-where"), /on branch fix\/app-1-2,/);
  assert.equal(byId(s.draw(), "handed"), null);
  s.started = { id: "r2", worktree: TREES + "x", stages: [] };
  await s.key("enter");
  assert.deepEqual(s.starts().map((c) => c.slice(-4)), [["--branch", "fix/app-1", "--folder", TREES + "fix-app-1"], ["--branch", "fix/app-1-2", "--folder", "/trees/fix-app-1-2"]]);
  assert.equal(byId(s.draw(), "start-work"), null);
});

test("what is missing for a run shows, and Start is disabled", async () => {
  const s = await open({ answer: options({ missing: ["The shepherd skill isn't installed.", "These shepherd roles aren't installed: worker."] }) });
  await s.key("s");
  assert.equal(s.text("start-missing-0"), "The shepherd skill isn't installed.");
  assert.match(s.text("start-missing-1"), /worker/);
  assert.ok(s.off("start-go-ahead"));
  await s.key("enter");
  assert.deepEqual(s.starts(), []);
});

test("a run going: it is named, Enter goes to its space and closes the screen, Start another starts", async () => {
  const s = await open({ answer: options({ going: "r1" }), runs: [going()], spaces: [{ id: "sp9", tabs: [], folder: "/x" }] });
  await s.key("s");
  assert.match(s.text("start-going"), /Run r1 is already working/);
  assert.equal(s.text("start-go-ahead"), "Start another");
  await s.key("enter");
  assert.deepEqual([s.ran, s.closed, s.starts()], [[["space.select", { id: "sp9" }]], ["o1"], []]);
  await s.tap("start-go-ahead");
  assert.deepEqual(s.starts(), [[...START, "--again"]]);
});

test("a run with no space to go to has no button, and Enter starts nothing", async () => {
  const s = await open({ answer: options({ going: "r1" }), runs: [going({ space: "closed", gone: true })] });
  await s.key("s");
  assert.ok(byId(s.draw(), "start-going"));
  assert.equal(byId(s.draw(), "start-go"), null);
  await s.key("enter");
  assert.deepEqual([s.ran, s.closed, s.starts()], [[], [], []]);
});

test("a gone root says so, offers Setup, and Start is disabled", async () => {
  const s = await open({ answer: options({ root: { folder: "/code/app", problem: "The project's root folder /code/app is gone." }, runbooks: [runbook("fix", { branch: null, folder: null })] }) });
  await s.key("s");
  assert.equal(s.text("start-root"), "The project's root folder /code/app is gone.");
  assert.equal(byId(s.draw(), "start-where"), null);
  assert.ok(s.off("start-go-ahead"));
  await s.key("enter");
  assert.deepEqual(s.starts(), []);
  await s.tap("start-setup");
  assert.deepEqual([byId(s.draw(), "start-work"), s.view.tab], [null, "setup"]);
  assert.ok(byId(s.draw(), "setup"));
});

test("an answer for a dialog that was closed, or opened for another issue, is dropped", async () => {
  const first = later(), second = later(), s = await open({ answer: first.answer });
  await s.key("s");
  await s.escape();
  await s.key("j");
  s.options = second.answer;
  await s.key("s");
  await first.give(options({ going: "r1" }));
  assert.ok(byId(s.draw(), "start-looking"));
  assert.equal(byId(s.draw(), "start-going"), null);
  await s.escape();
  await second.give(new Error("late"));
  assert.deepEqual([byId(s.draw(), "start-work"), byId(s.draw(), "note")], [null, null]);
});

test("a look that fails says why, and Start is disabled", async () => {
  const s = await open({ answer: new Error("that issue isn't in the last fetched list") });
  await s.key("s");
  assert.match(s.text("start-error"), /isn't in the last fetched list/);
  assert.equal(s.text("start-looking"), null);
  assert.ok(s.off("start-go-ahead"));
  assert.ok(!all(s.draw()).some((x) => called(x, "id")?.[0] === "runbooks"));
});
