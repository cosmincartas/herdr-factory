// node --test mods/issues/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { adfToMarkdown } from "../helper/connectors/adf.mjs";
import * as github from "../helper/connectors/github.mjs";
import * as gitlab from "../helper/connectors/gitlab.mjs";
import * as jira from "../helper/connectors/jira.mjs";
import { getJson, sourceToken } from "../helper/connectors/shared.mjs";
import { addRepo, collect, parseConfig } from "../helper/issues.mjs";
import { projectsHere, projectsOf, repoOf, shownProjects } from "../projects.js";

const one = (s) => parseConfig({ sources: [s] })[0];
/** A fake `get` that answers from a list of pages and records each call. */
const pages = (...answers) => {
  const calls = [];
  const get = async (url, params, headers) => { calls.push({ url, params, headers }); const a = answers[calls.length - 1]; return { json: a.json, headers: new Headers(a.headers) }; };
  return { get, calls };
};
const ghItem = (n) => ({ number: n, title: "T" + n, state: "open", repository_url: "https://api.github.com/repos/o/r", html_url: "https://github.com/o/r/issues/" + n, assignees: [{ login: "me" }], labels: [{ name: "bug" }], updated_at: "2026-12-01T00:00:00Z", body: null });

test("config: bad sources are marked, good ones survive", () => {
  const s = parseConfig({ sources: [
    { provider: "github" }, { provider: "github" }, { provider: "trello" }, { provider: "jira" },
    { id: "gl", provider: "gitlab", host: "http://gitlab.example.com" }, { id: "t", provider: "gitlab", token: "x" },
    { id: "r", provider: "github", repos: ["nope"] }, { id: "p", provider: "constructor" },
  ] });
  assert.equal(s[0].invalid, undefined);
  assert.equal(s[0].name, "GitHub");
  assert.match(s[1].invalid, /used twice/);
  assert.notEqual(s[1].id, s[0].id);
  assert.match(s[2].invalid, /unknown provider/);
  assert.match(s[3].invalid, /site/);
  assert.match(s[4].invalid, /https/);
  assert.match(s[5].invalid, /tokenCommand/);
  assert.match(s[6].invalid, /owner\/repo/);
  assert.match(s[7].invalid, /unknown provider/);
  assert.throws(() => parseConfig({}), /sources/);
});

test("tokens: command, then the named variable, then the defaults", async () => {
  assert.equal(await sourceToken({ tokenCommand: ["printf", "abc\n"], tokenEnv: "X" }, [], { X: "x" }), "abc");
  assert.equal(await sourceToken({ tokenEnv: "X" }, ["Y"], { X: "x", Y: "y" }), "x");
  await assert.rejects(sourceToken({ tokenEnv: "X" }, ["Y"], { Y: "y" }), /X is not set/);
  await assert.rejects(sourceToken({ tokenCommand: ["false"] }, []), /gave no token/);
  assert.equal(await sourceToken({}, ["Y"], {}), null);
});

test("github: queries, paging, limit and mapping", async () => {
  assert.deepEqual(github.queries({}), ["is:issue is:open archived:false assignee:@me"]);
  assert.deepEqual(github.queries({ repos: ["a/b", "c/d"], query: "label:bug" }), ["is:issue label:bug repo:a/b", "is:issue label:bug repo:c/d"]);
  const s = one({ provider: "github", limit: 2 });
  const p = pages({ json: { total_count: 3, items: [ghItem(1), ghItem(2)] } });
  const r = await github.list(s, { token: "T", get: p.get });
  assert.equal(r.truncated, true);
  assert.equal(p.calls[0].url, "https://api.github.com/search/issues");
  assert.deepEqual([r.issues[0].key, r.issues[0].project, r.issues[0].body, r.issues[0].labels], ["github:o/r#1", "o/r", "", ["bug"]]);
  const all = pages({ json: { total_count: 3, items: [ghItem(1), ghItem(2)] } }, { json: { total_count: 3, items: [ghItem(3)] } });
  const full = await github.list({ ...s, limit: 100 }, { token: "T", get: all.get });
  assert.deepEqual([full.issues.length, full.truncated, all.calls[1].params.page], [3, false, 2]);
  const ghe = pages({ json: { total_count: 0, items: [] } });
  await github.list(one({ provider: "github", host: "https://git.acme.com" }), { token: "T", get: ghe.get });
  assert.equal(ghe.calls[0].url, "https://git.acme.com/api/v3/search/issues");
});

test("gitlab: yours by default, whole projects when named", async () => {
  const x = { iid: 7, title: "G", state: "opened", references: { full: "g/p#7" }, web_url: "https://gitlab.com/g/p/-/issues/7", labels: ["a"], assignees: [{ username: "u" }], updated_at: "2026-12-01T00:00:00Z", description: "d" };
  const p = pages({ json: [x], headers: { "x-next-page": "2" } }, { json: [{ ...x, iid: 8, references: { full: "g/p#8" } }], headers: { "x-next-page": "" } });
  const r = await gitlab.list(one({ provider: "gitlab" }), { token: "T", get: p.get });
  assert.deepEqual(r.issues.map((i) => i.ref), ["g/p#7", "g/p#8"]);
  assert.equal(r.issues[0].project, "g/p");
  assert.equal(p.calls[0].params.scope, "assigned_to_me");
  const q = pages({ json: [] });
  await gitlab.list(one({ provider: "gitlab", projects: ["g/sub/p"], params: { labels: "bug" } }), { token: "T", get: q.get });
  assert.match(q.calls[0].url, /\/projects\/g%2Fsub%2Fp\/issues$/);
  assert.deepEqual([q.calls[0].params.scope, q.calls[0].params.labels], ["all", "bug"]);
});

test("jira: paging stops on a repeated token; fields and gateway", async () => {
  const x = (k) => ({ key: k, fields: { summary: "S", status: { name: "In Review", statusCategory: { key: "indeterminate" } }, priority: { name: "High" }, issuetype: { name: "Bug" }, assignee: null, labels: [], project: { name: "Proj" }, updated: "2026-12-01T10:00:00.000+0200", description: null } });
  const src = { provider: "jira", site: "https://a.atlassian.net/", email: "me@example.com" };
  const p = pages({ json: { issues: [x("P-1")], nextPageToken: "n" } }, { json: { issues: [x("P-2")], nextPageToken: "n" } });
  const r = await jira.list(one(src), { token: "T", get: p.get });
  assert.deepEqual(r.issues.map((i) => i.ref), ["P-1", "P-2"]);
  assert.deepEqual([r.issues[0].status, r.issues[0].category, r.issues[0].url], ["In Review", "doing", "https://a.atlassian.net/browse/P-1"]);
  assert.equal(r.issues[0].updated, Date.parse("2026-12-01T08:00:00Z"));
  assert.equal(p.calls[0].headers.Authorization, "Basic " + Buffer.from("me@example.com:T").toString("base64"));
  assert.equal(p.calls[0].params.nextPageToken, undefined);
  const o = pages({ json: { issues: [], isLast: true } });
  await jira.list(one({ provider: "jira", site: src.site }), { token: "T", oauth: true, cloudId: "c-9", get: o.get });
  assert.equal(o.calls[0].headers.Authorization, "Bearer T");
  assert.match(o.calls[0].url, /ex\/jira\/c-9\//);
  const g = pages({ json: { issues: [], isLast: true } });
  await jira.list(one({ ...src, cloudId: "abc-1" }), { token: "T", get: g.get });
  assert.equal(g.calls[0].url, "https://api.atlassian.com/ex/jira/abc-1/rest/api/3/search/jql");
});

test("jira: a refused Basic login or a redirect isn't an empty list", async (t) => {
  const source = one({ provider: "jira", site: "https://a.atlassian.net", email: "me@example.com" });
  const failed = pages({ json: { issues: [], isLast: true }, headers: { "x-seraph-loginreason": "AUTHENTICATED_FAILED" } });
  await assert.rejects(jira.list(source, { token: "T", get: failed.get }), { status: 401 });
  const server = createServer((_req, res) => { res.writeHead(302, { Location: "https://elsewhere.example/x" }); res.end(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  await assert.rejects(getJson("http://127.0.0.1:" + server.address().port, {}, {}, { redirect: "manual" }), /redirects to https:\/\/elsewhere\.example: check/);
});

test("adf: Jira descriptions become Markdown", () => {
  const text = (t, ...marks) => ({ type: "text", text: t, marks });
  const p = (...c) => ({ type: "paragraph", content: c });
  assert.equal(adfToMarkdown({ type: "doc", content: [
    { type: "heading", attrs: { level: 2 }, content: [text("Steps")] },
    p(text("See "), text("docs", { type: "link", attrs: { href: "https://x.y" } }), text(" "), text("now", { type: "strong" })),
    { type: "bulletList", content: [{ type: "listItem", content: [p(text("a")), { type: "bulletList", content: [{ type: "listItem", content: [p(text("b"))] }] }] }] },
    { type: "codeBlock", attrs: { language: "js" }, content: [text("x()")] },
    { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [p(text("H"))] }] }, { type: "tableRow", content: [{ type: "tableCell", content: [p(text("a|b"))] }] }] },
    { type: "somethingNew", content: [p(text("kept"))] },
  ] }), "## Steps\n\nSee [docs](https://x.y) **now**\n\n- a\n  - b\n\n```js\nx()\n```\n\n| H |\n| --- |\n| a\\|b |\n\nkept");
  assert.equal(adfToMarkdown(null), "");
});

test("collect: a failing source keeps its last issues, others refresh", async () => {
  const sources = parseConfig({ sources: [{ id: "a", provider: "github" }, { id: "b", provider: "gitlab" }] });
  const previous = { sources: [{ id: "a", fetched: 5 }], issues: [{ key: "a:o/r#1", source: "a", provider: "github", updated: 1 }, { key: "gone:1", source: "gone", provider: "github", updated: 9 }] };
  const none = { load: async () => null };
  const connectors = {
    github: { token: async () => "T", list: async () => { throw Object.assign(new Error("HTTP 401"), { status: 401 }); } },
    gitlab: { token: async () => "T", list: async () => ({ issues: [{ key: "b:1", source: "b", updated: 2 }, { key: "b:1", source: "b", updated: 2 }], truncated: false }) },
  };
  const r = await collect(sources, previous, { connectors, store: none });
  assert.deepEqual(r.issues.map((x) => x.key), ["b:1", "a:o/r#1"]);
  assert.match(r.sources[0].error, /Login rejected/);
  assert.deepEqual([r.sources[0].fetched, r.sources[0].count, r.sources[1].error], [5, 1, null]);
});

test("http: provider errors are explained, a login page isn't taken for data", async (t) => {
  const server = createServer((req, res) => {
    if (req.url.startsWith("/bad")) { res.writeHead(400); res.end(JSON.stringify({ errorMessages: ["Bad JQL"] })); }
    else if (req.url.startsWith("/html")) res.end("<html>");
    else res.end(JSON.stringify({ url: req.url, auth: req.headers.authorization, agent: req.headers["user-agent"] }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  await assert.rejects(getJson(base + "/bad"), /HTTP 400: Bad JQL/);
  await assert.rejects(getJson(base + "/html"), /didn't answer with JSON/);
  const { json } = await getJson(base + "/ok", { q: "a b", skip: undefined }, { Authorization: "Bearer T" });
  assert.deepEqual(json, { url: "/ok?q=a+b", auth: "Bearer T", agent: "herdr-issues" });
});

test("projects: opens on the folder's own, a choice wins, unknown means all", () => {
  const gh = (project, n) => ({ provider: "github", project, ref: `${project}#${n}` });
  const list = projectsOf([gh("Acme/shop", 1), gh("Acme/docs", 1), gh("Acme/docs", 2), gh("me/shop", 1), { provider: "jira", ref: "APP-3", project: "The app" }]);
  assert.deepEqual(list.map((p) => [p.key, p.label, p.count]), [["Acme/docs", "docs", 2], ["Acme/shop", "Acme/shop", 1], ["me/shop", "me/shop", 1], ["APP", "The app", 1]]);
  const here = projectsHere("git@github.com:acme/Shop.git\n", "/code/shop", { APP: "/code/shop", OTHER: "/code/x" });
  assert.deepEqual(here, ["acme/shop", "APP"]);
  assert.deepEqual(shownProjects(undefined, here, list), ["Acme/shop", "APP"]);
  assert.equal(shownProjects(null, here, list), null);
  assert.deepEqual(shownProjects(["me/shop"], here, list), ["me/shop"]);
  assert.equal(shownProjects(undefined, projectsHere("", "", undefined), list), null);
  assert.equal(shownProjects(["gone/x"], here, list), null);
});

test("repo: read from the remote's address, without its login", () => {
  for (const url of ["git@github.com:Acme/Shop.git\n", "https://github.com/acme/shop", "https://me:secret@github.com/acme/shop.git", "ssh://git@ssh.github.com:443/acme/shop.git", "git@github.com-work:acme/shop.git"])
    assert.equal(repoOf(url), "github.com/acme/shop", url);
  assert.equal(repoOf("git@gitlab.com:acme/shop.git"), "gitlab.com/acme/shop");
  for (const url of ["", undefined, "/srv/git/shop.git", "../shop", "git@gitlab.com:group/sub/shop.git"]) assert.equal(repoOf(url), null, url);
});

test("repo: one GitHub source of its host reads all of it", () => {
  const sources = () => parseConfig({ sources: [{ provider: "jira", site: "https://a.atlassian.net" }, { id: "bugs", provider: "github", query: "label:bug" }, { id: "mine", provider: "github" }, { id: "work", provider: "github", host: "https://git.acme.com" }, { id: "named", provider: "github", repos: ["Acme/Docs"] }] });
  const s = sources();
  assert.equal(addRepo(s, "github.com/acme/shop"), "mine");
  assert.deepEqual(s.map((x) => x.here), [undefined, undefined, "acme/shop", undefined, undefined]);
  assert.equal(addRepo(sources(), "git.acme.com/acme/shop"), "work");
  const named = sources();
  assert.equal(addRepo(named, "github.com/acme/docs"), "named");
  assert.ok(named.every((x) => !x.here));
  assert.equal(addRepo(sources(), "gitlab.com/acme/shop"), null);
  assert.throws(() => addRepo(sources(), "github.com/a/b is:closed"), /host\/owner\/repo/);
});

test("repo: its issues join yours, and failing to read it keeps yours", async () => {
  const s = { ...one({ provider: "github" }), here: "o/r" };
  const get = (fail) => async (_url, { q }) => {
    if (!q.includes("repo:o/r")) return { json: { total_count: 1, items: [ghItem(1)] } };
    if (fail) throw new Error("HTTP 422: no access");
    return { json: { total_count: 2, items: [ghItem(1), ghItem(2)] } };
  };
  const ask = (fail) => collect([s], null, { get: get(fail), connectors: { github: { ...github, token: async () => "T" } }, store: { load: async () => null } });
  const ok = await ask(false), bad = await ask(true);
  assert.deepEqual([ok.issues.map((x) => x.ref).sort(), ok.sources[0].warning], [["o/r#1", "o/r#2"], null]);
  assert.deepEqual([bad.issues.map((x) => x.ref), bad.sources[0].warning, bad.sources[0].error], [["o/r#1"], "o/r: HTTP 422: no access", null]);
});

test("projects: the folder's repository is shown even without issues", () => {
  const list = projectsOf([{ provider: "github", project: "Acme/docs", ref: "Acme/docs#1" }], "acme/shop");
  assert.deepEqual(list.map((p) => [p.key, p.count]), [["Acme/docs", 1], ["acme/shop", 0]]);
  assert.deepEqual(shownProjects(undefined, ["acme/shop"], list), ["acme/shop"]);
  assert.equal(projectsOf([{ provider: "github", project: "Acme/docs", ref: "Acme/docs#1" }], "acme/docs").length, 1);
});
