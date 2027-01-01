// What connections.mjs and runs.mjs answer to the screen: what it couldn't draw gives the text of a failed answer,
// and what it copes with is taken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const APP = project("app", { jira: ["APP"] });
const issue = { key: "jira:APP-1", source: "jira", provider: "jira", ref: "APP-1", title: "One", url: null, status: "Open", category: "todo",
  type: null, priority: null, assignees: [], labels: [], updated: 1, body: "", assignedToMe: false };
const cache = JSON.stringify({ version: 1, generated: Date.now(), projects: [{ id: "app", github: [], jira: ["APP"], units: ["jira:APP"] }],
  units: [{ id: "jira:APP", provider: "jira", name: "APP", source: "jira", host: "https://jira.test", limit: 100, fetched: Date.now(), truncated: false, error: null, issues: [issue] }] });
const NO_ANSWER = "The helper gave no answer.";

/** The screen; `s.answer(args)` is what the next helper prints. */
async function open() {
  const files = { [FILE]: file(APP), [ISSUES]: cache };
  const w = world({ files, folders: { "/code/app": repo("/code/app") } });
  const s = { w, answer: () => null };
  w.helper = async (args) => ({ stdout: JSON.stringify(await s.answer(args.slice(1))) });
  const real = host.exec;
  host.exec = async (command, args, options) => (args[0]?.endsWith("connections.mjs")
    ? { code: 0, stdout: JSON.stringify(await s.answer(args.slice(1))), stderr: "" } : real(command, args, options));
  Object.assign(host, { props: () => ({ overlay: "o1" }), closeOverlay: () => {} });
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.every = (ms, f) => { cx.timers.push([ms, f]); return { cancel() {} }; };
  cx.timer.after = () => ({ cancel() {} });
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  const text = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  return Object.assign(s, { cx, view, draw, tap, text });
}

const runbook = (more) => ({ name: "fix", title: "FIX", description: "About", stages: ["fix"], error: null, branch: "fix/app-1", folder: "/trees/fix", ...more });
const options = (more) => ({ issue: null, root: { folder: "/code/app", problem: null }, missing: [], going: null, suggested: "fix", runbooks: [runbook()], ...more });
const branch = { ref: "refs/heads/main", name: "main", kind: "local", at: 1 };

/** The dialog, opened on the issue, with `answer` from `runs.mjs options`. */
async function startWork(answer) {
  const s = await open();
  s.answer = ([command]) => (command === "options" ? answer : null);
  await s.tap("project-app");
  await s.tap("row-jira:APP-1");
  await s.tap("issue-start");
  return s;
}

test("runs.mjs options: what the dialog couldn't draw is the text of no answer", async () => {
  const bad = {
    "nothing": null,
    "no runbooks": options({ runbooks: undefined }),
    "a runbook that is null": options({ runbooks: [null] }),
    "a runbook without stages": options({ runbooks: [runbook({ stages: undefined })] }),
    "a title that is an object": options({ runbooks: [runbook({ title: {} })] }),
    "a folder that isn't text": options({ runbooks: [runbook({ folder: 1 })] }),
    "gates that aren't a list": options({ runbooks: [runbook({ gates: "specs" })] }),
    "no root": options({ root: undefined }),
    "no list of what is missing": options({ missing: undefined }),
    "a missing tool that is an object": options({ missing: [{}] }),
    "branches that aren't a list": options({ branches: "main" }),
    "a branch without a name": options({ branches: [{ ref: "refs/heads/main" }] }),
    "a default base without a name": options({ defaultBase: {} }),
  };
  for (const [what, answer] of Object.entries(bad)) {
    const s = await startWork(answer);
    assert.equal(s.text("start-error"), "✕\n" + NO_ANSWER, what);
    assert.equal(byId(s.draw(), "runbooks"), null, what);
  }
});

test("runs.mjs options: an older answer, and one with fields a newer one adds, are taken", async () => {
  const older = options({ suggested: undefined, going: undefined, runbooks: [runbook(), { name: "broken", error: "it has no stages" }] });
  for (const answer of [older, options({ branches: [branch], defaultBase: { ref: branch.ref, name: "main" }, more: {} })]) {
    const s = await startWork(answer);
    assert.equal(s.text("start-error"), null);
    assert.ok(byId(s.draw(), "runbook-fix"));
  }
});

const gate = { id: "specs", title: "Specs", stage: "specs", file: "specs.md", on: false };
const gates = (more, runbookMore) => ({ file: "gates.json", error: null, runbooks: [{ name: "feature", title: "Feature", gates: [gate], error: null, ...runbookMore }], ...more });

test("runs.mjs gates: what the page couldn't draw is the text of no answer", async () => {
  const bad = {
    "a runbook that is null": gates({ runbooks: [null] }),
    "a runbook without gates": gates({}, { gates: undefined }),
    "a gate that is null": gates({}, { gates: [null] }),
    "a gate's title that is an object": gates({}, { gates: [{ ...gate, title: {} }] }),
    "a runbook's error that is an object": gates({}, { error: {} }),
    "an error that is an object": gates({ error: {} }),
  };
  for (const [what, answer] of Object.entries(bad)) {
    const s = await open();
    s.answer = () => answer;
    await s.tap("menu-configuration");
    assert.equal(s.text("gates-read-error"), "✕\nCouldn't read the gates. " + NO_ANSWER, what);
  }
});

const login = { key: "jira:acme", provider: "jira", site: "https://acme.atlassian.net", source: "token", state: "works", account: "Me", email: null, detail: null, removable: true };

test("connections.mjs status: logins the page couldn't draw are the text of no answer, and those from before stay", async () => {
  const s = await open();
  let connections = [login, { provider: "gitlab" }]; // a provider that the page doesn't draw
  s.answer = () => ({ ok: true, connections });
  await s.tap("menu-connections");
  assert.equal(s.text("check-error"), null);
  const bad = {
    "a login that is null": [null],
    "a login without a key": [{ ...login, key: undefined }],
    "a login without a site": [{ ...login, site: undefined }],
    "a state that is an object": [{ ...login, state: {} }],
    "an email that is an object": [{ ...login, email: {} }],
    "a detail that is an object": [{ ...login, detail: {} }],
  };
  for (const [what, list] of Object.entries(bad)) {
    connections = list;
    await s.tap("check-again");
    assert.equal(s.text("check-error"), "✕\nCouldn't check the logins. " + NO_ANSWER, what);
    assert.ok(byId(s.draw(), "login-jira:acme"), what);
  }
});

test("connections.mjs remove: a message that isn't text is the text of no answer", async () => {
  const s = await open();
  s.answer = ([command]) => (command === "status" ? { ok: true, connections: [login] } : { ok: false, message: {} });
  await s.tap("menu-connections");
  await s.tap("logout-jira:acme");
  assert.match(s.text("login-jira:acme"), /The helper gave no answer\./);
});

test("runs.mjs start on another machine: a viewer is all it takes to open the run's space", async () => {
  const s = await startWork(options()); // for its runbooks
  const J = (path) => path.replace("/home/me", "/home/j"), viewer = { folder: "/trees/fix", argv: ["sh", "-c", "view"] };
  const w = world({ files: { [FILE]: file(APP), [ISSUES]: cache }, jarvis: { files: { [J(FILE)]: file(APP), [J(ISSUES)]: cache } } });
  w.jarvis.helper = async (args) => ({ stdout: JSON.stringify(args[1] === "options" ? options() : { id: "r2", viewer }) });
  const ran = [], notes = [];
  Object.assign(host, { props: () => ({ overlay: "o1" }), closeOverlay: () => {}, run: (name, args) => { ran.push([name, args]); }, notify: (n) => notes.push(n) });
  s.view.init({}, s.cx);
  await settle();
  for (const id of ["project-jarvis/app", "row-jira:APP-1", "issue-start", "start-go-ahead"]) await s.tap(id);
  assert.deepEqual([ran, notes], [[["space.new", { folder: viewer.folder, machine: "jarvis", argv: viewer.argv }]], []]);
});

test("what is never read or never throws is not refused", async () => {
  const s = await startWork(options({ branches: "", defaultBase: false, runbooks: [runbook({ gates: "" }), runbook({ name: "broken", error: {}, description: {}, stages: undefined })] }));
  assert.equal(s.text("start-error"), null);
  assert.ok(byId(s.draw(), "runbook-fix"));
  const c = await open();
  c.answer = () => ({ ok: true, message: {}, connections: [login] });
  await c.tap("menu-connections");
  assert.equal(c.text("check-error"), null);
});
