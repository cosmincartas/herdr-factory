// A project's issues, with a fake `get`: no real login, request or home folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connection } from "../helper/auth/oauth.mjs";
import { createStore } from "../helper/auth/store.mjs";
import * as github from "../helper/connectors/github.mjs";
import * as jira from "../helper/connectors/jira.mjs";
import { HttpError } from "../helper/connectors/shared.mjs";
import { refreshProjects } from "../helper/projects.mjs";

delete process.env.JIRA_API_TOKEN;
const SITE = "https://acme.atlassian.net", OTHER = "https://other.atlassian.net";
const gh = (repo, n, ...who) => ({ number: n, title: "T" + n, state: "open", repository_url: "https://api.github.com/repos/" + repo, assignees: who.map((login) => ({ login })), updated_at: "2026-12-01T00:00:00Z" });
const jr = (key, accountId) => ({ key, fields: { summary: "S", assignee: accountId ? { accountId, displayName: "Me" } : null } });

/** GitHub and Jira that know one user, "me". `answer(path, params, url)` overrides: a value, or a thrown error. */
function trackers(answer = () => undefined) {
  const calls = [];
  const get = async (url, params, headers) => {
    const path = new URL(url).pathname;
    calls.push({ url, path, params, headers });
    let json = await answer(path, params, url);
    if (json === undefined) {
      if (path === "/user") json = { login: "Me" };
      else if (path === "/search/issues") { const repo = /repo:(\S+)/.exec(params.q)[1]; json = { total_count: 2, items: [gh(repo, 1, "me"), gh(repo, 2, "you")] }; }
      else if (path.endsWith("/search/jql")) json = params.jql.includes("currentUser") ? { issues: [jr("APP-1", "a1")] } : { isLast: true, issues: [jr("APP-1", "a1"), jr("APP-2", "a2")] };
      else json = {};
    }
    return { json, headers: new Headers() };
  };
  return { get, calls };
}
const fail = (status, detail) => { throw new HttpError(status, detail); };

/** A temporary folder with projects.json and connectors.json → a run of the helper on them. */
async function setup(t, projects, sources) {
  const dir = await mkdtemp(join(tmpdir(), "projects-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "projects.json"), config = join(dir, "connectors.json"), out = join(dir, "state", "project-issues.json");
  await writeFile(file, JSON.stringify({ version: 1, projects: projects.map((p, i) => ({ id: "p" + i, name: "P" + i, root: "/r" + i, ...p })) }));
  await writeFile(config, JSON.stringify({ sources: sources ?? [{ id: "github", provider: "github" }, { id: "jira", provider: "jira", site: SITE }] }));
  const store = createStore({ dir: join(dir, "share"), secretTool: null });
  const connectors = { github: { ...github, token: async () => "test-token" }, jira: { ...jira, token: async () => "test-token" } };
  const run = async (tracker = trackers(), more = {}) => {
    const data = await refreshProjects({ projects: file, config, out, store, connectors, get: tracker.get, ...more });
    assert.deepEqual(JSON.parse(await readFile(out, "utf8")), data);
    return data;
  };
  return { run, out, file, config, dir, store };
}
const unit = (data, id) => data.units.find((u) => u.id === id);
const GH = "github:github.com/me/app", JR = "jira:acme.atlassian.net/APP";

test("units: a shared repository is read once, whatever its case; the shape", async (t) => {
  const { run } = await setup(t, [{ github: ["Me/App"], jira: ["APP"] }, { github: ["me/app", "me/lib"] }, {}]);
  const tracker = trackers();
  const data = await run(tracker);
  assert.deepEqual(tracker.calls.filter((c) => /comment/.test(c.path) || /comment/.test(c.params?.fields)), [], "the list asks for no comments");
  assert.equal(data.version, 1);
  assert.deepEqual(data.projects, [
    { id: "p0", github: ["Me/App"], jira: ["APP"], units: [GH, JR] },
    { id: "p1", github: ["me/app", "me/lib"], jira: [], units: [GH, "github:github.com/me/lib"] },
    { id: "p2", github: [], jira: [], units: [] },
  ]);
  const { issues, fetched, ...rest } = unit(data, GH);
  assert.deepEqual(rest, { id: GH, provider: "github", name: "me/app", source: "github", host: "https://github.com", limit: 100, truncated: false, error: null });
  assert.ok(fetched >= data.generated - 5000);
  assert.deepEqual(issues.map((x) => [x.key, x.assignedToMe]), [["github:me/app#1", true], ["github:me/app#2", false]]);
  assert.deepEqual(unit(data, JR).issues.map((x) => [x.key, x.assignedToMe]), [["jira:APP-1", true], ["jira:APP-2", false]]);
  assert.equal(unit(data, JR).host, SITE);
  assert.equal(tracker.calls.filter((c) => c.path === "/user").length, 1);
  assert.equal(tracker.calls.filter((c) => c.params?.q?.endsWith("repo:me/app")).length, 1);
  assert.ok(tracker.calls.some((c) => c.params?.jql === 'project = "APP" AND statusCategory != Done ORDER BY updated DESC'));
});

test("login: the source that names a repository, else one without filters; without the source's own filters; an implicit one keeps its id", async (t) => {
  const own = [{ id: "bugs", provider: "github", query: "label:bug", limit: 7 }, { id: "mine", provider: "github", limit: 5 }, { id: "named", provider: "github", repos: ["Me/Docs"], limit: 3 }];
  const a = await setup(t, [{ github: ["me/app", "me/docs"] }], own);
  const tracker = trackers();
  const data = await a.run(tracker);
  assert.deepEqual(data.units.map((u) => [u.source, u.limit]), [["mine", 5], ["named", 3]]);
  assert.deepEqual(tracker.calls.filter((c) => c.params?.q).map((c) => c.params.q).sort(), ["is:issue is:open repo:me/app", "is:issue is:open repo:me/docs"]);
  const b = await setup(t, [{ github: ["me/app"] }], [{ id: "github", provider: "github", host: "https://git.acme.com" }]);
  assert.equal((await b.run()).units[0].source, "github.com");
  const c = await setup(t, [{ github: ["me/app"] }], []);
  assert.equal((await c.run()).units[0].issues[0].key, "github:me/app#1");
});

test("login: a port in a github.com source's address doesn't hide it, and stays in its unit", async (t) => {
  const own = [{ id: "plain", provider: "github" }, { id: "ported", provider: "github", host: "https://github.com:8443", repos: ["me/app"], limit: 3 }];
  const { run } = await setup(t, [{ github: ["me/app"] }], own);
  const [u] = (await run()).units;
  assert.deepEqual([u.id, u.source, u.limit], ["github:github.com:8443/me/app", "ported", 3]);
});

test("jira: no site, and several sites", async (t) => {
  const none = await setup(t, [{ jira: ["APP"] }], []);
  const tracker = trackers();
  const [u] = (await none.run(tracker)).units;
  assert.deepEqual([u.id, u.source, u.host, u.limit, u.error], ["jira:/APP", null, null, null, { kind: "login", text: "Jira isn't connected" }]);
  assert.equal(tracker.calls.length, 0);

  const sites = [{ id: "jira", provider: "jira", site: SITE }, { id: "two", provider: "jira", site: OTHER }, { id: "again", provider: "jira", site: SITE }];
  const two = await setup(t, [{ jira: ["APP"] }], sites);
  // Only `has` knows the project: the other one finds nothing and then says 404.
  const only = (has) => trackers((path, params, url) => {
    if (url.startsWith(has)) return undefined;
    if (path.endsWith("/project/APP")) fail(404);
    if (path.endsWith("/search/jql")) return { isLast: true, issues: [] };
  });
  assert.deepEqual((await two.run(only(OTHER))).projects[0].units, ["jira:other.atlassian.net/APP"]);
  const nowhere = await setup(t, [{ jira: ["APP"] }], sites);
  const data = await nowhere.run(only("https://nowhere"));
  assert.deepEqual(data.projects[0].units, [JR]);
  assert.deepEqual(data.units.map((x) => x.error), [{ kind: "missing", text: "not found, or this login can't see it" }]);
});

test("jira: a stored API token signs every request with its own email, through the gateway when it needs it", async (t) => {
  for (const cloudId of [undefined, "cloud-1"]) {
    const { run, store } = await setup(t, [{ jira: ["APP"] }]);
    await store.save("jira:acme.atlassian.net", { provider: "jira", kind: "token", host: SITE, email: "me@example.com", token: "stored", cloudId });
    // Nothing found: the project itself is asked for, too.
    const tracker = trackers((path, params) => (path.endsWith("/search/jql") && !params.jql.includes("currentUser") ? { isLast: true, issues: [] } : undefined));
    assert.equal(unit(await run(tracker), JR).error, null);
    assert.equal(tracker.calls.length, 3);
    for (const c of tracker.calls) {
      assert.equal(c.headers.Authorization, "Basic " + Buffer.from("me@example.com:stored").toString("base64"));
      assert.ok(c.url.startsWith(cloudId ? "https://api.atlassian.com/ex/jira/cloud-1/" : SITE + "/"));
    }
  }
});

test("jira: an empty project is real when it can be seen; a refused search keeps Jira's words", async (t) => {
  const { run } = await setup(t, [{ jira: ["APP"] }]);
  const empty = (path, params) => (path.endsWith("/search/jql") && !params.jql.includes("currentUser") ? { isLast: true, issues: [] } : undefined);
  assert.deepEqual([(await run(trackers(empty))).units[0].error, (await run(trackers(empty))).units[0].issues], [null, []]);
  const refused = await run(trackers((path, params) => (path.endsWith("/search/jql") && !params.jql.includes("currentUser") ? fail(400, "Bad JQL") : undefined)));
  assert.deepEqual(refused.units[0].error, { kind: "other", text: "HTTP 400: Bad JQL" });
});

test("invalid names: that unit's error, and no request", async (t) => {
  const { run } = await setup(t, [{ github: ["me/app is:closed", "nope"], jira: ["app", "A\" OR project != \"B"] }]);
  const tracker = trackers();
  const data = await run(tracker);
  assert.equal(tracker.calls.length, 0);
  assert.deepEqual(data.units.map((u) => u.error.kind), ["invalid", "invalid", "invalid", "invalid"]);
  assert.deepEqual([data.units[2].id, data.units[2].source, data.units[2].error.text], ["jira:/app", null, '"app" isn\'t a Jira project key']);
});

test("a failing unit keeps its older issues and their time; the others refresh", async (t) => {
  const { run } = await setup(t, [{ github: ["me/app", "me/lib"] }]);
  const before = await run();
  const after = await run(trackers((path, params) => (params?.q?.includes("me/app") ? fail(422, "Validation Failed") : undefined)));
  const u = unit(after, GH);
  assert.deepEqual([u.issues, u.fetched], [unit(before, GH).issues, unit(before, GH).fetched]);
  assert.deepEqual(u.error, { kind: "missing", text: "not found, or this login can't read it" });
  assert.equal(unit(after, "github:github.com/me/lib").error, null);
});

test("error kinds: login only where a new login helps", async (t) => {
  const kind = async (sources, more, tracker = trackers(() => fail(401))) => (await (await setup(t, [{ github: ["me/app"] }], sources)).run(tracker, more)).units[0].error;
  assert.equal((await kind()).kind, "login");
  const own = await kind([{ id: "g", provider: "github", tokenCommand: ["printf", "T"] }]);
  assert.equal(own.kind, "other");
  assert.match(own.text, /token setting in connectors\.json/);
  assert.equal((await kind(undefined, {}, trackers(() => fail(403, "Forbidden")))).kind, "other");
  const connectors = { github: { ...github, token: async () => { throw Object.assign(new Error("not connected"), { kind: "login" }); } } };
  assert.deepEqual(await kind(undefined, { connectors }), { kind: "login", text: "not connected" });
  // The connectors and the OAuth refresh say which of their errors a login solves.
  await assert.rejects(jira.token({ tokenCommand: undefined, tokenEnv: undefined }), (e) => e.kind === "login");
  const expired = { load: async () => ({ provider: "github", expiresAt: 1 }), lock: (_n, fn) => fn() };
  await assert.rejects(connection(expired, "github:github.com"), (e) => e.kind === "login");
});

test("a token never reaches the file or an error", async (t) => {
  const { run, out } = await setup(t, [{ github: ["me/app"] }], [{ id: "g", provider: "github", tokenCommand: ["printf", "s3cret"] }]);
  const data = await run(trackers((path) => { throw new Error('Headers.append: "Bearer s3cret" is an invalid header value.'); }), { connectors: { github } });
  assert.match(data.units[0].error.text, /invalid header/);
  assert.doesNotMatch(await readFile(out, "utf8"), /s3cret/);
});

test("assignedToMe is null when the identity can't be read, and the issues still come", async (t) => {
  const { run } = await setup(t, [{ github: ["me/app"], jira: ["APP"] }]);
  const data = await run(trackers((path, params) => (path === "/user" || params?.jql?.includes("currentUser") ? fail(403) : undefined)));
  assert.deepEqual(data.units.map((u) => [u.error, u.issues.map((x) => x.assignedToMe)]), [[null, [null, null]], [null, [null, null]]]);
  const nobody = await run(trackers((path, params) => (params?.jql?.includes("currentUser") ? { issues: [] } : undefined)));
  assert.deepEqual(unit(nobody, JR).issues.map((x) => x.assignedToMe), [false, false]);
});

test("without an identity asked for, an issue has no assignedToMe", async () => {
  assert.equal("assignedToMe" in github.toIssue({ id: "g" }, gh("o/r", 1)), false);
  assert.equal("assignedToMe" in jira.toIssue({ id: "j", site: SITE }, jr("A-1", "x")), false);
});

const LATE = { kind: "other", text: "the tracker didn't answer in time" };
const hang = () => new Promise(() => {});

test("budget: a slow unit keeps its older issues while the finished one is written", async (t) => {
  const { run } = await setup(t, [{ github: ["me/app"], jira: ["APP"] }]);
  const before = await run();
  const after = await run(trackers((path) => (path === "/search/issues" ? hang() : undefined)), { budget: 200 });
  const slow = unit(after, GH);
  assert.deepEqual([slow.error, slow.issues, slow.fetched], [LATE, unit(before, GH).issues, unit(before, GH).fetched]);
  assert.deepEqual([unit(after, JR).error, unit(after, JR).issues.length], [null, 2]);
  assert.ok(unit(after, JR).fetched >= unit(before, JR).fetched);
});

test("budget: a hanging sign-in or identity call holds no other source up", async (t) => {
  const { run } = await setup(t, [{ github: ["me/app"], jira: ["APP"] }]);
  const connectors = { github: { ...github, token: hang }, jira: { ...jira, token: async () => "test-token" } };
  const signIn = await run(trackers(), { connectors, budget: 200 });
  assert.deepEqual([unit(signIn, GH).error, unit(signIn, JR).error], [LATE, null]);
  const identity = await run(trackers((path) => (path === "/user" ? hang() : undefined)), { budget: 200 });
  assert.deepEqual([unit(identity, GH).error, unit(identity, JR).error], [LATE, null]);
});

test("budget: after it, queued units and further pages start no request", async (t) => {
  const { run } = await setup(t, [{ github: ["me/app", "me/lib", "me/web"] }]);
  let answer;
  const tracker = trackers((path) => (path === "/search/issues" ? new Promise((r) => (answer = r)) : undefined));
  const data = await run(tracker, { budget: 200 });
  assert.deepEqual(data.units.map((u) => u.error), [LATE, LATE, LATE]);
  const made = tracker.calls.length;
  answer({ total_count: 200, items: [gh("me/app", 1)] }); // the abandoned search would ask for page 2
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([made, tracker.calls.length], [2, 2]); // /user and the first search
});

test("overlap: a record another run fetched since this one started wins whole", async (t) => {
  const { run, out } = await setup(t, [{ github: ["me/app"] }]);
  const first = await run();
  const newer = { ...first.units[0], fetched: Date.now() + 60e3, issues: [] };
  const data = await run(trackers(async (path) => {
    if (path !== "/search/issues") return undefined;
    await writeFile(out, JSON.stringify({ ...first, units: [newer] }));
    fail(500);
  }));
  assert.deepEqual(data.units, [newer]);
});

test("CLI: --projects writes its own file; invalid projects.json changes nothing", async (t) => {
  const { file, config, out, dir } = await setup(t, [{ github: ["no"] }]);
  const node = (...args) => promisify(execFile)(process.execPath, [fileURLToPath(new URL("../helper/issues.mjs", import.meta.url)), ...args], { env: { ...process.env, HOME: dir } });
  const printed = JSON.parse((await node("--projects", file, "--config", config, "--print")).stdout);
  assert.equal(printed.units[0].error.kind, "invalid");
  await node("--projects", file, "--config", config);
  const written = JSON.parse(await readFile(join(dir, ".local/state/herdr-factory/project-issues.json"), "utf8"));
  assert.deepEqual(written.projects, printed.projects);
  await writeFile(file, "{");
  await assert.rejects(node("--projects", file, "--config", config, "--out", out), /couldn't read/);
  await assert.rejects(readFile(out), { code: "ENOENT" });
});
