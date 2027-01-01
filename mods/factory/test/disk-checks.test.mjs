// What project-issues.json and the helper's comments may hold: what the screen can't draw is refused with the
// usual text, and what it copes with is taken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");
const { IssueStore, CommentStore } = await import("../data/issue-store.ts");
const { counts, issuesOf, known, matches, ordered, problems, statusOf, unitsOf, unknownMe } = await import("../logic/issues.ts");

const APP = { id: "app", github: ["me/app"], jira: ["APP"] };
const issue = { key: "jira:APP-1", provider: "jira", ref: "APP-1", title: "One" };
const unit = (more) => ({ id: "jira:APP", provider: "jira", name: "APP", issues: [issue], ...more });
const list = (units, record) => JSON.stringify({ projects: [{ ...APP, units: ["jira:APP"], ...record }], units });
const REFUSED = "Couldn't read ~/.local/state/herdr-factory/project-issues.json: it isn't a list of issues";

test("project-issues.json: what would throw while drawing gives the error text, and the list from before stays", async () => {
  const w = world({ files: { [ISSUES]: list([unit()]) } }), store = new IssueStore();
  await store.load();
  const before = store.data;
  const bad = {
    "a unit without issues": list([unit({ issues: undefined })]),
    "issues that aren't a list": list([unit({ issues: "APP-1" })]),
    "a unit without a name": list([unit({ name: undefined })]),
    "a unit that is null": list([null]),
    "a project that is null": JSON.stringify({ projects: [null], units: [] }),
    "a project's units that aren't a list": list([unit()], { units: "jira:APP" }),
    "an issue that is null": list([unit({ issues: [null] })]),
    "labels that aren't a list": list([unit({ issues: [{ ...issue, labels: "bug" }] })]),
    "assignees that aren't a list": list([unit({ issues: [{ ...issue, assignees: {} }] })]),
    "a body that isn't text": list([unit({ issues: [{ ...issue, body: 1 }] })]),
    "a title that is an object": list([unit({ issues: [{ ...issue, title: {} }] })]),
    "a GitHub status that isn't text": list([unit({ issues: [{ ...issue, provider: "github", status: 1 }] })]),
  };
  for (const [what, text] of Object.entries(bad)) {
    w.files.set(ISSUES, text);
    await store.load();
    assert.equal(store.unreadable, REFUSED, what);
    assert.equal(store.data, before, what);
  }
});

test("project-issues.json: a field that the screen copes without may be missing", async () => {
  const good = {
    "only what is drawn": list([unit()]),
    "an issue with only its key": list([unit({ issues: [{ key: "jira:APP-1" }] })]),
    "fields that are null": list([unit({ error: null, issues: [{ ...issue, labels: null, assignees: null, body: null, status: null }] })]),
    "a project without units": JSON.stringify({ projects: [APP], units: [] }),
    "a unit that no project names, without issues": list([unit(), { id: "jira:OLD" }]),
    "a unit of a provider that isn't known": list([unit({ provider: "gitlab", issues: undefined })]),
    "a unit with an error and no issue": list([unit({ error: { kind: "login" }, issues: [] })]),
  };
  for (const [what, text] of Object.entries(good)) {
    world({ files: { [ISSUES]: text } });
    const store = new IssueStore();
    await store.load();
    assert.equal(store.unreadable, "", what);
    assert.deepEqual(store.data, JSON.parse(text), what);
    // What the tab does with it while it draws.
    const units = unitsOf(store.data, APP), found = ordered(matches(issuesOf(units), {}), "status");
    assert.doesNotThrow(() => [known(store.data, APP), counts(store.data, [APP]), problems(units), unknownMe(found), found.map(statusOf)], what);
  }
});

/** The comment store after the helper answered each of `answers`, one fetch after the other. */
async function fetched(...answers) {
  const w = world(), comments = new CommentStore(), cx = fakeCx();
  const kept = [];
  for (const [updated, answer] of answers.entries()) {
    w.helper = () => ({ stdout: JSON.stringify(answer) });
    await comments.fetch({ key: "jira:APP-1", ref: "APP-1", updated }, "jira:APP", () => {}, cx);
    kept.push(comments.of("jira:APP-1"));
  }
  return kept;
}

test("comments: an answer that can't be drawn says so, and the comments from before stay", async () => {
  const good = { total: 1, comments: [{ author: "ann", created: 1, body: "Yes" }] };
  for (const bad of [null, { total: 1 }, { total: 1, comments: [null] }, { total: 1, comments: [{ body: 5 }] }, { total: 1, comments: [{ author: {} }] }]) {
    const [, after] = await fetched(good, bad);
    assert.equal(after.error, "Couldn't load the comments: the helper didn't answer with comments", JSON.stringify(bad));
    assert.deepEqual(after.comments, good.comments);
  }
});

test("comments: a comment may lack what it is drawn without", async () => {
  const [kept] = await fetched({ total: 1, comments: [{}] });
  assert.deepEqual([kept.error, kept.comments], ["", [{}]]);
});

test("project-issues.json: a unit of a provider other than github and jira is ignored, whatever the project has under that name", async () => {
  const project = { ...APP, notes: "text" };
  for (const provider of ["id", "name", "root", "notes", "constructor", "__proto__"]) {
    world({ files: { [ISSUES]: list([unit({ provider, issues: undefined })]) } });
    const store = new IssueStore();
    await store.load([project]);
    assert.equal(store.unreadable, "", provider);
    assert.deepEqual(unitsOf(store.data, project), [], provider);
  }
});

// Projects that were removed and are still in the file, with what can't be drawn.
const OLD = { id: "old", github: [], jira: ["OLD"] };
const mixed = JSON.stringify({ version: 1, generated: Date.now(),
  projects: [{ ...APP, units: ["jira:APP"] }, { ...OLD, units: ["jira:OLD"] }, { id: "older", units: "jira:OLDER" }],
  units: [unit(), { id: "jira:OLD", provider: "jira", name: "OLD" }] });

test("project-issues.json: what only a removed project has refuses nothing; of a project of now it does", async () => {
  const w = world({ files: { [ISSUES]: mixed } }), store = new IssueStore();
  await store.load([APP]);
  assert.equal(store.unreadable, "");
  assert.deepEqual(issuesOf(unitsOf(store.data, APP)), [issue]);
  const before = store.data;
  w.files.set(ISSUES, mixed + " ");
  await store.load([APP, OLD]);
  assert.equal(store.unreadable, REFUSED);
  assert.equal(store.data, before);
});

test("project-issues.json of another machine: its records have the ids without the machine's name", async () => {
  world({ jarvis: { files: { [ISSUES.replace("/home/me", "/home/j")]: mixed } } });
  const on = (p) => ({ ...p, id: "jarvis/" + p.id });
  const store = new IssueStore("jarvis");
  await store.load([on(APP)]);
  assert.equal(store.unreadable, "");
  assert.deepEqual(issuesOf(unitsOf(store.data, on(APP))), [issue]);
  await store.load([on(APP), on(OLD)]);
  assert.match(store.unreadable, /on jarvis: it isn't a list of issues/);
});

test("the screen shows a project's issues beside a removed project's unit that can't be drawn", async () => {
  world({ files: { [FILE]: file(project("app", { github: ["me/app"], jira: ["APP"] })), [ISSUES]: mixed }, folders: { "/code/app": repo("/code/app") } });
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.every = () => ({ cancel() {} });
  cx.timer.after = () => ({ cancel() {} });
  view.init({}, cx);
  await settle();
  click(view.render(cx), "project-app", cx);
  await settle();
  assert.ok(byId(view.render(cx), "row-jira:APP-1"), says(view.render(cx)));
  assert.equal(byId(view.render(cx), "issues-error-0"), null);
});
