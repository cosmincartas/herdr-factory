// The Start work dialog of the Issues tab: what it shows, its keys, the start, and what goes after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const UPDATED = Date.now() - 3600e3; // one time for all: the list is sorted by it
const issue = (ref) => ({ key: `jira:${ref}`, source: "jira", provider: "jira", ref, title: "Title " + ref, url: "https://x.test/" + ref,
  status: "Open", category: "todo", type: null, priority: null, assignees: [], labels: [], updated: UPDATED, body: "", assignedToMe: false });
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
  s.view.issues.search.focus();
  await s.key("s");
  await s.escape();
  s.view.issues.selected = null;
  await s.key("s");
  assert.equal(byId(s.draw(), "start-work"), null);
  await s.key("j");
  await s.key("s");
  assert.ok(byId(s.draw(), "start-work"));
  await s.escape();
  s.view.issues.search.focus();
  await s.tap("issue-start");
  assert.ok(byId(s.draw(), "start-work"));
  assert.equal(s.view.keyboard.typing, null, "the dialog takes the keyboard from the search");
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

const gate = (id, title, on) => ({ id, title, on });

test("the chosen runbook's approval gates show, read-only, and follow the choice", async () => {
  const s = await open({ answer: options({ runbooks: [
    runbook("feature", { gates: [gate("specs", "Specs", true), gate("plan", "Implementation plan", true)], gatesError: null }),
    runbook("fix", { gates: [gate("fix", "Fix path", false)], gatesError: null }),
    runbook("docs", { gates: [], gatesError: null }),
  ] }) });
  await s.key("s");
  assert.equal(s.text("start-gates"), "No approval gate is on.");
  await s.tap("runbook-feature");
  assert.equal(s.text("start-gates"), "Stops for your approval at: Specs, Implementation plan.");
  assert.equal(called(byId(s.draw(), "start-gates"), "on_click"), undefined);
  await s.tap("runbook-docs");
  assert.equal(s.text("start-gates"), null);
  assert.ok(!s.off("start-go-ahead"));
});

test("gate settings that can't be used: the dialog says why, and Start is off for runbooks with gates", async () => {
  const why = "~/.config/herdr-factory/gates.json can't be used: it isn't JSON.";
  const s = await open({ answer: options({ runbooks: [runbook("fix", { gates: [gate("fix", "Fix path", null)], gatesError: why }), runbook("docs", { gates: [], gatesError: null })] }) });
  await s.key("s");
  assert.equal(s.text("start-gates"), "✕\n" + why);
  assert.ok(s.off("start-go-ahead"));
  await s.key("enter");
  await s.tap("start-go-ahead");
  assert.deepEqual(s.starts(), []);
  await s.tap("runbook-docs");
  assert.ok(!s.off("start-go-ahead"));
});

test("Start uses the root and the shown branch and folder, writes no file, and closes the screen; it opens no space itself", async () => {
  for (const how of ["click", "enter"]) {
    const s = await open();
    await s.key("s");
    if (how === "click") await s.tap("start-go-ahead");
    else await s.key("enter");
    assert.deepEqual(s.starts(), [START], how);
    assert.deepEqual([s.closed, s.ran, s.w.writes], [["o1"], [], []], how);
    // Until Herdr has taken the screen down, nothing starts a second run.
    assert.match(s.text("start-go-ahead"), /Starting…/);
    await s.key("enter");
    await s.tap("start-go-ahead");
    assert.deepEqual([s.starts(), s.closed], [[START], ["o1"]], how);
  }
});

test("an answer after the screen closed closes nothing, also with the Factory open on another overlay", async () => {
  for (const overlay of ["o1", "o2"]) {
    const start = later(), s = await open();
    s.started = start.answer;
    await s.key("s");
    await s.key("enter");
    s.view.close();
    host.props = () => ({ overlay });
    await start.give({ id: "r2", worktree: TREES + "x", space: "sp2", stages: [] });
    assert.deepEqual([s.closed, s.ran], [[], []], overlay);
  }
});

test("Escape closes only the dialog, and the keys of the tab work again", async () => {
  const s = await open();
  s.view.issues.search.set_value("APP");
  await s.key("s");
  const before = s.focused;
  await s.escape();
  assert.deepEqual([byId(s.draw(), "start-work"), s.closed, s.view.issues.selected, s.view.issues.search.value()], [null, [], "jira:APP-1", "APP"]);
  assert.ok(s.focused > before, "the screen has the keyboard");
  await s.key("j");
  assert.equal(s.view.issues.selected, "jira:APP-2");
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
  assert.deepEqual([s.view.issues.selected, s.view.keyboard.typing, s.starts(), s.sent("options").length], ["jira:APP-1", null, [], 1]);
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
  assert.deepEqual(s.closed, ["o1"]);
});

test("a failed start keeps the reason, shows the new name, and can start again", async () => {
  const s = await open();
  await s.key("s");
  s.started = new Error("the branch was taken meanwhile");
  s.options = options({ runbooks: [runbook("fix", { branch: "fix/app-1-2", folder: "/trees/fix-app-1-2" })] });
  await s.key("enter");
  assert.equal(s.text("start-error"), "✕\nthe branch was taken meanwhile");
  assert.match(s.text("start-where"), /on branch fix\/app-1-2,/);
  assert.deepEqual(s.closed, []);
  s.started = { id: "r2", worktree: TREES + "x", stages: [] };
  await s.key("enter");
  assert.deepEqual(s.starts().map((c) => c.slice(-4)), [["--branch", "fix/app-1", "--folder", TREES + "fix-app-1"], ["--branch", "fix/app-1-2", "--folder", "/trees/fix-app-1-2"]]);
  assert.deepEqual(s.closed, ["o1"]);
});

test("what is missing for a run shows, and Start is disabled", async () => {
  const s = await open({ answer: options({ missing: ["The shepherd skill isn't installed.", "These shepherd roles aren't installed: worker."] }) });
  await s.key("s");
  assert.equal(s.text("start-missing-0"), "✕\nThe shepherd skill isn't installed.");
  assert.match(s.text("start-missing-1"), /worker/);
  assert.ok(s.off("start-go-ahead"));
  await s.key("enter");
  assert.deepEqual(s.starts(), []);
});

test("a run going: it is named, and Enter goes to its space and closes the screen", async () => {
  const s = await open({ answer: options({ going: "r1" }), runs: [going()], spaces: [{ id: "sp9", tabs: [], folder: "/x" }] });
  await s.key("s");
  assert.match(s.text("start-going"), /Run r1 is already working/);
  assert.equal(s.text("start-go-ahead"), "Start another");
  await s.key("enter");
  assert.deepEqual([s.ran, s.closed, s.starts()], [[["space.select", { id: "sp9" }]], ["o1"], []]);
});

test("Start another closes the screen and leaves the space of the run that is going alone", async () => {
  const s = await open({ answer: options({ going: "r1" }), runs: [going()], spaces: [{ id: "sp9", tabs: [], folder: "/x" }] });
  await s.key("s");
  await s.tap("start-go-ahead");
  assert.equal(byId(s.draw(), "start-go"), null);
  await s.key("enter");
  assert.deepEqual([s.starts(), s.closed, s.ran], [[[...START, "--again"]], ["o1"], []]);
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
  assert.equal(s.text("start-root"), "✕\nThe project's root folder /code/app is gone.");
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

// ---------- Start from ----------

const branch = (name, more) => ({ ref: (more?.kind === "remote" ? "refs/remotes/" : "refs/heads/") + name, name, kind: "local", at: 1, ...more });
const MAIN = branch("origin/main", { kind: "remote" }), RELEASE = branch("origin/release/2.4", { kind: "remote" }), LOCAL = branch("topic");
const withBranches = (more) => options({ branches: [LOCAL, RELEASE, MAIN], defaultBase: { ref: MAIN.ref, name: MAIN.name }, ...more });
const vlist = (s) => all(s.draw()).find((x) => x.fake.tag === "vlist") ?? null;
/** The rows the list builds for `start`…`end`, as text. */
const rows = (s, start = 0, end = vlist(s).fake.args[1]) => vlist(s).fake.args[4]({ start, end }).map((r) => says(r).replaceAll("\n", " "));
const type = async (s, text) => { s.view.dialog.from.input.set_value(text); await settle(); };
/** Enter in the filter field: the field's submit and the key on the screen, in either order. */
async function enterInFilter(s, order) {
  for (const what of order) {
    if (what === "key") await s.key("enter");
    else { s.view.dialog.from.input.tell("submit"); await settle(); }
  }
}
async function dialog(answer = withBranches()) {
  const s = await open({ answer });
  await s.key("s");
  return s;
}
const base = (ref) => [...START, "--base", ref];

test("Start from shows the default, marked, and an untouched start sends no --base", async () => {
  const s = await dialog();
  assert.match(s.text("start-from"), /^origin\/main\ndefault\n/);
  assert.match(s.text("start-where"), /on branch fix\/app-1, from origin\/main, and starts/);
  assert.equal(vlist(s), null);
  await s.key("enter");
  assert.deepEqual(s.starts(), [START]);
});

test("a picked remote or local branch is sent by its full ref; picking the default sends none", async () => {
  for (const [at, want] of [[0, base(LOCAL.ref)], [1, base(RELEASE.ref)], [2, START]]) {
    const s = await dialog();
    await s.tap("start-from");
    assert.equal(rows(s).length, 3);
    assert.match(rows(s)[2], /^origin\/main default remote /);
    const before = s.focused;
    called(vlist(s), "on_item_click")[0](vlist(s).fake.args[3](at), s.cx);
    await settle();
    assert.equal(vlist(s), null);
    assert.ok(s.focused > before, "the screen has the keyboard again");
    assert.ok(s.text("start-where").includes(`, from ${[LOCAL, RELEASE, MAIN][at].name}, and starts`));
    await s.key("enter");
    assert.deepEqual(s.starts(), [want]);
  }
});

test("Down opens the list on the selected branch, Up and Down move and wrap, Escape closes only the list", async () => {
  const s = await dialog();
  await s.key("up");
  assert.equal(vlist(s), null);
  await s.key("down");
  assert.equal(s.view.dialog.from.at, 2);
  assert.equal(s.view.keyboard.typing, s.view.dialog.from.input);
  await s.key("down");
  assert.equal(s.view.dialog.from.at, 0);
  await s.key("up");
  await s.key("up");
  assert.deepEqual([s.view.dialog.from.at, s.view.dialog.from.scroll.at], [1, 1]);
  await s.escape();
  assert.deepEqual([vlist(s), s.view.keyboard.typing, !!byId(s.draw(), "start-work")], [null, null, true]);
  assert.match(s.text("start-from"), /^origin\/main/);
  await s.escape();
  assert.equal(byId(s.draw(), "start-work"), null);
});

test("one Enter picks once and never starts, however the field's submit and the key arrive", async () => {
  for (const order of [["key", "submit"], ["submit", "key"]]) {
    const s = await dialog();
    await s.key("down");
    await type(s, "release");
    await enterInFilter(s, order);
    assert.deepEqual([vlist(s), s.starts()], [null, []], order.join());
    assert.match(s.text("start-from"), /^origin\/release\/2\.4\n▾/);
    await s.key("enter"); // the next press starts
    assert.deepEqual(s.starts(), [base(RELEASE.ref)], order.join());
  }
});

test("a held Enter picks and doesn't start; a submit without the key doesn't eat the next press", async () => {
  const s = await dialog();
  await s.key("down");
  await s.key("enter");
  called(byId(s.draw(), "factory"), "on_key_down")[0]({ key: "enter", modifiers: {}, is_held: true }, s.cx);
  await settle();
  assert.deepEqual(s.starts(), []);
  await s.key("down");
  await enterInFilter(s, ["submit"]);
  called(byId(s.draw(), "factory"), "on_key_up")[0]({ key: "enter", modifiers: {} }, s.cx);
  await s.key("enter");
  assert.deepEqual(s.starts(), [START]);
});

test("the filter narrows the list, and Enter on an empty one does nothing", async () => {
  const s = await dialog();
  await s.key("down");
  await type(s, "ORIGIN/");
  assert.equal(rows(s).length, 2);
  await type(s, "nothing");
  assert.equal(vlist(s), null);
  assert.match(s.text("from-none"), /No matching/);
  await s.key("down");
  await enterInFilter(s, ["key", "submit"]);
  assert.ok(byId(s.draw(), "from-filter"));
  assert.deepEqual(s.starts(), []);
});

test("another runbook and a failed start keep the branch, even one that is no longer listed", async () => {
  const s = await dialog();
  await s.key("down");
  await s.key("up");
  await s.key("enter");
  await s.tap("runbook-feature");
  assert.match(s.text("start-where"), /feature\/app-1, from origin\/release\/2\.4,/);
  await s.tap("runbook-fix");
  s.started = new Error("that branch is gone");
  s.options = withBranches({ branches: [LOCAL, MAIN] });
  await s.key("enter");
  assert.equal(s.text("start-error"), "✕\nthat branch is gone");
  assert.match(s.text("start-from"), /^origin\/release\/2\.4\n/);
  await s.key("down");
  assert.deepEqual([rows(s).length, s.view.dialog.from.at], [2, 0]);
  await s.escape();
  await s.key("enter");
  assert.deepEqual(s.starts(), [base(RELEASE.ref), base(RELEASE.ref)]);
});

test("a start closes the list, and then the field and the keys do nothing", async () => {
  const start = later(), s = await dialog();
  s.started = start.answer;
  await s.tap("start-from");
  await s.tap("start-go-ahead");
  assert.equal(vlist(s), null);
  assert.equal(called(byId(s.draw(), "start-from"), "on_click"), undefined);
  await s.key("down");
  assert.equal(vlist(s), null);
  await s.escape();
  assert.ok(byId(s.draw(), "start-work"));
  await start.give({ id: "r2", worktree: TREES + "x", stages: [] });
});

test("hundreds of long branches: only the rows asked for are built, and the highlight is scrolled to", async () => {
  const many = Array.from({ length: 600 }, (_, k) => branch(`feat/${k}-${"long-".repeat(30)}`));
  const s = await dialog(withBranches({ branches: [...many, MAIN] }));
  await s.tap("start-from");
  assert.deepEqual(vlist(s).fake.args.slice(0, 3), ["from-rows", 601, 24]);
  assert.equal(s.view.dialog.from.scroll.at, 600);
  assert.equal(rows(s, 100, 106).length, 6);
  await s.key("down");
  assert.equal(s.view.dialog.from.scroll.at, 0);
  const name = all(vlist(s).fake.args[4]({ start: 0, end: 1 })[0]).find((x) => says(x) === many[0].name && called(x, "truncate"));
  assert.ok(name, "a row's name is truncated");
  await s.key("enter");
  assert.ok(all(byId(s.draw(), "start-from")).some((x) => says(x) === many[0].name && called(x, "truncate")));
  const cut = `${many[0].name.slice(0, 28)}…${many[0].name.slice(-28)}`;
  assert.ok(s.text("start-where").includes(`on branch fix/app-1, from ${cut}, and starts`));
  await s.key("enter");
  assert.deepEqual(s.starts(), [base(many[0].ref)]);
});

test("the delayed focus of a list whose dialog was cancelled, also when opened again, takes no keyboard", async () => {
  const s = await dialog(), pending = [];
  s.cx.timer.after = (ms, f) => { if (ms === 50) pending.push(f); return { cancel() {} }; }; // not the wait for comments
  const late = async () => { for (const f of pending.splice(0)) f(); await settle(); };
  await s.key("down");
  await late();
  assert.equal(s.view.keyboard.typing, s.view.dialog.from.input); // while it is open, it does focus the field
  await s.escape();
  await s.key("down");
  await s.tap("start-cancel");
  await late();
  assert.equal(s.view.keyboard.typing, null);
  await s.key("j");
  assert.equal(s.view.issues.selected, "jira:APP-2");
  await s.key("s");
  await s.key("down");
  await s.tap("start-cancel");
  await s.key("s");
  await late();
  assert.equal(s.view.keyboard.typing, null);
  await s.key("down"); // the new dialog's list works
  assert.ok(vlist(s));
});

test("no default branch, a root with a problem, and an answer without branches", async () => {
  const detached = await dialog(withBranches({ defaultBase: null }));
  assert.match(detached.text("start-from"), /^What is checked out\ndefault/);
  assert.doesNotMatch(detached.text("start-where"), /, from /);
  await detached.key("enter");
  assert.deepEqual(detached.starts(), [START]);
  for (const answer of [options(), withBranches({ root: { folder: "/code/app", problem: "gone" }, branches: [], defaultBase: null })]) {
    const s = await dialog(answer);
    await s.key("down");
    assert.deepEqual([byId(s.draw(), "start-from"), vlist(s)], [null, null]);
  }
});

test("the choice is not kept for the next dialog", async () => {
  const s = await dialog();
  await s.key("down");
  await s.key("up");
  await s.key("enter");
  await s.escape();
  await s.key("s");
  assert.match(s.text("start-from"), /^origin\/main\ndefault/);
  assert.deepEqual(s.w.writes, []);
});

test("the dialog's project removed elsewhere: it closes and the Dashboard shows", async () => {
  const s = await open();
  await s.key("s");
  s.w.files.set(FILE, file());
  s.cx.timers[0][1](s.cx);
  await settle();
  assert.deepEqual([byId(s.draw(), "start-work"), !!byId(s.draw(), "page-dashboard")], [null, true]);
});

const HUNT = { ...withBranches(), issue: null, suggested: "hunt", runbooks: [runbook("hunt", { branch: "chore/hunt", folder: TREES + "chore-hunt" })] };
const HUNTS = ["--runbook", "hunt", "--root", "/code/app", "--branch", "chore/hunt", "--folder", TREES + "chore-hunt"];

test("Hunt for bugs… needs no issue: pick the branch, and Start sends it", async () => {
  const s = await open({ answer: HUNT });
  s.view.issues.selected = null;
  await s.tap("hunt");
  assert.deepEqual(s.sent("options"), [["--runbook", "hunt", "--root", "/code/app"]]);
  assert.match(s.text("start-work"), /^Hunt for bugs\n/);
  assert.match(s.text("start-where"), /on branch chore\/hunt, from origin\/main, and starts/);
  await s.tap("start-from");
  called(vlist(s), "on_item_click")[0](vlist(s).fake.args[3](1), s.cx);
  await settle();
  await s.key("enter");
  assert.deepEqual([s.starts(), s.closed], [[[...HUNTS, "--base", RELEASE.ref]], ["o1"]]);
});

test("Hunt for bugs… is on both tabs of a project, not on the Dashboard; untouched it starts from the default branch", async () => {
  const s = await open({ answer: HUNT });
  await s.tap("nav-dashboard");
  assert.equal(byId(s.draw(), "hunt"), null);
  await s.tap("project-app");
  assert.ok(byId(s.draw(), "hunt"));
  await s.tap("tab-setup");
  await s.tap("hunt");
  await s.tap("start-go-ahead");
  assert.deepEqual(s.starts(), [HUNTS]);
});
