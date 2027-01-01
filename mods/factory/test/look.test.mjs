// How the Factory's screen looks: the pages, dialogs and errors with the themes' real colours.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { THEMES, faint } from "../../runs/test/contrast.mjs";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const STAGES = (at) => [["prepare", "done"], ["review", at], ["deliver", "waiting"]].map(([id, state]) => ({ id, state, started: 1, ended: null, text: null }));
const run = (id, more) => ({
  id, dir: "/runs/" + id, created: Date.now() - 60e3, status: "running", text: null, ended: null, space: "gone-" + id, worktree: "/w/" + id, repo: "/code/app", branch: "fix/" + id,
  terminal: "t-" + id, runbook: "bug", runbookTitle: "Fix a bug", reportAt: null, events: [], stages: STAGES("working"), issue: { ref: "A#" + id, title: "Title " + id, url: "https://x.test" }, ...more,
});
const RUNS = [
  run("working"),
  run("needs", { status: "needs-you", text: "Keep it?", answered: null }),
  run("done", { status: "done", text: "Fixed", ended: Date.now() }),
  run("failed", { status: "failed", text: "Tests fail", ended: Date.now() }),
  run("stopped", { status: "stopped", ended: Date.now() }),
];
const APP = project("app", { github: ["me/app"], jira: ["APP"] });
const issue = (ref, more) => ({ key: "jira:" + ref, source: "jira", provider: "jira", ref, title: "Title " + ref, url: "https://x.test/" + ref, status: "Done", category: "done",
  type: "Task", priority: "High", assignees: ["ann"], labels: ["bug"], updated: Date.now() - 3600e3, body: "Text", assignedToMe: false, ...more });
const unit = (more) => ({ id: "jira:APP", provider: "jira", name: "APP", source: "jira", host: "https://jira.test", limit: 1, fetched: Date.now(), truncated: true, error: { kind: "login", text: "login rejected" },
  issues: [issue("APP-1"), issue("APP-2", { status: "In Progress", category: "doing" })], ...more });
const CACHE = JSON.stringify({ version: 1, generated: Date.now(), units: [unit()], projects: [{ id: "app", github: ["me/app"], jira: ["APP"], units: ["jira:APP"] }] });
const OPTIONS = {
  issue: { key: "jira:APP-1" }, root: { folder: "/code/app", problem: null }, missing: ["The shepherd skill isn't installed."], going: "r1", suggested: "fix",
  runbooks: [{ name: "fix", title: "Fix", description: "About", stages: ["plan"], branch: "fix/app-1", folder: "/t/fix" }, { name: "own", title: "Own", error: "no stages" }],
  branches: [{ ref: "refs/heads/main", name: "main", kind: "local", at: 1 }, { ref: "refs/heads/topic", name: "topic", kind: "local", at: 1 }], defaultBase: { ref: "refs/heads/main", name: "main" },
};

/** The screen with these colours. */
async function open(colors, { runs = RUNS, remotes = { origin: "git@github.com:other/repo" } } = {}) {
  const w = world({ files: { [FILE]: file(APP), [ISSUES]: CACHE }, folders: { "/code/app": repo("/code/app", remotes) } });
  w.runs = runs;
  w.helper = (args) => ({ code: 0, stderr: "", stdout: args[1] === "options" ? JSON.stringify(OPTIONS) : args[1] === "diff" ? '{"diff":"1 file"}' : "{}" });
  Object.assign(host, {
    theme: () => colors, props: () => ({ overlay: "o1" }), closeOverlay: () => {},
    terminals: () => runs.map((r) => ({ address: r.terminal, state: "live", status: r.id === "needs" ? "idle" : "working", labels: { "factory.run": r.id } })),
  });
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.every = () => ({ cancel() {} });
  cx.timer.after = () => ({ cancel() {} });
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  return { view, cx, draw, tap };
}

/** Every page, dialog and error: [name, the tree]. */
async function trees(colors) {
  const out = [], add = (name, s) => out.push([name, s.draw()]);
  const s = await open(colors);
  add("dashboard", s);
  for (const r of RUNS) {
    s.view.dashboard.selected = r.id;
    s.view.dashboard.detail.stopper.failed = { id: r.id, text: "couldn't end t5" };
    s.view.setup.note = { page: null, text: "It couldn't be saved." };
    add(`dashboard, ${r.id} selected`, s);
  }
  s.view.dashboard.selected = null;
  s.view.dashboard.filters.runbook = "bug";
  called(byId(s.draw(), "run-projects"), "on_open_change")[0](true, s.cx);
  add("filters", s);
  await s.tap("project-app");
  await s.tap("row-jira:APP-1");
  s.view.comments.of = () => ({ total: 2, comments: [{ author: "ann", created: Date.now(), body: "Yes" }], error: "HTTP 500" });
  add("issues", s);
  await s.tap("issue-start");
  add("start work", s);
  s.view.dialog.error = "that branch is gone";
  await s.tap("start-from");
  add("start from", s);
  s.view.dialog = null;
  await s.tap("tab-setup");
  add("setup", s);
  s.view.setup.choice = { id: "app", error: "It isn't in a git repository." };
  add("choices", s);
  s.view.setup.choice = null;
  s.view.setup.removing = true;
  add("remove question", s);
  await s.tap("menu-connections");
  s.view.connections.list = [
    { key: "g", provider: "github", site: "https://github.com", source: "gh", state: "rejected", removable: true },
    { key: "j", provider: "jira", site: "https://a.atlassian.net", source: "token", state: "works", account: "Me", email: "me@a.test", removable: true },
  ];
  Object.assign(s.view.connections, { checkError: "Couldn't check the logins.", terminalError: "Couldn't open a terminal.", connectNote: { ok: false, text: "Rejected." }, removeNote: { key: "j", text: "Kept." } });
  add("connections", s);
  await s.tap("menu-configuration");
  Object.assign(s.view.configuration, { readError: "Couldn't read.", saveError: "Couldn't save.", data: { error: null, runbooks: [{ name: "bug", title: "Bug", error: "broken", gates: [{ id: "a", title: "Fix path", on: true }, { id: "b", title: "Specs", on: false }] }] } });
  add("configuration", s);
  await s.tap("projects-add");
  s.view.dialog.error = "There is no such folder.";
  add("add a project", s);
  return out;
}

for (const [theme, colors] of THEMES) test(`${theme}: every text reads and every mark and bar shows`, async () => {
  assert.deepEqual((await trees(colors)).flatMap(([name, tree]) => faint(tree, colors).map((x) => `${name}: ${x}`)), []);
});

test("a selected card keeps its border and is filled with selected; only the question of the one that needs you is filled with blocked", async () => {
  const colors = THEMES[0][1], s = await open(colors);
  const card = (id) => byId(s.draw(), "card-" + id);
  for (const r of RUNS) {
    const before = called(card(r.id), "border_color");
    s.view.dashboard.selected = r.id;
    assert.deepEqual([called(card(r.id), "border_color"), before, called(card(r.id), "bg")], [[colors.border], [colors.border], [colors.selected]]);
    assert.ok(all(card(r.id)).every((x) => called(x, "border_color")?.[0] !== colors.accent && called(x, "border_color")?.[0] !== colors.working), r.id);
    s.view.dashboard.selected = null;
    // The marks (a mark says its sign only) and the card's bars aside.
    const filled = all(card(r.id)).filter((x) => called(x, "bg")?.[0] === colors.blocked && !["!", ""].includes(says(x)));
    assert.deepEqual(filled.map((x) => called(x, "id")?.[0]), r.id === "needs" ? ["run-state:needs"] : [], r.id);
  }
});

test("a chosen runbook has the border of the others, filled with selected", async () => {
  const colors = THEMES[0][1], s = await open(colors);
  await s.tap("project-app");
  await s.tap("row-jira:APP-1");
  await s.tap("issue-start");
  const [fix, own] = ["runbook-fix", "runbook-own"].map((id) => byId(s.draw(), id));
  assert.deepEqual([called(fix, "border_color"), called(fix, "bg")], [called(own, "border_color"), [colors.selected]]);
});

test("before a project is removed, Keep is the primary button", async () => {
  const colors = THEMES[0][1], s = await open(colors);
  await s.tap("project-app");
  await s.tap("tab-setup");
  await s.tap("remove");
  assert.deepEqual(["remove-no", "remove-yes"].map((id) => called(byId(s.draw(), id), "bg")[0]), [colors.solid, colors.raised]);
});
