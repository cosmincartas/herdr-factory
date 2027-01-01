// Each page and dialog of the Factory gets only what it names: none takes the screen, and each one opens
// without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { Configuration } = await import("../views/configuration.ts");
const { Connections } = await import("../views/connections.ts");
const { Dashboard, runsOf } = await import("../views/dashboard-tab.ts");
const { StartWork } = await import("../views/start-work.ts");
const { AddProject } = await import("../views/add-project.ts");
const { Setup } = await import("../views/setup.ts");
const { Issues } = await import("../views/issue-tab.ts");
const { Machines } = await import("../data/machines.ts");
const { join } = await import("../../../shared/runs/store.ts");
const { Keyboard } = await import("../views/ui.ts");

const VIEWS = new URL("../views/", import.meta.url);
// The views that still take the screen; the list only gets shorter.
const TO_MOVE = [];

/** Whether a file imports main.ts, its type included, or takes the screen: as `view`, or typed `Factory`. */
function takesScreen(name) {
  const code = readFileSync(new URL(name, VIEWS), "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");
  return /["'][./]*\/main(\.[jt]s)?["']|\bview\s*\??[.:,)]|:\s*Factory\b/.test(code);
}

test("no view imports main.ts or takes the screen", () => {
  assert.deepEqual(readdirSync(VIEWS).filter(takesScreen).sort(), TO_MOVE);
});

test("the Configuration page without the screen: shown reads the gates, a switch saves one, forget drops the notes", async () => {
  const w = world(), cx = fakeCx(), t = host.theme(), ran = [];
  let closed = false, on = false, why = "";
  w.helper = (args) => {
    ran.push(args.slice(1).join(" "));
    if (args[2] === "set") {
      if (why) return { code: 1, stderr: why };
      on = args[5] === "on";
    }
    const gate = { id: "specs", title: "Specs", stage: "plan", file: "criteria.md", on };
    return { code: 0, stderr: "", stdout: JSON.stringify({ file: "gates.json", error: null, runbooks: [{ name: "feature", title: "Feature", error: null, gates: [gate] }] }) };
  };
  const page = new Configuration({ closed: () => closed });
  const $ = (id) => byId(page.draw(t), id);
  const flip = async () => { called($("gate-feature-specs"), "on_change")[0](true, cx); await settle(); };
  page.shown(cx);
  await settle();
  assert.match(says($("gates-feature")), /Specs/);
  await flip();
  assert.deepEqual(ran, ["gates", "gates set feature specs on"]);
  why = "the disk is full";
  await flip();
  assert.match(says($("gates-save-error")), /the disk is full/);
  page.forget();
  assert.equal($("gates-save-error"), null);
  closed = true;
  const redraws = cx.redraws;
  page.check(cx);
  await settle();
  assert.equal(cx.redraws, redraws + 1, "only the read's start");
});

test("the Connections page without the screen: shown asks for the logins, its own terminal closes the screen, the token is masked and forgotten", async () => {
  const w = world(), cx = fakeCx(), t = host.theme(), keyboard = new Keyboard(cx.focus_handle()), did = [];
  const jira = { key: "jira:a", provider: "jira", site: "https://a.atlassian.net", source: "token", state: "rejected", account: null, email: "me@a.test", detail: null, removable: true };
  w.helper = (args) => { did.push(args[1]); return { code: 0, stderr: "", stdout: JSON.stringify({ ok: true, connections: [jira] }) }; };
  host.run = (name) => did.push(name);
  const page = new Connections({ keyboard, closed: () => false, showing: () => true, dismiss: () => did.push("dismiss") });
  const state = (name) => all(byId(page.draw(t), name + "-field")).find((x) => x.fake.tag === "input").fake.args[0];
  page.shown(cx);
  await settle();
  assert.match(says(byId(page.draw(t), "login-jira:a")), /The login is rejected/);
  assert.deepEqual([state("site").value(), state("email").value()], [jira.site, jira.email]);
  click(page.draw(t), "oauth-jira", cx);
  await settle();
  assert.deepEqual(did, ["status", "space.new", "dismiss"]);
  const token = state("token");
  assert.equal(token.masked, true);
  for (const forget of [() => page.forgetToken(), () => page.forget()]) {
    token.set_value("secret");
    forget();
    assert.equal(token.value(), "");
  }
  state("site").focus();
  assert.deepEqual([page.escape(), state("site").value(), keyboard.typing], [true, "", null]);
  assert.equal(page.escape(), false);
});

test("the Dashboard without the screen: runs load, Answer closes the screen, a filter that is gone is let go, Escape", async () => {
  const w = world({ files: { [FILE]: file(project("app")) }, folders: { "/code/app": repo("/code/app") } });
  const cx = fakeCx(), t = host.theme(), machines = new Machines(), keyboard = new Keyboard(cx.focus_handle()), did = [];
  const run = (id, more) => ({ id, dir: "/runs/" + id, created: Date.now() - 60e3, status: "running", text: null, ended: null, space: "s" + id, worktree: "/w/" + id, repo: "/code/app", branch: "b",
    terminal: "t-" + id, runbook: "bug", runbookTitle: "Fix a bug", reportAt: null, events: [], stages: [{ id: "fix", state: "working" }], issue: { ref: "A#" + id, title: "Title " + id }, ...more });
  const asks = run("a", { status: "needs-you", text: "Keep it?", answered: null }), docs = run("d", { runbook: "docs", runbookTitle: "Docs" });
  w.runs = [asks, docs];
  host.terminals = () => [{ address: "t-a", state: "live", status: "idle", labels: { "factory.run": "a" } }];
  host.panes = () => [{ pane: "p1", tab: "tab1", terminal: "t-a" }];
  host.run = (name) => did.push(name);
  await machines.at(null).store.read();
  join(cx);
  await settle();
  let showing = true;
  const page = new Dashboard({ keyboard, machines, showing: () => showing, stay: () => did.push("stay"), dismiss: () => did.push("dismiss") });
  const $ = (id) => byId(page.draw(t, runsOf(machines), null), id);
  const tap = async (id) => { click(page.draw(t, runsOf(machines), null), id, cx); await settle(); };
  const relist = async (runs) => {
    w.runs = runs;
    const s = globalThis[Symbol.for("herdr-factory.runs.v1")];
    s.wanted = s.loadedAt + 1;
    for (const [ms, f] of cx.timers) if (ms === 2000) f(cx);
    await settle();
  };
  assert.equal(page.escape(), false);
  await tap("answer-a");
  assert.deepEqual(did.splice(0), ["dismiss", "pane.focus"]);
  const read = () => w.commands.filter((c) => c[2] === "diff").length;
  showing = false;
  page.select("a", cx);
  await settle();
  assert.equal(read(), 0, "a page that isn't shown reads no details");
  showing = true;
  page.load(cx);
  await settle();
  assert.equal(read(), 1);
  page.left();
  did.length = 0;
  page.key({ key: "j" }, cx);
  await settle();
  assert.deepEqual([page.selected, !!$("run-detail"), did.splice(0)], ["a", true, ["stay"]]);
  assert.equal(page.escape(), true);
  assert.equal($("run-detail"), null);

  await tap("runbook:docs");
  await relist([asks]);
  page.keep();
  assert.equal(page.filters.runbook, null);

  await tap("card-a");
  called($("run-projects"), "on_open_change")[0](true, cx);
  page.search.set_value("title");
  page.search.focus();
  const step = () => [page.escape(), page.choice, keyboard.typing === page.search, page.selected, page.search.value()];
  assert.deepEqual(step(), [true, null, true, "a", "title"], "the open choice");
  assert.deepEqual(step(), [true, null, false, "a", ""], "the field");
  page.search.set_value("title");
  showing = false;
  assert.deepEqual(step(), [false, null, false, "a", "title"], "another page keeps them");
  showing = true;
  assert.deepEqual(step(), [true, null, false, null, "title"], "the details");
  assert.deepEqual(step(), [true, null, false, null, ""], "the search's text");
  assert.equal(page.escape(), false);
  page.select("a", cx);
  page.left();
  assert.deepEqual([page.selected, page.all, page.choice], [null, false, null]);
});

test("Start work without the screen: the branch filter, Enter, the late focus, Escape, Open Setup, the start", async () => {
  const w = world(), cx = fakeCx(), keyboard = new Keyboard(cx.focus_handle()), t = host.theme(), did = [], late = [];
  cx.timer.after = (_ms, f) => { late.push(f); return { cancel() {} }; };
  const main = { ref: "refs/remotes/origin/main", name: "origin/main", kind: "remote", at: 1 }, topic = { ref: "refs/heads/topic", name: "topic", kind: "local", at: 1 };
  const answer = { root: { folder: "/code/app", problem: null }, missing: [], going: null, suggested: "hunt", branches: [topic, main], defaultBase: { ref: main.ref, name: main.name },
    runbooks: [{ name: "hunt", title: "Hunt", description: "d", stages: ["look"], error: null, branch: "hunt/1", folder: "/trees/hunt-1" }] };
  w.helper = (args) => ({ stdout: JSON.stringify(args[1] === "options" ? answer : { id: "r2", worktree: "/trees/hunt-1", space: "sp2", stages: [] }) });
  let showing = true;
  const page = new StartWork({ keyboard, project: project("app"), issue: null, showing: () => showing,
    close: () => did.push("close"), setup: () => did.push("setup"), dismiss: () => did.push("dismiss") });
  await page.load(cx);
  const $ = (id) => byId(page.draw(t), id);
  const tap = async (id) => { click(page.draw(t), id, cx); await settle(); };
  assert.ok($("start-work"));
  page.key({ key: "down" }, cx);
  assert.equal(keyboard.typing, page.from.input);
  page.from.input.set_value("top");
  page.from.input.tell("submit", {}, cx);
  assert.deepEqual([page.from.open, page.from.picked, keyboard.typing], [false, topic, null]);
  page.key({ key: "enter" }, cx); // the same press
  await settle();
  assert.equal(w.commands.filter((c) => c[2] === "start").length, 0);
  page.keyUp();

  page.key({ key: "down" }, cx);
  page.escape(cx);
  assert.deepEqual([page.from.open, did], [false, []]);
  showing = false;
  page.from.open = true;
  for (const focus of late.splice(0)) focus();
  assert.equal(keyboard.typing, null, "a dialog that is gone takes no keyboard");
  page.from.open = false;
  showing = true;
  page.escape(cx);
  assert.deepEqual(did.splice(0), ["close"]);
  await tap("start-cancel");
  assert.deepEqual(did.splice(0), ["close"]);

  page.key({ key: "enter" }, cx);
  await settle();
  assert.equal(w.commands.find((c) => c[2] === "start").includes(topic.ref), true);
  assert.deepEqual(did.splice(0), ["dismiss"]);
  page.busy = false;
  page.info = { ...answer, root: { folder: "/code/app", problem: "It isn't in a git repository." } };
  await tap("start-setup");
  assert.deepEqual(did, ["setup"]);
});

test("Add a project without the screen: the machine, a typed folder, Enter, a dialog that is gone, Escape", async () => {
  const w = world({ files: { [FILE]: file() }, folders: {}, jarvis: { files: { [FILE]: file() }, folders: { "/home/j/lib": repo("/home/j/lib") } } });
  const cx = fakeCx(), keyboard = new Keyboard(cx.focus_handle()), machines = new Machines(), t = host.theme(), did = [];
  await machines.at(null).store.read();
  await machines.at("jarvis").store.read();
  let showing = true;
  const dialog = () => new AddProject({ keyboard, machines, machine: "jarvis", showing: () => showing,
    close: () => did.push("close"), sync: () => did.push("sync"), added: async (id, machine) => { did.push("added", id, machine); } });
  const page = dialog();
  const $ = (id) => byId(page.draw(t), id);
  assert.equal(page.machine, "jarvis");
  assert.ok($("folder-field"));
  page.input.focus();
  assert.equal(keyboard.typing, page.input);
  page.input.set_value("/home/j/lib");
  page.key({ key: "enter" }, cx); // the field's own Enter looks at it
  await settle();
  assert.equal(says($("add-folder")), "No folder chosen");
  page.input.tell("submit", {}, cx);
  await settle();
  assert.equal(says($("add-folder")), "/home/j/lib");
  assert.notEqual(dialog().input, page.input);
  assert.equal(dialog().input.value(), "", "a new dialog, an empty field");

  showing = false;
  await page.add(cx);
  assert.deepEqual([did, w.jarvis.writes.length], [[], 0], "a dialog that is gone writes nothing");
  page.adding = false;
  showing = true;
  page.key({ key: "enter" }, cx);
  await settle();
  assert.deepEqual(did.splice(0), ["added", "jarvis/lib", "jarvis"]);
  page.escape(cx);
  assert.deepEqual(did, ["close"]);
});

test("the Setup page without the screen: rename, sources, a new root, a note, Remove, Escape, forget and renew", async () => {
  const w = world({ files: { [FILE]: file(project("app")) }, folders: { "/code/app": repo("/code/app"), "/code/lib": repo("/code/lib"), "/plain": null } });
  const cx = fakeCx(), keyboard = new Keyboard(cx.focus_handle()), machines = new Machines(), t = host.theme(), did = [];
  await machines.at(null).store.read();
  let shown = "app";
  const page = new Setup({ keyboard, machines, page: () => shown, project: () => machines.projects().find((p) => p.id === "app") ?? null,
    sync: () => did.push("sync"), issues: async () => { did.push("issues"); } });
  const draw = () => page.draw(t, machines.projects()[0]);
  const tap = async (id) => { click(draw(), id, cx); await settle(); };
  page.sync();
  assert.equal(page.name.value(), "app");
  page.name.set_value("Shop");
  await tap("rename");
  assert.deepEqual([w.saved()[0].name, did.splice(0)], ["Shop", ["sync", "issues"]]);
  page.github.set_value("own/lib");
  page.github.tell("submit", {}, cx);
  await settle();
  assert.deepEqual([w.saved()[0].github, page.github.value()], [["own/lib"], ""]);

  await tap("root-change");
  page.root.set_value("/plain");
  page.root.tell("submit", {}, cx);
  await settle();
  assert.match(page.choice.error, /isn't in a git repository/);
  const asked = page.choice;
  page.renew();
  assert.notEqual(page.choice, asked);
  await page.take(asked, "app", machines.at(null).store, async () => "/code/lib", null);
  assert.equal(w.saved()[0].root, "/code/app", "a choice of the list before is dropped");
  page.root.set_value("/code/lib");
  page.root.tell("submit", {}, cx);
  await settle();
  assert.deepEqual([w.saved()[0].root, page.choice], ["/code/lib", null]);

  page.apply((own) => () => ({ error: "no " + own }), cx);
  shown = null; // the person went elsewhere meanwhile
  await settle();
  assert.deepEqual(page.note, { page: "app", text: "no app" });
  shown = "app";

  await tap("remove");
  await tap("root-change");
  assert.equal(page.removing, false);
  page.removing = true;
  page.name.set_value("typed");
  page.name.focus();
  const step = () => [page.escape(), page.name.value(), keyboard.typing === page.name, !!page.choice, page.removing];
  assert.deepEqual(step(), [true, "Shop", false, true, true], "the field");
  assert.deepEqual(step(), [true, "Shop", false, false, true], "the choice list");
  assert.deepEqual(step(), [true, "Shop", false, false, false], "the remove question");
  assert.equal(page.escape(), false);

  page.jira.set_value("KEY");
  page.removing = true;
  page.forget();
  assert.deepEqual([page.jira.value(), page.removing], ["", false]);
  page.left();
  page.name.set_value("typed");
  page.sync();
  assert.equal(page.name.value(), "Shop", "another project's name fills the field");
  await tap("remove");
  await tap("remove-yes");
  assert.deepEqual(w.saved(), []);
  page.choose(cx);
  w.files.set(FILE, "{");
  await machines.at(null).store.read();
  page.sync();
  assert.equal(page.choice, null, "a file that can't be read closes the choice list");
});

test("the Issues page without the screen: keys, Start work, the search, Escape, left, Open Setup", async () => {
  const issue = (ref) => ({ key: "jira:" + ref, source: "jira", provider: "jira", ref, title: "Title " + ref, url: "https://x.test/" + ref,
    status: "Open", category: "todo", type: null, priority: null, assignees: [], labels: [], updated: Date.now() - 3600e3, body: "", assignedToMe: false });
  const cache = JSON.stringify({ version: 1, generated: Date.now(), projects: [{ id: "app", github: [], jira: ["APP"], units: ["jira:APP"] }],
    units: [{ id: "jira:APP", provider: "jira", name: "APP", source: "jira", host: "https://jira.test", limit: 100, fetched: Date.now(), truncated: false, error: null, issues: [issue("APP-1"), issue("APP-2")] }] });
  const w = world({ files: { [FILE]: file(project("app", { jira: ["APP"] }), project("bare")), [ISSUES]: cache } });
  const cx = fakeCx(), keyboard = new Keyboard(cx.focus_handle()), machines = new Machines(), t = host.theme(), did = [];
  cx.timer.after = () => ({ cancel() {} }); // the wait before an issue's comments are fetched
  await machines.at(null).store.read();
  await machines.at(null).issues.load();
  let shown = "app", showing = true;
  const page = new Issues({ keyboard, machines, project: () => machines.projects().find((p) => p.id === shown), showing: () => showing,
    refresh: async () => {}, start: (p, x) => did.push(["start", p.id, x.ref]), setup: () => did.push("setup"), dismiss: () => did.push("dismiss") });
  const draw = () => page.draw(t, machines.projects().find((p) => p.id === shown));
  assert.ok(byId(draw(), "row-jira:APP-1"));
  page.key({ key: "j" }, cx);
  const first = page.selected;
  page.key({ key: "s" }, cx);
  assert.deepEqual(did.splice(0), [["start", "app", first.slice(5)]]);
  click(draw(), "issue-start", cx);
  assert.deepEqual(did.splice(0), [["start", "app", first.slice(5)]]);

  click(draw(), "provider-jira", cx);
  click(draw(), "sort-status", cx);
  page.key({ key: "/" }, cx);
  assert.equal(keyboard.typing, page.search);
  page.search.set_value("APP");
  const step = () => [page.escape(), keyboard.typing === page.search, page.search.value()];
  assert.deepEqual(step(), [true, false, ""], "the field");
  page.search.set_value("APP");
  showing = false;
  assert.deepEqual(step(), [false, false, "APP"], "another tab keeps the text");
  showing = true;
  assert.deepEqual(step(), [true, false, ""], "the search's text");
  assert.equal(page.escape(), false);

  page.search.set_value("APP");
  let top = -1;
  page.listScroll.scroll_to_item = (i) => { top = i; };
  host.quietSet = true; // Herdr's set_value tells no "change": left() scrolls by itself
  page.left();
  assert.deepEqual([page.search.value(), page.filters.provider, page.selected, page.filters.sort, top], ["", null, null, "status", 0]);
  host.quietSet = false;
  shown = "bare";
  click(draw(), "issues-setup", cx);
  assert.deepEqual(did, ["setup"]);
});
