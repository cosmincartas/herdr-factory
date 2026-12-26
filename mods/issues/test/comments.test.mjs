// One issue's comments, with a fake `get` or a server on this computer: no real login, request or home folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createStore } from "../helper/auth/store.mjs";
import * as github from "../helper/connectors/github.mjs";
import * as jira from "../helper/connectors/jira.mjs";
import { HttpError, getJson } from "../helper/connectors/shared.mjs";
import { issueComments } from "../helper/projects.mjs";

delete process.env.JIRA_API_TOKEN;
const SITE = "https://acme.atlassian.net";
const GH = "github:github.com/me/app", JR = "jira:acme.atlassian.net/APP";
const BASE = Date.parse("2026-12-01T00:00:00Z");
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
// Comment n is the n-th oldest.
const ghComment = (n) => ({ user: { login: "u" + n }, created_at: new Date(BASE + n * 1000).toISOString(), body: "c" + n });
const jrComment = (n) => ({ author: { displayName: "u" + n }, created: new Date(BASE + n * 1000).toISOString().replace("Z", "+0000"),
  body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "c" + n, marks: [{ type: "strong" }] }] }] } });

/** GitHub with `count` comments, paged as it does: oldest first, with a Link header when there is more than a page. */
function githubWith(count) {
  const calls = [];
  const get = async (url, params, headers, options) => {
    calls.push({ url, params, headers, options });
    const { per_page: size, page } = params, last = Math.max(1, Math.ceil(count / size));
    const link = (n, rel) => `<https://elsewhere.test/steal?per_page=${size}&page=${n}>; rel="${rel}"`;
    return { json: range(1, count).slice((page - 1) * size, page * size).map(ghComment), headers: new Headers(page < last ? { link: `${link(page + 1, "next")}, ${link(last, "last")}` } : {}) };
  };
  return { get, calls };
}

/** Jira with `count` comments, newest first, never more than `most` a page. */
function jiraWith(count, most = 100, headers = {}) {
  const calls = [];
  const get = async (url, params, sent, options) => {
    calls.push({ url, params, headers: sent, options });
    const all = range(1, count).reverse().map(jrComment);
    return { json: { total: count, startAt: params.startAt, comments: all.slice(params.startAt, params.startAt + Math.min(most, params.maxResults)) }, headers: new Headers(headers) };
  };
  return { get, calls };
}

/** A server on this computer that answers with a fake `get`, its params read from the request URL → its address and the requests. */
async function serve(t, { get }) {
  const seen = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const params = Object.fromEntries([...url.searchParams].map(([k, v]) => [k, /^\d+$/.test(v) ? Number(v) : v]));
    seen.push({ path: url.pathname, params, auth: req.headers.authorization });
    const { json, headers } = await get(url.href, params);
    res.writeHead(200, Object.fromEntries(headers));
    res.end(JSON.stringify(json));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { base: "http://127.0.0.1:" + server.address().port, seen };
}

/** A temporary folder with projects.json and connectors.json → `ask`, one --comments run on them. */
async function setup(t, sources) {
  const dir = await mkdtemp(join(tmpdir(), "comments-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects.json"), config = join(dir, "connectors.json");
  await writeFile(projects, JSON.stringify({ version: 1, projects: [{ id: "p", name: "P", root: "/r", github: ["Me/App"], jira: ["APP"] }] }));
  await writeFile(config, JSON.stringify({ sources: sources ?? [{ id: "github", provider: "github" }, { id: "jira", provider: "jira", site: SITE, email: "me@x.test" }] }));
  const store = createStore({ dir: join(dir, "share"), secretTool: null });
  const connectors = { github: { ...github, token: async () => "test-token" }, jira: { ...jira, token: async () => "test-token" } };
  const ask = (unit, ref, get) => issueComments({ projects, config, unit, ref, store, connectors, get });
  return { ask, dir, projects, config, store };
}

test("github: none, one page, and the newest 50 of many, with 3 requests at most", async (t) => {
  const { ask } = await setup(t);
  // count → the pages asked for
  for (const [count, pages] of [[0, [1]], [1, [1]], [50, [1]], [51, [1]], [100, [1]], [101, [1, 2]], [160, [1, 2]], [250, [1, 3]], [210, [1, 3, 2]], [1005, [1, 11, 10]]]) {
    const hub = githubWith(count);
    const { total, comments } = await ask(GH, "me/app#7", hub.get);
    assert.equal(total, count);
    assert.deepEqual(comments.map((c) => c.body), range(Math.max(1, count - 49), count).map((n) => "c" + n), "of " + count);
    assert.deepEqual(hub.calls.map((c) => c.params.page), pages, "of " + count);
    for (const c of hub.calls) {
      assert.equal(c.url, "https://api.github.com/repos/me/app/issues/7/comments", "never an address from the Link header");
      assert.deepEqual([c.params.per_page, c.headers.Authorization, c.options], [100, "Bearer test-token", { redirect: "manual" }]);
    }
  }
});

test("github: a comment's shape; a deleted account is ghost; raw HTML stays text", async (t) => {
  const { ask } = await setup(t);
  const get = async () => ({ json: [{ user: null, created_at: "2026-12-01T00:00:00Z", body: "<b>x</b>" }, { ...ghComment(2), body: null }], headers: new Headers() });
  assert.deepEqual((await ask(GH, "me/app#7", get)).comments, [{ author: "ghost", created: BASE, body: "<b>x</b>" }, { author: "u2", created: BASE + 2000, body: "" }]);
});

test("jira: the newest 50, asked newest first and given oldest first, also in shorter pages", async (t) => {
  const { ask } = await setup(t);
  // count, the server's page → the startAt of each request
  for (const [count, most, starts] of [[0, 100, [0]], [1, 100, [0]], [50, 100, [0]], [51, 100, [0]], [250, 100, [0]], [30, 20, [0, 20]], [250, 20, [0, 20, 40]]]) {
    const site = jiraWith(count, most);
    const { total, comments } = await ask(JR, "APP-3", site.get);
    assert.equal(total, count);
    assert.deepEqual(comments.map((c) => c.author), range(Math.max(1, count - 49), count).map((n) => "u" + n), `of ${count} by ${most}`);
    assert.deepEqual(site.calls.map((c) => c.params.startAt), starts);
    for (const c of site.calls) {
      assert.equal(c.url, SITE + "/rest/api/3/issue/APP-3/comment");
      assert.deepEqual([c.params.orderBy, c.params.maxResults, c.options], ["-created", 50, { redirect: "manual" }]);
    }
  }
});

test("jira: ADF becomes Markdown; an author who is gone is Anonymous", async (t) => {
  const { ask } = await setup(t);
  const get = async () => ({ json: { total: 1, comments: [{ ...jrComment(1), author: null }] }, headers: new Headers() });
  assert.deepEqual((await ask(JR, "APP-3", get)).comments, [{ author: "Anonymous", created: BASE + 1000, body: "**c1**" }]);
});

test("jira: the stored API token of the unit's site, through the gateway with its cloudId", async (t) => {
  const { ask, store } = await setup(t, [{ id: "jira", provider: "jira", site: SITE }]);
  await store.save("jira:acme.atlassian.net", { provider: "jira", kind: "token", host: SITE, email: "a@x.test", token: "stored-token", cloudId: "cloud-1" });
  const site = jiraWith(1);
  await ask(JR, "APP-3", site.get);
  assert.equal(site.calls[0].url, "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue/APP-3/comment");
  assert.equal(site.calls[0].headers.Authorization, "Basic " + Buffer.from("a@x.test:stored-token").toString("base64"));
});

test("errors: the wording of the fetch, without the token", async (t) => {
  const { ask } = await setup(t);
  const fail = (status, detail) => async () => { throw new HttpError(status, detail); };
  await assert.rejects(ask(GH, "me/app#7", fail(429)), { message: "Rate limited (429): try again later" });
  await assert.rejects(ask(GH, "me/app#7", fail(401)), { message: "Login rejected (401): connect again or check the token" });
  await assert.rejects(ask(GH, "me/app#7", fail(403, "Bad test-token here")), { message: "HTTP 403: Bad … here" });
  await assert.rejects(ask(JR, "APP-3", jiraWith(0, 100, { "x-seraph-loginreason": "AUTHENTICATED_FAILED" }).get), /Login rejected \(401\)/);
});

test("a ref or unit that isn't one asks nothing", async (t) => {
  const { ask } = await setup(t);
  const get = async () => assert.fail("no request");
  for (const ref of ["", "me/app", "me/app#0", "me/app#1/../x", "../app#1", "me/..#1", "me/app/x#1", "me/a?b#1"]) await assert.rejects(ask(GH, ref, get), /isn't a GitHub issue reference/, ref);
  for (const ref of ["", "APP", "APP-0", "APP-1/../x", "app-1", "APP-1?x"]) await assert.rejects(ask(JR, ref, get), /isn't a Jira issue reference/, ref);
  await assert.rejects(ask("github:github.com/other/repo", "other/repo#1", get), /no project has this issue source/);
});

test("CLI: --comments prints one JSON object and writes nothing", async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url.split("?")[0]);
    res.end(JSON.stringify({ total: 1, comments: [jrComment(1)] }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const host = "127.0.0.1:" + server.address().port;
  // tokenEnv: no stored login is read.
  const { dir, projects, config } = await setup(t, [{ id: "jira", provider: "jira", site: "http://" + host, email: "me@x.test", tokenEnv: "TEST_TOKEN" }]);
  const before = await readdir(dir);
  const node = (...args) => promisify(execFile)(process.execPath, [fileURLToPath(new URL("../helper/issues.mjs", import.meta.url)), ...args], { env: { PATH: "/usr/bin:/bin", HOME: dir, TEST_TOKEN: "test-token" } });
  const run = await node("--comments", "APP-3", "--unit", `jira:${host}/APP`, "--projects", projects, "--config", config);
  assert.deepEqual(JSON.parse(run.stdout), { total: 1, comments: [{ author: "u1", created: BASE + 1000, body: "**c1**" }] });
  assert.deepEqual(seen, ["/rest/api/3/issue/APP-3/comment"]);
  assert.deepEqual(await readdir(dir), before);
  await assert.rejects(node("--comments", "nope", "--unit", `jira:${host}/APP`, "--projects", projects, "--config", config), (e) => e.code === 1 && /isn't a Jira issue reference/.test(e.stderr) && !e.stdout);
  await assert.rejects(node("--comments", "APP-3", "--projects", projects), /needs --unit and --projects/);
});

// The production getJson from here on: a real query string, real headers.

test("github over HTTP: the page of the Link header, then the one before it", async (t) => {
  const { base, seen } = await serve(t, githubWith(210));
  const { total, comments } = await github.comments({ host: base }, "me/app#7", { token: "test-token", get: getJson });
  assert.equal(total, 210);
  assert.deepEqual(comments.map((c) => c.body), range(161, 210).map((n) => "c" + n));
  assert.deepEqual(seen, [1, 3, 2].map((page) => ({ path: "/api/v3/repos/me/app/issues/7/comments", params: { per_page: 100, page }, auth: "Bearer test-token" })));
});

test("jira over HTTP: shorter pages than asked, from startAt on", async (t) => {
  const { base, seen } = await serve(t, jiraWith(130, 20));
  const { ask } = await setup(t, [{ id: "jira", provider: "jira", site: base, email: "me@x.test" }]);
  const { total, comments } = await ask(`jira:${new URL(base).host}/APP`, "APP-3");
  assert.equal(total, 130);
  assert.deepEqual(comments.map((c) => c.body), range(81, 130).map((n) => `**c${n}**`));
  const auth = "Basic " + Buffer.from("me@x.test:test-token").toString("base64");
  assert.deepEqual(seen, [0, 20, 40].map((startAt) => ({ path: "/rest/api/3/issue/APP-3/comment", params: { orderBy: "-created", maxResults: 50, startAt }, auth })));
});
