// The rules of the Issues tab, without a screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { counts, emptyText, issuesOf, known, matches, ordered, problems, signature, stale, statusOf, unitsOf, unknownMe } from "../logic/issues.ts";
import { ago, isWeb } from "../../../shared/ui/text.ts";

const issue = (ref, more) => ({ key: "github:" + ref, provider: "github", ref, title: ref, status: "Open", category: "todo", labels: [], assignees: [], updated: 1, assignedToMe: false, ...more });
const unit = (provider, name, issues, more) => ({ id: `${provider}:${name}`, provider, name, fetched: 1000, truncated: false, error: null, limit: 100, issues, ...more });
const project = (id, github = [], jira = []) => ({ id, github, jira });
const file = (projects, units, generated = 1000) => ({ version: 1, generated, projects: projects.map((p) => ({ ...p, units: units.filter((u) => [...p.github, ...p.jira].some((n) => n.toLowerCase() === u.name.toLowerCase())).map((u) => u.id) })), units });
const refs = (list) => list.map((x) => x.ref);

test("a project has its own units' issues, each once; a removed source's are gone", () => {
  const app = project("app", ["Me/App"], ["APP"]), lib = project("lib", ["me/lib"]);
  const data = file([app, lib], [unit("github", "me/app", [issue("a")]), unit("jira", "APP", [issue("b"), issue("a")]), unit("github", "me/lib", [issue("c")])]);
  assert.deepEqual(refs(issuesOf(unitsOf(data, app))), ["a", "b"]);
  assert.deepEqual(refs(issuesOf(unitsOf(data, lib))), ["c"]);
  assert.deepEqual(refs(issuesOf(unitsOf(data, project("app", [], ["APP"])))), ["b", "a"]);
  assert.deepEqual([unitsOf(null, app), unitsOf(data, project("new", ["me/app"]))], [[], []]);
});

test("counts: nothing while never fetched; + when cut off", () => {
  const app = project("app", ["me/app"]), lib = project("lib", ["me/lib"]), off = project("off", ["me/off"]);
  const data = file([app, lib, off], [unit("github", "me/app", [issue("a")]), unit("github", "me/lib", [], { truncated: true }), unit("github", "me/off", [], { fetched: null })]);
  assert.deepEqual([...counts(data, [app, lib, off, project("new")])], [["app", "1"], ["lib", "0+"]]);
  assert.deepEqual([...counts(null, [app])], []);
  assert.equal(counts(null, [project("constructor")]).has("constructor"), false);
});

test("filters combine; the search matches every word over title, reference, labels, people, status, type and priority", () => {
  const all = [
    issue("o/r#1", { title: "Fix Login", labels: ["bug"], assignees: ["ann"], assignedToMe: true }),
    issue("APP-2", { provider: "jira", title: "Login page", assignedToMe: true }),
    issue("o/r#3", { title: "Docs", assignedToMe: null, status: "bug" }),
  ];
  assert.deepEqual(refs(matches(all, { words: "LOGIN" })), ["o/r#1", "APP-2"]);
  assert.deepEqual(refs(matches(all, { words: "login ann bug r#1" })), ["o/r#1"]);
  assert.deepEqual(refs(matches(all, { words: "bug" })), ["o/r#1", "o/r#3"]);
  const facts = [issue("a", { status: "In Review", type: "Story", priority: "High" }), issue("b", { type: null })];
  for (const words of ["review", "story", "high", "review story high"]) assert.deepEqual(refs(matches(facts, { words })), ["a"], words);
  assert.deepEqual(refs(matches(facts, { words: "null" })), []);
  assert.deepEqual(refs(matches(all, { provider: "jira", mine: true, words: "login" })), ["APP-2"]);
  assert.deepEqual(refs(matches(all, { mine: true })), ["o/r#1", "APP-2"]);
  assert.deepEqual([unknownMe(all), unknownMe(all.slice(0, 2))], [["GitHub"], []]);
});

test("order: most recently updated first; by status doing, todo, the rest, one status together", () => {
  const all = [
    issue("done", { category: "done", updated: 9 }),
    issue("todo", { updated: 5 }),
    issue("review-old", { category: "doing", status: "Review", updated: 2 }),
    issue("progress", { category: "doing", status: "In Progress", updated: 3 }),
    issue("review-new", { category: "doing", status: "Review", updated: 4 }),
    issue("never", { updated: null }),
  ];
  assert.deepEqual(refs(ordered(all, "recent")), ["done", "todo", "review-new", "progress", "review-old", "never"]);
  assert.deepEqual(refs(ordered(all, "status")), ["progress", "review-new", "review-old", "todo", "never", "done"]);
});

test("GitHub's Open is left out; another status, or Jira's Open, stays", () => {
  assert.deepEqual([statusOf(issue("a")), statusOf(issue("a", { provider: "jira" })), statusOf(issue("a", { status: "Draft" }))], [null, "Open", "Draft"]);
});

test("stale: never fetched, older than 5 minutes, other sources, or a login error once", () => {
  const app = project("app", ["me/app"]), now = 10e6;
  const data = (more, generated = now - 1000) => file([app], [unit("github", "me/app", [], more)], generated);
  const is = (d, projects = [app], tried = 0, triedFor = "") => stale(d, projects, { now, tried, triedFor });
  assert.equal(is(null), true);
  assert.equal(is(null, [app], now - 1000, signature([app])), false, "a failing helper isn't started again at once");
  assert.equal(is(data()), false);
  assert.equal(is(data({}, now - 6 * 60e3)), true);
  const more = [project("app", ["me/app"], ["APP"])];
  assert.equal(known(data(), more[0]), false);
  assert.equal(is(data(), more, now - 1000, signature([app])), true);
  assert.equal(is(data(), more, now - 1000, signature(more)), false);
  const login = data({ error: { kind: "login", text: "x" } });
  assert.equal(is(login), true);
  assert.equal(is(login, [app], now - 1000, signature([app])), false);
  assert.equal(is(data({ error: { kind: "other", text: "x" } })), false);
  assert.equal(is(null, [project("none")]), false, "no source: nothing to ask");
});

test("a failed source says why and how old its issues are; only a login asks to reconnect", () => {
  const units = ["login", "missing", "invalid", "other"].map((kind) => unit("jira", "APP", [], { error: { kind, text: "why " + kind } }));
  const found = problems(units, 1000 + 2 * 3600e3);
  assert.deepEqual(found.map((p) => p.reconnect), [true, false, false, false]);
  assert.equal(found[0].text, "Jira APP: why login (showing issues from 2 h ago)");
  assert.match(problems([unit("github", "me/app", [], { truncated: true })])[0].text, /me\/app: the list was cut off.*100/);
});

test("each empty state has its own text", () => {
  const base = { loaded: true, refreshing: false, fetched: true, failed: false, total: 0 };
  const texts = [{ loaded: false }, {}, { total: 3 }, { failed: true }, { refreshing: true, fetched: false }, { fetched: false }].map((more) => emptyText({ ...base, ...more }));
  assert.equal(new Set(texts).size, texts.length);
  assert.equal(texts[1], "No open issues.");
});

test("ages and web addresses", () => {
  assert.deepEqual([30e3, 120e3, 7200e3, 172800e3].map((ms) => ago(0, { now: ms })), ["just now", "2 min ago", "2 h ago", "2 d ago"]);
  assert.deepEqual(["https://a", "HTTP://a", "file:///etc", "javascript:x", null].map(isWeb), [true, true, false, false, false]);
});
