// Another machine with herdr-factory: its projects, issues and runs on this computer's Factory screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../runs/test/fakes.mjs";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.js");

const APP = project("app", { jira: ["APP"] });
const issue = (ref) => ({ key: "jira:" + ref, source: "jira", provider: "jira", ref, title: "Title " + ref, url: "https://x.test/" + ref, status: "Open", category: "todo",
  type: null, priority: null, assignees: [], labels: [], updated: 1, body: "", assignedToMe: false });
const cache = (...refs) => JSON.stringify({ version: 1, generated: Date.now(), projects: [{ id: "app", github: [], jira: ["APP"], units: ["jira:APP"] }],
  units: [{ id: "jira:APP", provider: "jira", name: "APP", source: "jira", host: "https://jira.test", limit: 100, fetched: Date.now(), truncated: false, error: null, issues: refs.map(issue) }] });
const run = (id, more) => ({ id, dir: "/runs/" + id, created: Date.now() - 60e3, status: "running", text: null, ended: null, space: "s" + id, worktree: "/trees/" + id, repo: "/code/app", branch: "b", terminal: null, runbook: "bug", runbookTitle: "Fix a bug",
  reportAt: null, events: [], reviews: [], issue: { ref: "APP-1", title: "Run " + id }, stages: [{ id: "fix", state: "working" }], ...more });
const J = (path) => path.replace("/home/me", "/home/j");
const FAR = { files: { [J(FILE)]: file(APP), [J(ISSUES)]: cache("APP-1", "APP-2") } };
const FOLDER = "/home/j/.herdr/worktrees/app/fix-app-1";
const OPTIONS = { issue: { key: "jira:APP-1", ref: "APP-1", title: "Title APP-1" }, root: { folder: "/code/app", problem: null }, missing: [], going: null, suggested: "fix",
  runbooks: [{ name: "fix", title: "FIX", description: "", stages: ["fix"], error: null, branch: "fix/app-1", folder: FOLDER, gates: [{ id: "specs", title: "Specs", on: false }] }] };

async function open({ jarvis = FAR, runs = [], props } = {}, before = () => {}) {
  const w = world({ files: { [FILE]: file(APP), [ISSUES]: cache("APP-9") }, folders: { "/code/app": repo("/code/app") }, jarvis });
  w.runs = runs;
  const s = { w, ran: [], notes: [], closed: [] };
  Object.assign(host, { props: () => ({ overlay: "o1", ...props }), closeOverlay: (id) => s.closed.push(id), run: (name, args) => { s.ran.push([name, args]); }, notify: (n) => s.notes.push(n) });
  before(w);
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.every = (ms, f) => { cx.timers.push([ms, f]); return { cancel() {} }; };
  cx.timer.after = () => ({ cancel() {} });
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  const text = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  const off = (id) => called(byId(draw(), id), "opacity") !== undefined;
  const there = (what) => w.jarvis.commands.filter((c) => c[0] === "env" && c[4] === what).map((c) => c.slice(5));
  return Object.assign(s, { cx, view, draw, tap, text, off, there });
}
const cards = (s) => all(s.draw()).map((x) => called(x, "id")?.[0]).filter((id) => id?.startsWith("card-"));

test("the menu has this computer's projects, then jarvis's under its name, each with its own issues", async () => {
  const s = await open();
  assert.equal(s.text("factory-menu"), ["Factory", "Dashboard", "Projects", "+", "This computer", "A", "app", "1", "jarvis", "A", "app", "2"].join("\n"));
  await s.tap("project-jarvis/app");
  assert.match(s.text("page-project-jarvis/app"), /^app\njarvis\n/);
  assert.deepEqual(["row-jira:APP-1", "row-jira:APP-9"].map((id) => !!byId(s.draw(), id)), [true, false]);
  await s.tap("tab-setup");
  assert.match(s.text("setup"), /This project is on jarvis\. Change it in the Factory there\./);
  for (const id of ["root-change", "rename", "remove", "jira-add"]) assert.equal(byId(s.draw(), id), null);
});

test("a machine without herdr-factory changes nothing on the screen", async () => {
  const s = await open({}, (w) => { const { exec } = host; host.exec = async (cmd, args, o) => (o?.on && cmd === "env" ? { code: 1, stdout: "", stderr: "Cannot find module '/j/app/mods/runs/helper/runs.mjs'" } : exec(cmd, args, o)); });
  assert.equal(s.text("factory-menu"), ["Factory", "Dashboard", "Projects", "+", "A", "app", "1"].join("\n"));
  assert.equal(byId(s.draw(), "run-machine"), null);
});

test("the issues file of jarvis is sent over again only when it changed", async () => {
  const s = await open({}, () => { const { exec } = host; host.exec = async (cmd, args, o) => (o?.on && args[1]?.startsWith("stat") ? { code: 0, stdout: "1 2 3", stderr: "" } : exec(cmd, args, o)); });
  const cats = () => s.w.jarvis.commands.filter(([c]) => c === "cat").length;
  assert.equal(cats(), 1);
  s.cx.timers[0][1](s.cx); await settle();
  assert.equal(cats(), 1);
});

test("the Dashboard has the runs of both machines, with jarvis's name on its own, and a choice of the machine", async () => {
  const s = await open({ jarvis: { ...FAR, runs: [run("a")] }, runs: [run("a"), run("b", { repo: "/code/other" })] });
  assert.deepEqual(cards(s).sort(), ["card-a", "card-b", "card-jarvis/a"]);
  assert.match(s.text("card-jarvis/a"), /app\njarvis\n/);
  assert.doesNotMatch(s.text("card-a"), /jarvis/);
  const unfold = (list) => called(byId(s.draw(), list), "on_open_change")[0](true, s.cx);
  unfold("run-machines"); await s.tap("run-machine:jarvis");
  assert.deepEqual(cards(s), ["card-jarvis/a"]);
  unfold("run-machines"); await s.tap("run-machine-here");
  assert.deepEqual(cards(s).sort(), ["card-a", "card-b"]);
  unfold("run-projects"); await s.tap("run-project:jarvis/app"); // on the other machine
  assert.match(s.text("run-above"), /No runs in app on this computer\./);
  unfold("run-machines"); await s.tap("run-machine-all");
  assert.deepEqual(cards(s), ["card-jarvis/a"]);
});

test("Start work on jarvis: made there, without a window there, and its space opens here", async () => {
  const s = await open(), viewer = { folder: FOLDER, argv: ["sh", "-c", "view"] };
  s.w.jarvis.helper = async (args) => ({ stdout: JSON.stringify(args[1] === "options" ? OPTIONS : { id: "r2", worktree: FOLDER, viewer }) });
  await s.tap("project-jarvis/app"); await s.tap("row-jira:APP-1"); await s.tap("issue-start");
  assert.deepEqual(s.there("options"), [["--issue", "jira:APP-1", "--root", "/code/app"]]);
  assert.match(s.text("start-work"), /^Start work\njarvis\n/);
  assert.match(s.text("start-where"), new RegExp(`^Runs on jarvis\\. Makes a new space there, in ${FOLDER} on branch fix/app-1, opens it here too,`));
  assert.equal(s.text("start-gates"), "No approval gate is on. The gates are set on jarvis.");
  assert.equal(s.text("start-go-ahead"), "Start on jarvis");
  await s.tap("start-go-ahead");
  assert.deepEqual(s.there("start"), [["--issue", "jira:APP-1", "--runbook", "fix", "--root", "/code/app", "--branch", "fix/app-1", "--folder", FOLDER, "--no-view"]]);
  assert.deepEqual([s.ran, s.closed, s.notes], [[["space.new", { folder: FOLDER, machine: "jarvis", argv: viewer.argv }]], ["o1"], []]);
  assert.equal(s.w.commands.some((c) => c.includes("start")), false); // nothing here
});

test("Start work on jarvis: a run that goes there leads to its space", async () => {
  const s = await open({ jarvis: { ...FAR, runs: [run("a")] } });
  s.w.jarvis.helper = async () => ({ stdout: JSON.stringify({ ...OPTIONS, going: "a" }) });
  await s.tap("project-jarvis/app"); await s.tap("row-jira:APP-1"); await s.tap("issue-start"); await s.tap("start-go");
  assert.deepEqual(s.ran, [["space.new", { folder: "/trees/a", machine: "jarvis" }]]);
});

test("jarvis can't be reached: its last state stays, and nothing can be started there", async () => {
  const s = await open({ jarvis: { ...FAR, runs: [run("a"), run("b", { status: "done", ended: 1 })] } });
  await s.tap("project-jarvis/app"); await s.tap("row-jira:APP-1");
  assert.equal(s.off("issue-start"), false);
  s.w.jarvis.layout = "unavailable";
  assert.equal(s.off("issue-start"), true);
  assert.match(s.text("issues-away"), /Can't reach jarvis\. The issues are from just now, and Start work is off until it is back\.\nTry again/);
  assert.match(s.text("factory-menu"), /\njarvis · not reached\n/);
  await s.tap("nav-dashboard");
  assert.match(s.text("card-jarvis/a"), /Can't reach jarvis\. Last seen 0 s ago, in fix\. The run may still be going\./);
  assert.equal(byId(s.draw(), "go-jarvis/a"), null);
  assert.match(s.text("cards-ended"), /Run b/);
  await s.tap("card-jarvis/a");
  assert.equal(byId(s.draw(), "stop"), null);
});

test("From an issue… in a space of jarvis: its project there", async () => {
  const s = await open({ props: { project: "here" } }, () => {
    host.spaces = () => [{ id: "jarvis/s1", tabs: [], folder: "/code/app/src", machine: "jarvis", active: true }];
  });
  assert.equal(s.view.page, "jarvis/app");
});

test("a login that jarvis needs opens in a terminal there", async () => {
  const s = await open();
  await s.view.trackers("jarvis").issues.reconnect({ provider: "github" });
  assert.deepEqual(s.ran, [["space.new", { name: "Connect GitHub", folder: "/home/j", machine: "jarvis", argv: ["env", "PATH=/j/bin", "/j/node", "/j/app/mods/issues/helper/auth.mjs", "login", "github", "--pause"] }]]);
});
