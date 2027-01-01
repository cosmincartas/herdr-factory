// The Factory screen: its side menu, a project's page, and closing it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, file, hold, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const APP = repo("/code/app", { origin: "git@github.com:Own/app.git" });
const LIB = repo("/code/lib", { origin: "git@github.com:own/lib" });

async function open(setup) {
  const w = world(setup), closed = [];
  host.props = () => ({ overlay: "o1", ...setup?.props });
  host.closeOverlay = (id) => closed.push(id);
  const cx = fakeCx(), view = new Factory(), keys = [];
  cx.bind_keys = (list) => keys.push(...list);
  cx.timer.every = (ms, f) => { const task = { cancelled: false, cancel() { task.cancelled = true; } }; cx.timers.push([ms, f, task]); return task; };
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  const state = (field) => all(byId(draw(), field + "-field")).find((x) => x.fake.tag === "input").fake.args[0];
  const type = async (field, text) => { const s = state(field); s.focus(); s.set_value(text); s.tell("submit"); await settle(); };
  // As in a Herdr dialog: Escape runs the deepest key binding, here ours if the screen declares its
  // context and handles its action. Else the dialog closes the mod; on_key_down never hears Escape.
  const escape = () => {
    const root = byId(draw(), "factory"), context = called(root, "key_context")?.[0];
    const action = keys.find((k) => k.keystroke === "escape" && k.context === context)?.action;
    const handler = root.fake.calls.find(([k, name]) => k === "on_action" && name === action)?.[2];
    if (handler) return handler({ action }, cx);
    closed.push("herdr");
    view.close?.(cx);
  };
  const text = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  return { w, cx, view, closed, draw, tap, state, type, escape, text };
}
const ids = (el, prefix) => all(el).map((x) => called(x, "id")?.[0]).filter((id) => id?.startsWith(prefix));
const one = () => ({ files: { [FILE]: file(project("app", { github: ["Own/app"] })) }, folders: { "/code/app": APP, "/code/lib": LIB, "/plain": null }, open: ["/code/app", "/code/lib"] });

test("menu: Dashboard, the Projects heading with +, then the projects; no suggestions and no Issues item", async () => {
  const config = { "/home/me/.config/herdr-factory/factory.json": JSON.stringify({ repos: { LIB: "/code/lib" } }) };
  const s = await open({ ...one(), files: { ...one().files, ...config } });
  assert.equal(s.text("factory-menu"), ["Factory", "Dashboard", "Projects", "+", "A", "app"].join("\n"));
  assert.deepEqual(ids(s.draw(), "nav-"), ["nav-dashboard"]);
  assert.match(s.text("page-dashboard"), /^Dashboard\nPast runs…\nNo runs yet\./);
});

test("menu's foot: Connections and Configuration; the Configuration page stays when the projects file changes", async () => {
  const s = await open(one());
  assert.ok(byId(s.draw(), "menu-connections"));
  await s.tap("menu-configuration");
  s.w.files.set(FILE, file());
  s.cx.timers[0][1](s.cx);
  await settle();
  assert.match(s.text("page-configuration"), /^Configuration\n/);
  assert.equal(byId(s.draw(), "past-runs"), null);
  s.escape();
  assert.deepEqual(s.closed, ["o1"]);
});

test("empty screen: it says what a project is and offers +, without suggestions", async () => {
  const s = await open({ folders: { "/code/app": APP }, open: ["/code/app"] });
  assert.match(s.text("empty"), /one repository, its root workspace.*issues/);
  assert.doesNotMatch(s.text("factory"), /\/code\/app|Checking/);
  assert.ok(byId(s.draw(), "projects-add"));
  await s.tap("empty-add");
  assert.ok(byId(s.draw(), "add-project"));
});

test("refusals in Change…: not in git, no such folder, and a root another project has", async () => {
  const s = await open({ ...one(), files: { [FILE]: file(project("app"), project("lib")) } });
  await s.tap("project-lib");
  await s.tap("tab-setup");
  await s.tap("root-change");
  assert.match(s.text("choices"), /^Change the root workspace\nCancel\napp/);
  for (const [folder, why] of [["/plain", /isn't in a git repository/], ["/nowhere", /no such folder/], ["/code/app", /"app" already has that repository as its root/]]) {
    host.pickFolder = async () => folder;
    await s.tap("choose-folder");
    assert.match(s.text("choices-error"), why);
  }
  await s.tap("choice-/code/app");
  assert.match(s.text("choices-error"), /"app" already has/);
  await s.tap("choices-cancel");
  assert.deepEqual(s.w.writes, []);
});

test("rename, Change… and the sources: each is written", async () => {
  const s = await open(one());
  await s.tap("project-app");
  assert.ok(byId(s.draw(), "issues"));
  await s.tap("tab-setup");
  assert.equal(s.text("root-folder"), "/code/app");
  assert.match(s.text("root-remote"), /origin .*git@github.com:Own\/app.git/);
  assert.equal(s.state("name").value(), "app");

  await s.type("name", "My app");
  assert.equal(s.w.saved()[0].name, "My app");
  s.state("name").set_value("Other");
  await s.tap("rename");
  assert.equal(s.w.saved()[0].name, "Other");

  await s.tap("root-change");
  await s.tap("choice-/code/lib");
  assert.equal(s.w.saved()[0].root, "/code/lib");
  assert.equal(s.text("root-folder"), "/code/lib");

  await s.type("jira", "abc");
  await s.type("github", "o/two");
  assert.deepEqual([s.w.saved()[0].jira, s.w.saved()[0].github], [["ABC"], ["Own/app", "o/two"]]);
  assert.equal(s.state("jira").value(), "");
  await s.tap("jira-remove-ABC");
  await s.tap("github-remove-o/two");
  assert.deepEqual([s.w.saved()[0].jira, s.w.saved()[0].github], [[], ["Own/app"]]);
});

test("refusals on the page: a malformed source, an empty name, a write that fails", async () => {
  const s = await open(one());
  await s.tap("project-app");
  await s.tap("tab-setup");
  await s.type("github", "nope");
  assert.match(s.text("note"), /"nope" isn't a GitHub repository/);
  assert.equal(s.state("github").value(), "nope");
  await s.type("jira", "9");
  assert.match(s.text("note"), /Jira project key/);
  await s.type("name", " ");
  assert.match(s.text("note"), /needs a name/);
  host.writeTextFile = async () => { throw new Error("disk full"); };
  await s.type("name", "x");
  assert.match(s.text("note"), /Couldn't save .*disk full/);
});

test("warning: no remote of the root matches; it names both and blocks nothing", async () => {
  const s = await open({ ...one(), files: { [FILE]: file(project("app", { github: ["else/where"] })) } });
  await s.tap("project-app");
  await s.tap("tab-setup");
  assert.match(s.text("warning"), /else\/where.*origin \(git@github.com:Own\/app.git\)/);
  await s.type("github", "own/APP");
  assert.equal(byId(s.draw(), "warning"), null);
});

test("a root that is gone: Setup says so, and name, sources and Change… still work", async () => {
  const s = await open({ ...one(), files: { [FILE]: file(project("app", { root: "/code/old" })) } });
  await s.tap("project-app");
  await s.tap("tab-setup");
  assert.equal(s.text("root-remote"), "✕\nThere is no such folder.");
  await s.type("name", "Still here");
  await s.type("jira", "APP");
  await s.tap("root-change");
  await s.tap("choice-/code/app");
  assert.deepEqual([s.w.saved()[0].name, s.w.saved()[0].jira, s.w.saved()[0].root], ["Still here", ["APP"], "/code/app"]);
});

test("remove: it asks once, and only the file changes", async () => {
  const s = await open(one());
  await s.tap("project-app");
  await s.tap("tab-setup");
  await s.tap("remove");
  assert.match(s.text("remove-question"), /only forgets it/);
  await s.tap("remove-no");
  assert.equal(s.w.saved().length, 1);
  await s.tap("remove");
  const before = s.w.ran.length;
  host.run = () => assert.fail("no command");
  await s.tap("remove-yes");
  assert.deepEqual(s.w.saved(), []);
  assert.deepEqual([s.w.writes, s.w.ran.length], [[FILE], before]);
  assert.ok(byId(s.draw(), "empty"));
});

test("broken file: the error names it, and nothing on the screen writes", async () => {
  const s = await open({ ...one(), files: { [FILE]: "{ nope" } });
  assert.match(s.text("note"), /projects\.json can't be used/);
  for (const prefix of ["projects-add", "project-", "empty"]) assert.deepEqual(ids(s.draw(), prefix), [], prefix);
  assert.deepEqual(s.w.writes, []);
  await s.tap("close");
  s.escape();
  assert.deepEqual(s.closed, ["o1", "o1"]);
});

test("the timer reads the file again and looks at new places only, and only while visible", async () => {
  const s = await open(one());
  await s.tap("project-app");
  const tick = async () => { s.cx.timers[0][1](s.cx); await settle(); };
  const looked = s.w.ran.length;
  await tick();
  assert.equal(s.w.ran.length, looked);
  s.w.files.set(FILE, file());
  host.window = () => ({ visible: false });
  await tick();
  assert.ok(byId(s.draw(), "project-app"));
  host.window = () => ({ visible: true });
  await tick();
  assert.ok(byId(s.draw(), "page-dashboard"), "removed by another window");
});

test("herdr-app check: no git calls and no writes", async () => {
  const s = await open({ ...one(), more: { checking: () => true } });
  s.draw();
  assert.deepEqual([s.w.ran, s.w.writes, s.cx.timers], [[], [], []]);
});

test("the X closes the screen, on every page", async () => {
  const s = await open(one());
  await s.tap("close");
  await s.tap("project-app");
  await s.tap("close");
  await s.tap("tab-setup");
  await s.tap("close");
  assert.deepEqual(s.closed, ["o1", "o1", "o1"]);
});

test("Escape: first the text field, the choice list or the question; then the screen", async () => {
  const s = await open(one());
  await s.tap("project-app");
  await s.tap("tab-setup");
  await s.tap("root-change");
  s.escape();
  assert.equal(byId(s.draw(), "choices"), null);
  await s.tap("remove");
  s.escape();
  assert.equal(byId(s.draw(), "remove-question"), null);
  for (const [field, was] of [["name", "app"], ["github", ""], ["jira", ""]]) {
    s.state(field).focus();
    s.state(field).set_value("typed");
    s.escape();
    assert.equal(s.state(field).value(), was, field);
  }
  assert.deepEqual(s.closed, []);
  s.escape();
  assert.deepEqual(s.closed, ["o1"]);
});

const setupOf = async (s, id) => { await s.tap("project-" + id); await s.tap("tab-setup"); };
const two = () => ({ ...one(), files: { [FILE]: file(project("app"), project("lib")) } });

test("a name typed while a rename is saved stays; one that wasn't touched is trimmed", async () => {
  const s = await open(one());
  await setupOf(s, "app");
  await s.type("name", " Spaced ");
  assert.equal(s.state("name").value(), "Spaced");
  const release = hold("writeTextFile");
  await s.type("name", "A");
  s.state("name").set_value("B");
  release();
  await settle();
  assert.equal(s.w.saved()[0].name, "A");
  assert.equal(s.state("name").value(), "B");
});

test("a finished rename leaves another project's draft alone", async () => {
  const s = await open(two());
  await setupOf(s, "app");
  const release = hold("writeTextFile");
  await s.type("name", "A");
  await setupOf(s, "lib");
  s.state("name").set_value("draft");
  release();
  await settle();
  assert.equal(s.w.saved()[0].name, "A");
  assert.equal(s.state("name").value(), "draft");
});

test("a name draft survives another change, the tabs and the timer, until another project is shown", async () => {
  const s = await open(two());
  const theirs = async (name) => { s.w.files.set(FILE, file(project("app", { name }), project("lib"))); s.cx.timers[0][1](s.cx); await settle(); };
  await setupOf(s, "app");
  await theirs("Theirs");
  assert.equal(s.state("name").value(), "Theirs", "without a draft it follows the file");
  s.state("name").set_value("draft");
  await s.type("jira", "APP");
  await s.tap("tab-issues");
  await s.tap("tab-setup");
  await theirs("Theirs again");
  assert.equal(s.state("name").value(), "draft");
  await setupOf(s, "lib");
  await setupOf(s, "app");
  assert.equal(s.state("name").value(), "Theirs again");
});

test("a change of tab empties the GitHub and Jira fields, and closes the choice list and the remove question", async () => {
  const s = await open(one());
  const away = async () => { await s.tap("tab-issues"); await s.tap("tab-setup"); };
  await setupOf(s, "app");
  for (const field of ["github", "jira"]) s.state(field).set_value("typed");
  await s.tap("root-change");
  await away();
  assert.deepEqual([s.state("github").value(), s.state("jira").value(), byId(s.draw(), "choices")], ["", "", null]);
  await s.tap("remove");
  await away();
  assert.equal(byId(s.draw(), "remove-question"), null);
  assert.ok(byId(s.draw(), "remove"));
});

test("Setup's Escape, one step at a time: the field, then the choice list or the question, then the screen", async () => {
  const s = await open(one());
  const shown = (id) => !!byId(s.draw(), id);
  await setupOf(s, "app");
  for (const [press, part, field, was] of [["root-change", "choices", "name", "app"], ["remove", "remove-question", "github", ""]]) {
    await s.tap(press);
    s.state(field).focus();
    s.state(field).set_value("typed");
    s.escape();
    assert.deepEqual([s.state(field).value(), shown(part), s.closed], [was, true, []], "the field");
    s.escape();
    assert.deepEqual([shown(part), s.closed], [false, []], part);
  }
  s.escape();
  assert.deepEqual(s.closed, ["o1"]);
});

test("why an action failed is shown on its page's tabs, and again after another page", async () => {
  const s = await open(two());
  await setupOf(s, "app");
  await s.type("name", "");
  const why = s.text("note");
  assert.match(why, /A project needs a name\./);
  await s.tap("tab-issues");
  assert.equal(s.text("note"), why);
  await s.tap("project-lib");
  assert.equal(s.text("note"), null);
  await s.tap("project-app");
  assert.equal(s.text("note"), why);
});

test("a change of tab closes an open dialog: Add a project and Start work", async () => {
  const s = await open(one());
  await s.tap("project-app");
  for (const [press, dialog] of [["projects-add", "add-project"], ["hunt", "start-work"]]) {
    await s.tap(press);
    assert.ok(byId(s.draw(), dialog), dialog);
    await s.tap("tab-setup");
    assert.equal(byId(s.draw(), dialog), null, dialog);
    await s.tap("tab-issues");
    assert.equal(byId(s.draw(), dialog), null, dialog);
  }
});
const gitOf = (folder) => (command, args) => command === "git" && args[1] === folder;

test("one choice at a time in Change…: a second pick or folder is refused while one is looked at", async () => {
  const s = await open({ ...one(), folders: { "/code/app": APP, "/code/lib": LIB } });
  let asked = 0;
  host.pickFolder = async () => { asked++; return "/code/app"; };
  await setupOf(s, "app");
  await s.tap("root-change");
  const release = hold("exec", gitOf("/code/lib"));
  await s.tap("choice-/code/lib");
  await s.tap("choice-/code/app");
  await s.tap("choose-folder");
  assert.match(s.text("choices"), /Checking/);
  release();
  await settle();
  assert.deepEqual([s.w.saved()[0].root, s.w.writes.length, asked], ["/code/lib", 1, 0]);
});

test("one choice at a time in Change…: no listed pick while the folder picker is open", async () => {
  const s = await open({ ...one(), folders: { "/code/app": APP, "/code/lib": LIB, "/code/web": repo("/code/web") } });
  let chosen;
  host.pickFolder = () => new Promise((done) => { chosen = done; });
  await setupOf(s, "app");
  await s.tap("root-change");
  await s.tap("choose-folder");
  await s.tap("choice-/code/lib");
  chosen("/code/web");
  await settle();
  assert.equal(s.w.saved()[0].root, "/code/web");
  assert.equal(s.w.writes.length, 1);
});

test("a choice list that was cancelled changes nothing", async () => {
  const s = await open(one());
  await setupOf(s, "app");
  await s.tap("root-change");
  const release = hold("exec", gitOf("/code/lib"));
  await s.tap("choice-/code/lib");
  await s.tap("choices-cancel");
  release();
  await settle();
  assert.deepEqual(s.w.writes, []);
});

test("a repository that changed since it was found is refused in Change…", async () => {
  const gone = [[undefined, /no such folder/], [null, /isn't in a git repository/], [{ top: "/code", common: "/code/.git", remotes: {} }, /no longer a repository of its own/]];
  for (const [now, why] of gone) {
    const s = await open({ ...one(), folders: { "/code/app": APP, "/code/lib": LIB } });
    await setupOf(s, "app");
    await s.tap("root-change");
    now === undefined ? delete s.w.folders["/code/lib"] : (s.w.folders["/code/lib"] = now);
    await s.tap("choice-/code/lib");
    assert.match(s.text("choices-error"), why);
    assert.deepEqual(s.w.writes, []);
  }
});

test("when the screen goes, its timer ends; nothing else is closed", async () => {
  const s = await open(one());
  s.view.close(s.cx);
  assert.deepEqual([s.cx.timers[0][2].cancelled, s.closed], [true, []]);
});

test("its icons exist", async () => {
  const s = await open(one());
  for (const el of all(s.draw()).filter((x) => x.fake.tag === "svg")) assert.ok(existsSync(new URL("../../../" + el.fake.args[0], import.meta.url)), el.fake.args[0]);
});

// ---------- opened from New space ----------

/** Two projects, app first; the active space is in `folder`. */
const here = (folder, { space, folders, projects = [project("app"), project("lib")] } = {}) => ({
  props: { project: "here" },
  files: { [FILE]: file(...projects) },
  folders: { "/code/app": APP, "/code/lib": LIB, "/trees/fix": { ...LIB, top: "/trees/fix" }, "/code/web": repo("/code/web"), "/plain": null, ...folders },
  more: { spaces: () => [{ id: "s0", tabs: [], folder: "/code/app" }, { id: "s1", tabs: [], folder, active: true, ...space }] },
});
const shows = (s, page) => assert.ok(byId(s.draw(), page), "shows " + page);

test("from New space: the Issues of the project of the current space's repository, a worktree counting", async () => {
  for (const folder of ["/code/lib", "/trees/fix"]) {
    const s = await open(here(folder));
    shows(s, "page-project-lib");
    shows(s, "issues");
  }
  const live = here("/code/app", { space: { tabs: [{ id: "t" }] } });
  live.more.panes = () => [{ tab: "t", cwd: "/trees/fix" }];
  shows(await open(live), "page-project-lib");
});

test("from New space: the first project when the current space has none", async () => {
  const cases = [["/code/lib", { space: { machine: "vps" } }], [""], ["/plain"], ["/nowhere"], ["/code/web"]];
  for (const [folder, more] of cases) shows(await open(here(folder, more)), "page-project-app");
  const broken = here("/code/lib");
  world(broken);
  const exec = host.exec;
  broken.more.exec = async (command, args) => { if (command === "git") throw new Error("couldn't start git"); return exec(command, args); };
  shows(await open(broken), "page-project-app");
});

test("from New space without a project: the Dashboard; a project added later isn't jumped to", async () => {
  const s = await open(here("/code/lib", { projects: [] }));
  shows(s, "page-dashboard");
  s.w.files.set(FILE, file(project("lib")));
  s.cx.timers[0][1](s.cx);
  await settle();
  shows(s, "page-dashboard");
});

test("from New space: a page chosen before git answers stays", async () => {
  for (const [nav, page] of [["menu-connections", "page-connections"], ["nav-dashboard", "page-dashboard"]]) {
    const setup = here("/trees/fix");
    world(setup);
    const exec = host.exec;
    let release;
    const gate = new Promise((done) => { release = done; });
    setup.more.exec = async (command, args) => { if (command === "git" && args[1] === "/trees/fix") await gate; return exec(command, args); };
    const s = await open(setup);
    await s.tap(nav);
    release();
    await settle();
    shows(s, page);
  }
});

/** As `here` in /trees/fix, with git waiting on these folders. → the screen, another window's write, and a release. */
async function slow(folders, more) {
  const setup = here("/trees/fix", more);
  world(setup);
  const exec = host.exec, held = {};
  setup.more.exec = async (command, args) => {
    if (command === "git" && folders.includes(args[1])) await new Promise((done) => (held[args[1]] ??= []).push(done));
    return exec(command, args);
  };
  const s = await open(setup);
  const poll = async (...projects) => { s.w.files.set(FILE, file(...projects)); s.cx.timers[0][1](s.cx); await settle(); };
  const release = async (folder) => { for (const done of held[folder]) done(); await settle(); };
  return { s, poll, release };
}

test("from New space: a root changed while git is slow is looked at before the choice", async () => {
  const { s, poll, release } = await slow(["/trees/fix", "/code/lib2"], { folders: { "/code/lib2": { ...LIB, top: "/code/lib2" } } });
  // Another window gives lib another checkout of the same repository as its root.
  await poll(project("app"), project("lib", { root: "/code/lib2" }));
  await release("/trees/fix");
  shows(s, "page-dashboard");
  await release("/code/lib2");
  shows(s, "page-project-lib");
});

test("from New space: the current space's project removed while git is slow: the first one left", async () => {
  const { s, poll, release } = await slow(["/trees/fix"]);
  await poll(project("app"));
  await release("/trees/fix");
  shows(s, "page-project-app");
  shows(s, "issues");
});

test("Past runs… is on the Dashboard with and without projects: closes the screen, then opens the list", async () => {
  for (const setup of [one(), {}]) {
    const s = await open(setup), log = [];
    host.closeOverlay = (id) => log.push(["close", id]);
    host.openOverlay = (o) => log.push(["open", o]);
    await s.tap("past-runs");
    assert.deepEqual(log, [["close", "o1"], ["open", { mod: "runs", kind: "dialog", width: 0.8, height: 0.8, props: { part: "list" } }]]);
  }
});
