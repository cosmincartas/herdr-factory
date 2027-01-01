// The Issues tab on the screen: its list, details, keys, cache and failing sources.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, ISSUES, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const issue = (provider, ref, more) => ({ key: `${provider}:${ref}`, source: provider, provider, ref, title: "Title " + ref, url: "https://x.test/" + ref,
  status: "Open", category: "todo", type: null, priority: null, assignees: [], labels: [], updated: Date.now() - 3600e3, body: "", assignedToMe: false, ...more });
const unit = (provider, name, issues, more) => ({ id: `${provider}:${name}`, provider, name, source: provider, host: `https://${provider}.test`, limit: 100, fetched: Date.now(), truncated: false, error: null, issues, ...more });
const APP = project("app", { github: ["me/app"], jira: ["APP"] }), LIB = project("lib", { github: ["me/lib"] }), BARE = project("bare");
const cache = (units, generated = Date.now()) => JSON.stringify({ version: 1, generated, units, projects: [APP, LIB, BARE].map((p) => ({ id: p.id, github: p.github, jira: p.jira,
  units: units.filter((u) => [...p.github, ...p.jira].includes(u.name)).map((u) => u.id) })) });
const usual = () => [
  unit("github", "me/app", [issue("github", "me/app#1", { assignees: ["ann"], labels: ["bug"], assignedToMe: true, body: "See [it](file:///etc/passwd)", updated: Date.now() - 7200e3 })]),
  unit("jira", "APP", [issue("jira", "APP-2", { status: "In Progress", category: "doing", priority: "High", type: "Task" })]),
  unit("github", "me/lib", [issue("github", "me/lib#3")]),
];

/** `text`: the cache file, null for none. */
async function open(text = cache(usual()), { helper, more, projects = [APP, LIB, BARE] } = {}) {
  const w = world({ files: { [FILE]: file(...projects), ...(text === null ? {} : { [ISSUES]: text }) }, folders: { "/code/app": repo("/code/app"), "/code/lib": repo("/code/lib"), "/code/bare": repo("/code/bare") }, more });
  if (helper) w.helper = helper;
  const closed = [], ran = [];
  host.props = () => ({ overlay: "o1" });
  host.closeOverlay = (id) => closed.push(id);
  host.run = async (name, args) => { ran.push([name, args]); };
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.every = (ms, f) => { cx.timers.push([ms, f]); return { cancel() {} }; };
  const waits = []; // the one-shot timers: { ms, f, cancelled }
  cx.timer.after = (ms, f) => { const wait = { ms, f, cancelled: false }; waits.push(wait); return { cancel() { wait.cancelled = true; } }; };
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  const text_ = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  const key = async (name, modifiers = {}) => { called(byId(draw(), "factory"), "on_key_down")[0]({ key: name, modifiers }, cx); await settle(); };
  const escape = () => called(byId(draw(), "factory"), "on_action")[1]({}, cx);
  const tick = async () => { cx.timers[0][1](cx); await settle(); };
  const rows = () => all(draw()).map((x) => called(x, "id")?.[0]).filter((id) => id?.startsWith("row-")).map((id) => id.slice(4));
  const search = () => view.issues.search;
  const runs = () => w.commands.filter(([, script]) => script?.endsWith("issues.mjs"));
  const opened = () => w.commands.filter(([c]) => c === "xdg-open").map(([, url]) => url);
  await tap("project-app");
  /** The delay passes. */
  const wait = async () => { for (const x of waits.splice(0)) if (!x.cancelled) x.f(cx); await settle(); };
  return { w, cx, view, closed, ran, draw, tap, text: text_, key, escape, tick, rows, search, runs, opened, waits, wait };
}

test("the list is the project's, newest first, and follows the project; the menu counts", async () => {
  const s = await open();
  assert.deepEqual(s.rows(), ["jira:APP-2", "github:me/app#1"]);
  assert.deepEqual([s.text("count-app"), s.text("count-lib"), s.text("count-bare")], ["2", "1", null]);
  assert.equal(s.text("row-jira:APP-2"), ["Title APP-2", "APP-2", "High", "In Progress", "1 h ago"].join("\n"));
  assert.equal(s.text("row-github:me/app#1"), ["Title me/app#1", "me/app#1", "2 h ago"].join("\n"), "GitHub's Open is left out");
  await s.tap("project-lib");
  assert.deepEqual(s.rows(), ["github:me/lib#3"]);
  assert.deepEqual(s.runs(), [], "a fresh cache isn't fetched again");
});

test("the filter row: provider with counts, order, assigned to me and search, together", async () => {
  const s = await open();
  assert.match(s.text("issue-filters"), /All 2\nGitHub 1\nJira 1/);
  await s.tap("sort-status");
  assert.deepEqual(s.rows(), ["jira:APP-2", "github:me/app#1"]);
  await s.tap("provider-github");
  assert.deepEqual(s.rows(), ["github:me/app#1"]);
  await s.tap("provider-all");
  await s.tap("mine");
  assert.deepEqual(s.rows(), ["github:me/app#1"]);
  await s.tap("provider-jira");
  assert.equal(s.text("issue-empty"), "Nothing matches.");
  await s.tap("mine");
  s.search().set_value("ann");
  assert.equal(s.text("issue-empty"), "Nothing matches.");
  await s.tap("provider-all");
  assert.deepEqual(s.rows(), ["github:me/app#1"]);
});

test("an unknown identity is told when Assigned to me is on", async () => {
  const s = await open(cache([unit("github", "me/app", [issue("github", "me/app#1", { assignedToMe: null })])]));
  assert.equal(s.text("unknown-me"), null);
  await s.tap("mine");
  assert.match(s.text("unknown-me"), /who you are in GitHub/);
});

test("details: only what the issue has, safe Markdown, and Open in the tracker", async () => {
  const s = await open();
  assert.match(s.text("issue-detail"), /Select an issue/);
  await s.tap("row-github:me/app#1");
  const detail = s.text("issue-detail");
  assert.match(detail, /me\/app#1\nOpen in GitHub\nStart work…\nTitle me\/app#1\nAssignee\nann\nLabels\nbug\nUpdated\n2 h ago/);
  assert.doesNotMatch(detail, /Status|Type|Priority/);
  const body = all(s.draw()).find((x) => x.fake.tag === "markdown");
  assert.deepEqual(called(body, "raw_html"), [false]);
  const link = async (url) => { called(body, "on_link_click")[0](url, s.cx); await settle(); };
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x"]) await link(url);
  assert.deepEqual(s.opened(), []);
  await link("https://ok.test/");
  await s.tap("issue-open");
  assert.deepEqual(s.opened(), ["https://ok.test/", "https://x.test/me/app#1"]);
  await s.tap("row-jira:APP-2");
  assert.match(s.text("issue-detail"), /Open in Jira\nStart work…\n.*\nStatus\nIn Progress\nType\nTask\nPriority\nHigh\n/);
  assert.match(s.text("issue-detail"), /No description/);
});

test("an address that isn't a web page has no button and no key", async () => {
  const s = await open(cache([unit("github", "me/app", [issue("github", "me/app#1", { url: "file:///etc/passwd" })])]));
  await s.key("j");
  await s.key("o");
  assert.equal(byId(s.draw(), "issue-open"), null);
  assert.deepEqual(s.opened(), []);
});

test("keys: j, k and arrows move, o opens, r refreshes, / searches", async () => {
  const s = await open();
  const at = () => s.view.issues.selected;
  await s.key("j");
  assert.equal(at(), "jira:APP-2");
  await s.key("down");
  await s.key("j");
  assert.equal(at(), "github:me/app#1");
  await s.key("k");
  assert.equal(at(), "jira:APP-2");
  await s.key("up");
  await s.key("o");
  assert.deepEqual(s.opened(), ["https://x.test/APP-2"]);
  await s.key("r");
  assert.deepEqual(s.runs(), [["/usr/bin/node", "/app/mods/issues/helper/issues.mjs", "--projects", FILE, "--out", ISSUES]]);
  await s.key("/");
  assert.equal(s.view.keyboard.typing, s.view.issues.search);
});

test("keys do nothing in a text field, with a modifier or on Setup", async () => {
  const s = await open();
  const nothing = async (why, modifiers) => {
    for (const k of ["j", "down", "o", "r"]) await s.key(k, modifiers);
    assert.deepEqual([s.view.issues.selected, s.runs(), s.opened()], [null, [], []], why);
  };
  for (const modifier of ["control", "alt", "platform", "shift"]) await nothing(modifier, { [modifier]: true });
  s.search().focus();
  await nothing("search");
  s.escape();
  await s.tap("tab-setup");
  await nothing("setup");
});

test("Escape first clears the search, then closes; inside the field it does both at once", async () => {
  const s = await open();
  /** How often an Escape redraws the screen. */
  const escape = () => { const before = s.cx.redraws; s.escape(); return s.cx.redraws - before; };
  s.search().set_value("ann");
  assert.equal(escape(), 1);
  assert.deepEqual([s.search().value(), s.closed], ["", []]);
  s.search().focus();
  s.search().set_value("ann");
  assert.equal(escape(), 1);
  assert.deepEqual([s.search().value(), s.view.keyboard.typing, s.closed], ["", null, []]);
  assert.equal(escape(), 0, "a screen that goes isn't redrawn");
  assert.deepEqual(s.closed, ["o1"]);
});

test("another project starts without the search and the selection", async () => {
  const s = await open();
  await s.key("j");
  s.search().set_value("APP");
  await s.tap("project-lib");
  assert.deepEqual([s.search().value(), s.view.issues.selected], ["", null]);
});

test("the cache shows while the helper still runs; only one run at a time", async () => {
  let done;
  const s = await open(cache(usual(), Date.now() - 10 * 60e3), { helper: () => new Promise((go) => { done = go; }) });
  assert.deepEqual(s.rows(), ["jira:APP-2", "github:me/app#1"]);
  assert.match(s.text("issues-refresh"), /Refreshing/);
  await s.key("r");
  await s.tap("issues-refresh");
  await s.tick();
  assert.equal(s.runs().length, 1);
  s.w.files.set(ISSUES, cache([unit("github", "me/app", [issue("github", "me/app#9")])]));
  done();
  await settle();
  assert.deepEqual(s.rows(), ["github:me/app#9"]);
  await s.tick();
  assert.equal(s.runs().length, 1, "fresh now");
});

test("no cache: it is fetched at once; a helper failure stays in the tab, and isn't retried at every tick", async () => {
  const s = await open(null, { helper: () => ({ code: 1, stderr: "boom" }) });
  assert.match(s.text("issues"), /Refresh failed: boom/);
  assert.equal(s.text("issue-empty"), "Not fetched yet.");
  assert.equal(byId(s.draw(), "note"), null);
  assert.equal(s.text("count-app"), null);
  await s.tick();
  assert.equal(s.runs().length, 1);
});

test("new sources in Setup are fetched", async () => {
  const s = await open();
  await s.tap("tab-setup");
  const state = s.view.setup.github;
  state.set_value("me/more");
  state.tell("submit");
  await settle();
  assert.equal(s.runs().length, 1);
});

test("a project without a source says so and links to Setup", async () => {
  const s = await open();
  await s.tap("project-bare");
  assert.match(s.text("no-source"), /no issue source/);
  await s.tap("issues-setup");
  assert.ok(byId(s.draw(), "setup"));
});

test("a failed source keeps its issues beside the others'; Reconnect only for a login", async () => {
  const units = usual();
  Object.assign(units[1], { error: { kind: "login", text: "Login rejected" }, fetched: Date.now() - 3600e3 });
  Object.assign(units[0], { error: { kind: "other", text: "Rate limited" }, truncated: true });
  const s = await open(cache(units));
  assert.equal(s.rows().length, 2);
  assert.match(s.text("problem-0"), /GitHub me\/app: Rate limited/);
  assert.match(s.text("problem-1"), /cut off/);
  assert.match(s.text("problem-2"), /Jira APP: Login rejected \(showing issues from 1 h ago\)/);
  assert.deepEqual([byId(s.draw(), "reconnect-0"), byId(s.draw(), "reconnect-1")], [null, null]);
  assert.equal(s.text("count-app"), "2+");
  await s.tap("reconnect-2");
  assert.deepEqual(s.ran, [["space.new", { name: "Connect Jira", folder: "/home/me", machine: "", argv: ["/usr/bin/node", "/app/mods/issues/helper/auth.mjs", "login", "jira", "--host", "https://jira.test", "--pause"] }]]);
  assert.deepEqual(s.closed, ["o1"]);
  await s.tap("project-lib");
  assert.equal(byId(s.draw(), "problem-0"), null, "another project's list isn't cut off");
});

test("a long list is capped, and says so; the list and the details scroll apart", async () => {
  const many = Array.from({ length: 201 }, (_, i) => issue("github", "me/app#" + i));
  const s = await open(cache([unit("github", "me/app", many)]));
  assert.equal(s.rows().length, 200);
  assert.match(s.text("issue-cap"), /Showing 200 of 201/);
  const handle = (id) => called(byId(s.draw(), id), "track_scroll")[0];
  assert.notEqual(handle("issue-list"), handle("issue-detail"));
});

test("Enter in the search only leaves it: the text stays, nothing is stored, the keys work", async () => {
  const s = await open();
  s.search().focus();
  s.search().set_value("APP");
  s.search().tell("submit");
  await settle();
  assert.deepEqual([s.search().value(), s.view.keyboard.typing, s.w.writes, s.text("note")], ["APP", null, [], null]);
  await s.key("j");
  assert.equal(s.view.issues.selected, "jira:APP-2");
});

test("a cache over 1 MiB is read", async () => {
  const s = await open(cache([unit("github", "me/app", [issue("github", "me/app#1", { body: "x".repeat(2 << 20) })])]));
  assert.deepEqual(s.rows(), ["github:me/app#1"]);
  assert.equal(s.text("issues-error-0"), null);
});

test("a cache that isn't whole, or can't be read, says so and keeps the list; a missing one is no error", async () => {
  const s = await open();
  const whole = s.w.files.get(ISSUES);
  for (const broken of [whole.slice(0, 100), "", "x".repeat(9 << 20)]) {
    s.w.files.set(ISSUES, broken);
    await s.tick();
    assert.match(s.text("issues-error-0"), /Couldn't read .*project-issues\.json/);
    assert.equal(s.rows().length, 2);
    s.w.files.set(ISSUES, whole);
    await s.tick();
    assert.equal(s.text("issues-error-0"), null);
  }
  s.w.files.delete(ISSUES);
  await s.tick();
  assert.deepEqual([s.rows(), s.text("issues-error-0")], [[], null]);
});

test("a project named like a property of every object has no count before a fetch", async () => {
  const s = await open(null, { projects: [APP, project("constructor", { github: ["me/constructor"] })] });
  assert.ok(byId(s.draw(), "project-constructor"));
  assert.equal(byId(s.draw(), "count-constructor"), null);
});

test("its icons exist", async () => {
  const { existsSync } = await import("node:fs");
  const s = await open();
  const paths = all(s.draw()).filter((x) => x.fake.tag === "svg").map((x) => x.fake.args[0]);
  assert.ok(paths.includes("mods/factory/github.svg") && paths.includes("mods/factory/jira.svg"));
  for (const path of paths) assert.ok(existsSync(new URL("../../../" + path, import.meta.url)), path);
});

// ---------- comments ----------

const NOW = Date.now();
const comment = (n, more) => ({ author: "u" + n, created: NOW - 3600e3, body: "comment " + n, ...more });
const answer = (total, shown = Math.min(total, 50)) => ({ stdout: JSON.stringify({ total, comments: Array.from({ length: shown }, (_, i) => comment(total - shown + i + 1)) }) });
const A = "row-github:me/app#1", J = "row-jira:APP-2";

/** The screen with a comments helper that answers `say(ref)`; `asked` holds the refs it was run for. */
async function talk(say = () => answer(0), text) {
  const asked = [], units = usual(); // one list, so that only what a test changes is another `updated`
  text ??= cache(units);
  const s = await open(text, { helper: (args) => {
    if (!args.includes("--comments")) return;
    const ref = args[args.indexOf("--comments") + 1];
    asked.push(ref);
    return say(ref);
  } });
  const panel = () => s.text("issue-comments");
  /** A list refresh that brings the issue with this `updated`. */
  const updated = async (at) => {
    units[0].issues[0].updated = at;
    s.w.files.set(ISSUES, cache(units));
    await s.tick();
  };
  const bodies = () => all(byId(s.draw(), "issue-comments")).filter((x) => x.fake.tag === "markdown");
  return { ...s, asked, panel, updated, bodies };
}

/** A helper whose answers a test releases: `done(ref, answer)`. */
function held() {
  const waiting = new Map();
  return { say: (ref) => new Promise((go) => waiting.set(ref, go)), done: async (ref, what) => { waiting.get(ref)(what); await settle(); } };
}

test("comments: the helper gets the ref, the unit and the projects; the description shows while they load", async () => {
  const h = held(), s = await talk(h.say);
  await s.tap(A);
  assert.equal(s.panel(), "Loading comments…", "at once");
  assert.deepEqual([s.asked, s.waits.map((x) => x.ms)], [[], [300]]);
  await s.wait();
  assert.equal(s.panel(), "Loading comments…");
  assert.match(s.text("issue-detail"), /See \[it\]/);
  assert.deepEqual(s.runs(), [["/usr/bin/node", "/app/mods/issues/helper/issues.mjs", "--comments", "me/app#1", "--unit", "github:me/app", "--projects", FILE]]);
  await h.done("me/app#1", answer(2));
  assert.equal(s.panel(), ["2 comments", "u1", "1 h ago", "comment 1", "u2", "1 h ago", "comment 2"].join("\n"));
});

test("comments: a Jira issue's, from its unit; no comments, and one, have their own words", async () => {
  const s = await talk((ref) => answer(ref === "APP-2" ? 0 : 1));
  await s.tap(J);
  await s.wait();
  assert.equal(s.panel(), "No comments.");
  assert.deepEqual(s.runs()[0].slice(2, 6), ["--comments", "APP-2", "--unit", "jira:APP"]);
  await s.tap(A);
  await s.wait();
  assert.match(s.panel(), /^1 comment\nu1\n/);
});

test("comments: more than 50 say how many are left out; the ids are each comment's own", async () => {
  let total = 51;
  const s = await talk(() => answer(total));
  await s.tap(A);
  await s.wait();
  assert.match(s.panel(), /^51 comments\n1 older comment isn't shown\.\nu2\n/);
  total = 210;
  await s.updated(1);
  await s.wait();
  assert.match(s.panel(), /^210 comments\n160 older comments aren't shown\.\nu161\n/);
  const ids = s.bodies().map((x) => x.fake.args[0]);
  assert.equal(new Set(ids).size, 50);
  assert.equal(ids[0], "comment-body-github:me/app#1-160");
});

test("comments: raw HTML isn't rendered and only web addresses open", async () => {
  const s = await talk(() => ({ stdout: JSON.stringify({ total: 1, comments: [comment(1, { body: "<img src=x> [a](file:///etc/passwd)" })] }) }));
  await s.tap(A);
  await s.wait();
  const [body] = s.bodies();
  assert.deepEqual([called(body, "raw_html"), called(body, "selectable")], [[false], [true]]);
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://ok.test/"]) called(body, "on_link_click")[0](url, s.cx);
  await settle();
  assert.deepEqual(s.opened(), ["https://ok.test/"]);
});

test("comments: moving quickly through the list fetches only for the issue it stops at", async () => {
  const s = await talk();
  await s.key("j");
  await s.key("j");
  await s.key("k");
  await s.key("j");
  await s.wait();
  assert.deepEqual(s.asked, ["me/app#1"]);
});

test("comments: a late answer stays with its own issue", async () => {
  const h = held(), s = await talk(h.say);
  await s.tap(A);
  await s.wait();
  await s.tap(J);
  await s.wait();
  await h.done("me/app#1", answer(1));
  assert.equal(s.panel(), "Loading comments…", "not under the other issue");
  await h.done("APP-2", answer(0));
  await s.tap(A);
  assert.match(s.panel(), /^1 comment\n/);
  assert.deepEqual(s.asked, ["me/app#1", "APP-2"]);
});

test("comments: opened again they show at once, with no new fetch", async () => {
  const s = await talk(() => answer(1));
  for (const id of [A, J]) { await s.tap(id); await s.wait(); }
  await s.tap(A);
  assert.match(s.panel(), /^1 comment\n.*\n.*\ncomment 1$/);
  await s.wait();
  await s.tick();
  await s.tap(A);
  await s.wait();
  assert.equal(s.asked.length, 2);
});

test("comments: a changed `updated` shows the old ones at once and fetches again, on reopening and while open", async () => {
  let total = 1;
  const h = held(), s = await talk((ref) => (ref === "me/app#1" && total > 1 ? h.say(ref) : answer(total)));
  await s.tap(A);
  await s.wait();
  await s.tap(J);
  await s.wait();
  total = 2;
  await s.updated(1); // while another issue is open: nothing yet
  await s.wait();
  assert.equal(s.asked.length, 2);
  await s.tap(A);
  assert.match(s.panel(), /^1 comment\n/);
  await s.wait();
  assert.match(s.panel(), /comment 1\nLoading comments…$/);
  await s.updated(2); // changed again while that fetch runs: one at a time
  await s.tick();
  await s.wait();
  assert.equal(s.asked.length, 3);
  await h.done("me/app#1", answer(2));
  await s.wait();
  assert.equal(s.asked.length, 4, "then once more, for the newer one");
  await h.done("me/app#1", answer(3));
  assert.match(s.panel(), /^3 comments\n/);
});

test("comments: leaving and reopening while a fetch runs starts no second one", async () => {
  const h = held(), s = await talk(h.say);
  await s.tap(A);
  await s.wait();
  await s.tap(J);
  await s.tap(A);
  await s.wait();
  assert.deepEqual(s.asked, ["me/app#1"]);
});

test("comments: a failure says why, keeps the page, isn't retried by itself; Try again fetches", async () => {
  let say = () => ({ code: 1, stderr: "HTTP 500\n" });
  const s = await talk(() => say());
  await s.tap(A);
  await s.wait();
  assert.equal(s.panel(), "✕\nCouldn't load the comments: HTTP 500\nTry again");
  for (let i = 0; i < 3; i++) { s.draw(); await s.tick(); await s.wait(); }
  await s.tap("sort-status");
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.rows(), ["jira:APP-2", "github:me/app#1"]);
  assert.match(s.text("issue-detail"), /Labels\nbug\n[\s\S]*See \[it\]/);
  say = () => answer(1);
  await s.tap("comments-retry");
  assert.equal(s.asked.length, 2);
  assert.match(s.panel(), /^1 comment\n/);
  assert.equal(byId(s.draw(), "comments-error"), null);
});

test("comments: a failed refetch keeps the older ones, with the failure and Try again", async () => {
  let say = () => answer(1);
  const s = await talk(() => say());
  await s.tap(A);
  await s.wait();
  say = () => ({ stdout: "not JSON" });
  await s.updated(1);
  await s.wait();
  assert.match(s.panel(), /^1 comment\n[\s\S]*comment 1\n✕\nCouldn't load the comments: .*\nTry again$/);
  await s.tick();
  await s.wait();
  assert.equal(s.asked.length, 2);
});

test("comments: nothing starts after the screen or the project is left", async () => {
  const s = await talk();
  await s.tap(A);
  await s.tap("project-lib");
  await s.wait();
  await s.tap("project-app");
  await s.tap(A);
  s.view.close();
  await s.wait();
  assert.deepEqual(s.asked, []);
});

test("comments: the memory is bounded", async () => {
  const many = Array.from({ length: 52 }, (_, i) => issue("github", "me/app#" + i, { updated: NOW - i }));
  const s = await talk(() => answer(0), cache([unit("github", "me/app", many)]));
  for (const x of many) { await s.tap("row-" + x.key); await s.wait(); }
  assert.equal(s.view.comments.cache.size, 50);
  await s.tap("row-" + many[51].key);
  await s.wait();
  await s.tap("row-" + many[0].key);
  await s.wait();
  assert.equal(s.asked.length, 53, "the oldest was dropped and is fetched again");
});

// Both ways back: the tab itself, and the project in the side menu.
for (const back of ["tab-issues", "project-app"]) {
  test(`comments: leaving the tab within the delay starts nothing; back by ${back}, the wait starts again`, async () => {
    const s = await talk(() => answer(1));
    await s.tap(A);
    await s.tap("tab-setup");
    await s.wait();
    assert.deepEqual(s.asked, []);
    await s.tap(back);
    assert.equal(s.panel(), "Loading comments…");
    assert.deepEqual(s.asked, [], "after the delay, not at once");
    await s.wait();
    assert.deepEqual(s.asked, ["me/app#1"]);
    assert.match(s.panel(), /^1 comment\n/);
  });

  test(`comments: a failed one selected again and left within the delay is fetched after ${back}`, async () => {
    let say = () => ({ code: 1, stderr: "HTTP 500" });
    const s = await talk(() => say());
    for (const id of [A, J]) { await s.tap(id); await s.wait(); }
    await s.tap(A);
    assert.equal(s.panel(), "Loading comments…", "not the old failure while it waits");
    await s.tap("tab-setup");
    await s.wait();
    assert.equal(s.asked.length, 2);
    say = () => answer(1);
    await s.tap(back);
    assert.equal(s.panel(), "Loading comments…");
    await s.wait();
    assert.deepEqual(s.asked, ["me/app#1", "APP-2", "me/app#1"]);
    assert.match(s.panel(), /^1 comment\n/);
  });
}

test("comments: a failure that no wait was pending for stays after leaving and returning", async () => {
  const s = await talk(() => ({ code: 1, stderr: "HTTP 500" }));
  await s.tap(A);
  await s.wait();
  await s.tap("tab-setup");
  await s.tap("tab-issues");
  await s.wait();
  assert.equal(s.asked.length, 1);
  assert.equal(s.panel(), "✕\nCouldn't load the comments: HTTP 500\nTry again");
});

test("another project starts with every provider, and keeps the order and Assigned to me", async () => {
  const s = await open();
  const on = (id) => byId(s.draw(), id).fake.calls.filter(([k]) => k === "bg").at(-1)[1] === "<selected>";
  const state = () => ["provider-all", "provider-jira", "sort-status", "mine"].map(on);
  await s.tap("sort-status");
  await s.tap("mine");
  await s.tap("provider-jira");
  assert.deepEqual(state(), [false, true, true, true]);
  await s.tap("project-lib");
  assert.deepEqual(state(), [true, false, true, true]);
});

test("the Issues tab keeps its search, provider, selection and scroll positions over a dialog and Setup, not over another project", async () => {
  const s = await open();
  const search = () => all(byId(s.draw(), "search-field")).find((x) => x.fake.tag === "input").fake.args[0];
  const handle = (id) => called(byId(s.draw(), id), "track_scroll")[0];
  const on = (id) => byId(s.draw(), id).fake.calls.filter(([k]) => k === "bg").at(-1)[1] === "<selected>";
  search().set_value("title");
  await s.tap("provider-github");
  await s.tap("row-github:me/app#1");
  const list = handle("issue-list"), detail = handle("issue-detail");
  list.set_offset(48);
  detail.set_offset(70);
  const kept = () => [search().value(), on("provider-github"), s.rows(), /Title me\/app#1/.test(s.text("issue-detail")), list.offset().y, detail.offset().y];
  const before = ["title", true, ["github:me/app#1"], true, 48, 70];
  assert.deepEqual(kept(), before);
  await s.tap("projects-add");
  await s.tap("add-cancel");
  assert.deepEqual(kept(), before, "a dialog");
  await s.tap("tab-setup");
  await s.tap("tab-issues");
  assert.deepEqual(kept(), before, "Setup and back");
  assert.deepEqual([handle("issue-list") === list, handle("issue-detail") === detail], [true, true]);
  await s.tap("project-lib");
  assert.deepEqual([search().value(), on("provider-all"), list.offset().y, detail.offset().y], ["", true, 0, 70]);
  assert.match(s.text("issue-detail"), /Select an issue/);
  await s.tap("row-github:me/lib#3");
  assert.equal(detail.offset().y, 0, "another issue starts at the top");
});
