// node --test mods/issues/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { adfToMarkdown } from "../helper/connectors/adf.mjs";
import * as github from "../helper/connectors/github.mjs";
import * as gitlab from "../helper/connectors/gitlab.mjs";
import * as jira from "../helper/connectors/jira.mjs";
import { getJson, sourceToken } from "../helper/connectors/shared.mjs";
import { collect, parseConfig } from "../helper/issues.mjs";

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

test("collect: what each source answered, each issue once, a failure beside the others", async () => {
  const sources = parseConfig({ sources: [{ id: "a", provider: "github" }, { id: "b", provider: "gitlab" }] });
  const connectors = {
    github: { token: async () => "T", list: async () => { throw Object.assign(new Error("HTTP 401"), { status: 401 }); } },
    gitlab: { token: async () => "T", list: async () => ({ issues: [{ key: "b:1" }, { key: "b:1" }], truncated: false }) },
  };
  const [a, b] = await collect(sources, { connectors, store: { load: async () => null } });
  assert.match(a.error, /Login rejected/);
  assert.deepEqual([a.name, a.count, b], ["a", 0, { name: "b", count: 1, error: null }]);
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
