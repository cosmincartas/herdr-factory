// Another machine with herdr-factory: its projects, issues and runs on this computer's Factory screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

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
  assert.deepEqual([s.off("issue-start"), s.off("hunt")], [false, false]);
  s.w.jarvis.layout = "unavailable";
  assert.deepEqual([s.off("issue-start"), s.off("hunt")], [true, true]);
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
  const s = await open({ props: { project: "here" } }, (w) => {
    w.jarvis.folders["/code/app/src"] = repo("/code/app");
    host.spaces = () => [{ id: "jarvis/s1", tabs: [], folder: "/code/app/src", machine: "jarvis", active: true }];
  });
  assert.equal(s.view.page, "jarvis/app");
});

test("a login that jarvis needs opens in a terminal there", async () => {
  const s = await open();
  await s.view.machines.at("jarvis").issues.reconnect({ provider: "github" });
  assert.deepEqual(s.ran, [["space.new", { name: "Connect GitHub", folder: "/home/j", machine: "jarvis", argv: ["env", "PATH=/j/bin", "/j/node", "/j/app/mods/issues/helper/auth.mjs", "login", "github", "--pause"] }]]);
});

const saved = (s) => JSON.parse(s.w.jarvis.files.get(J(FILE))).projects;
const LIB = repo("/home/j/lib", { origin: "git@github.com:own/lib" });
const MORE = { ...FAR, open: ["/home/j/lib"], folders: { "/code/app": repo("/code/app"), "/home/j/lib": LIB, "/home/j/lib/src": LIB, "/plain": null } };
const type = (s, field, text) => (field === "folder" ? s.view.dialog.input : s.view.setup[field]).set_value(text);

test("the chosen machine, project and search stay while another page is shown, and over a dialog", async () => {
  const s = await open({ jarvis: { ...FAR, runs: [run("a")] }, runs: [run("b")] });
  const unfold = (list) => called(byId(s.draw(), list), "on_open_change")[0](true, s.cx);
  const search = () => all(byId(s.draw(), "run-search-field")).find((x) => x.fake.tag === "input").fake.args[0];
  const kept = () => [s.text("run-machine"), s.text("run-project"), search().value(), cards(s)];
  unfold("run-machines"); await s.tap("run-machine-here");
  unfold("run-projects"); await s.tap("run-project:app");
  search().set_value("run b");
  const chosen = kept();
  assert.deepEqual(chosen, ["This computer ▾", "app ▾", "run b", ["card-b"]]);
  await s.tap("project-app");
  await s.tap("nav-dashboard");
  assert.deepEqual(kept(), chosen, "another page");
  await s.tap("projects-add");
  called(byId(s.draw(), "factory"), "on_action")[1]({}, s.cx); await settle();
  assert.equal(byId(s.draw(), "add-project"), null);
  assert.deepEqual([kept(), s.closed], [chosen, []], "over a dialog");
});

test("Add a project's typed folder is empty when the dialog opens again", async () => {
  const s = await open({ jarvis: MORE });
  const folder = () => all(byId(s.draw(), "folder-field")).find((x) => x.fake.tag === "input").fake.args[0];
  await s.tap("project-jarvis/app");
  await s.tap("projects-add"); // on the page's machine
  folder().set_value("/code/typed");
  await s.tap("add-cancel");
  await s.tap("projects-add");
  assert.equal(folder().value(), "");
});
test("a change of tab empties the typed root folder", async () => {
  const s = await open({ jarvis: MORE });
  const root = () => all(byId(s.draw(), "root-field")).find((x) => x.fake.tag === "input").fake.args[0];
  await s.tap("project-jarvis/app"); await s.tap("tab-setup"); await s.tap("root-change");
  root().set_value("/code/typed");
  await s.tap("tab-issues"); await s.tap("tab-setup"); await s.tap("root-change");
  assert.equal(root().value(), "");
});
test("Setup changes a project of jarvis there: its name, sources and root, and Remove", async () => {
  const s = await open({ jarvis: MORE }), before = s.w.files.get(FILE);
  await s.tap("project-jarvis/app"); await s.tap("tab-setup");
  type(s, "name", "Shop"); await s.tap("rename");
  type(s, "github", "own/lib"); await s.tap("github-add");
  assert.match(s.text("page-project-jarvis/app"), /^Shop\njarvis\n/);
  await s.tap("root-change");
  assert.equal(byId(s.draw(), "choose-folder"), null); // the system's picker shows this computer
  type(s, "root", "/plain"); await s.tap("root-use");
  assert.match(s.text("choices-error"), /\/plain: It isn't in a git repository\./);
  await s.tap("choice-/home/j/lib");
  assert.deepEqual(saved(s), [{ ...APP, name: "Shop", github: ["own/lib"], root: "/home/j/lib" }]);
  assert.equal(s.text("root-folder"), "/home/j/lib");
  await s.tap("remove"); await s.tap("remove-yes");
  assert.deepEqual([saved(s), s.w.files.get(FILE), s.w.writes], [[], before, []], "nothing here");
  assert.ok(byId(s.draw(), "page-dashboard"));
});

test("+ asks on which machine: a repository of a space there, or a typed path", async () => {
  const s = await open({ jarvis: MORE });
  await s.tap("projects-add");
  assert.match(s.text("add-project"), /^Add a project\nMachine\nThis computer\njarvis\nFolder\nNo folder chosen\nChoose folder…\n/);
  await s.tap("add-on-jarvis");
  assert.equal(byId(s.draw(), "add-choose"), null);
  await s.tap("choice-/home/j/lib");
  assert.deepEqual([s.text("add-folder"), s.off("add-go-ahead")], ["/home/j/lib", false]);
  await s.tap("add-on-here");
  assert.deepEqual([s.text("add-folder"), s.off("add-go-ahead")], ["No folder chosen", true]);
  await s.tap("add-on-jarvis");
  type(s, "folder", "lib"); await s.tap("folder-use");
  assert.match(s.text("add-error"), /Type the whole path/);
  type(s, "folder", "/code/app"); await s.tap("folder-use");
  assert.match(s.text("add-error"), /already in the Factory/);
  type(s, "folder", "~/lib/src"); await s.tap("folder-use"); await s.tap("add-go-ahead");
  assert.deepEqual(saved(s)[1], { id: "lib", name: "lib", root: "/home/j/lib", color: saved(s)[1].color, github: ["own/lib"], jira: [] });
  assert.ok(byId(s.draw(), "page-project-jarvis/lib") && byId(s.draw(), "setup"));
  assert.deepEqual(s.w.writes, []);
});

test("Enter in the typed path looks at it, and never adds the folder chosen before", async () => {
  const s = await open({ jarvis: MORE });
  const enter = async () => { called(byId(s.draw(), "factory"), "on_key_down")[0]({ key: "enter", modifiers: {} }, s.cx); s.view.dialog.input.tell("submit", {}, s.cx); await settle(); };
  await s.tap("project-jarvis/app"); await s.tap("projects-add"); // on the page's machine
  await s.tap("choice-/home/j/lib");
  s.view.keyboard.typing = s.view.dialog.input; type(s, "folder", "/plain"); await enter();
  assert.match(s.text("add-error"), /isn't in a git repository/);
  assert.equal(saved(s).length, 1);
  type(s, "folder", "/home/j/lib"); await enter();
  assert.equal(saved(s).length, 1);
  await enter(); // the shown folder: Add project
  assert.equal(saved(s).length, 2);
});

test("the first project of a machine makes its file there", async () => {
  const s = await open({ jarvis: { ...MORE, files: {} } });
  assert.match(s.text("factory-menu"), /jarvis\nNo projects yet\.$/);
  await s.tap("projects-add"); await s.tap("add-on-jarvis"); await s.tap("choice-/home/j/lib"); await s.tap("add-go-ahead");
  assert.deepEqual(saved(s).map((p) => p.id), ["lib"]);
  assert.deepEqual([...s.w.jarvis.files.keys()], [J(FILE)], "the temporary file is gone");
});

test("jarvis goes away: a change is refused with the reason, and its projects stay", async () => {
  const s = await open({ jarvis: MORE }), before = saved(s);
  await s.tap("project-jarvis/app"); await s.tap("tab-setup");
  s.w.jarvis.layout = "unavailable";
  type(s, "name", "Shop"); await s.tap("rename");
  assert.match(s.text("note"), /Couldn't read .*projects\.json on jarvis: jarvis is unreachable/);
  assert.deepEqual(saved(s), before);
  assert.equal(s.text("add-on-jarvis"), null);
  await s.tap("projects-add");
  assert.equal(s.text("add-on-jarvis"), null); // only where a project can be added now
});

test("a run of jarvis belongs to the project of its repository there, not only of its path", async () => {
  const s = await open({ jarvis: { ...MORE, files: { [J(FILE)]: file(project("lib", { root: "/home/j/lib" })) }, runs: [run("a", { repo: "/home/j/lib/src" })] } });
  assert.match(s.text("card-jarvis/a"), /\nlib\njarvis\n/);
});

test("Try again on the Issues tab of a machine that is away reads the projects again", async () => {
  const s = await open();
  await s.tap("project-jarvis/app");
  s.w.jarvis.layout = "unavailable";
  s.w.files.set(FILE, file(project("app"), project("late")));
  assert.equal(byId(s.draw(), "project-late"), null);
  await s.tap("issues-again");
  assert.ok(byId(s.draw(), "project-late"));
});
