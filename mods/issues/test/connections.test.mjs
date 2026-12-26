// The Connections helper as the screen runs it, against a fake Atlassian and GitHub on 127.0.0.1,
// with a fake keyring. No real login, no system keyring, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "../helper/auth/store.mjs";
import { run } from "../helper/connections.mjs";
import { getJson } from "../helper/connectors/shared.mjs";
import { CONNECTORS, collect, parseConfig } from "../helper/issues.mjs";

const FAKE = fileURLToPath(new URL("./connect-fake.mjs", import.meta.url));
const SITE = "https://acme.atlassian.net", KEY = "jira:acme.atlassian.net";
const EMAIL = "me@example.com", TOKEN = "ATATT-secret-token-0123456789=abc";
const BASIC = Buffer.from(EMAIL + ":" + TOKEN).toString("base64");
const INPUT = { site: SITE, email: EMAIL, token: TOKEN };
// A keyring that keeps each item in a file and logs its arguments; "stuck" makes clear fail.
const SECRET_TOOL = `#!/bin/sh
here=$(dirname "$0")
echo "$@" >> "$here/argv.log"
for last; do :; done
case "$1" in
  store) cat > "$here/keyring/$last" ;;
  lookup) [ -f "$here/keyring/$last" ] || exit 1; cat "$here/keyring/$last" ;;
  clear) [ -f "$here/stuck" ] && exit 1; rm -f "$here/keyring/$last" ;;
esac
`;

/** Answers by "host/path" → [status, body, headers]; `answers` replaces single routes. */
async function atlassian(t, answers = {}) {
  const calls = [];
  const good = (req) => req.headers.authorization === "Basic " + BASIC;
  const me = [200, { accountId: "a1", displayName: "Ada" }], no = [401, { message: "Unauthorized" }];
  const routes = {
    "acme.atlassian.net/_edge/tenant_info": () => [200, { cloudId: "cloud-1" }],
    "acme.atlassian.net/rest/api/3/myself": (req) => (good(req) ? me : no),
    "acme.atlassian.net/rest/api/3/search/jql": (req) => (good(req) ? [200, { issues: [{ key: "APP-1", fields: { summary: "S" } }], isLast: true }]
      : [200, { issues: [], isLast: true }, { "x-seraph-loginreason": "AUTHENTICATED_FAILED" }]),
    "api.atlassian.com/": () => [301, {}],
    "api.atlassian.com/ex/jira/cloud-1/rest/api/3/myself": (req) => (good(req) ? me : no),
    "api.atlassian.com/ex/jira/cloud-1/rest/api/3/search/jql": (req) => (good(req) ? [200, { issues: [], isLast: true }] : no),
    ...answers,
  };
  const server = createServer((req, res) => {
    const path = req.url.slice(1).split("?")[0];
    calls.push({ path, auth: req.headers.authorization });
    const answer = routes[path]?.(req) ?? [404, "not found"];
    if (answer === "hang") return;
    if (answer === "cut") { // headers and part of the body, then the connection is reset
      res.writeHead(200, { "Content-Length": 100 });
      return res.write('{"cloudId":', () => setTimeout(() => res.socket.resetAndDestroy(), 50));
    }
    const [status, body, headers] = answer;
    res.writeHead(status, headers);
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { base: "http://127.0.0.1:" + server.address().port, calls };
}

async function world(t, answers) {
  const dir = await mkdtemp(join(tmpdir(), "connections-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "keyring"));
  await writeFile(join(dir, "secret-tool"), SECRET_TOOL);
  await chmod(join(dir, "secret-tool"), 0o700);
  await writeFile(join(dir, "issues.json"), "{}\n");
  const server = await atlassian(t, answers);
  const w = { dir, ...server, secretTool: join(dir, "secret-tool"), config: join(dir, "connectors.json"), out: [], args: [] };
  w.store = createStore({ dir: join(dir, "store"), secretTool: w.secretTool });
  return w;
}

/** The helper as its own process, as the mod's exec runs it. */
function start(w, argv, { env, ...fake } = {}) {
  w.args.push(argv.join(" "));
  const p = spawn(process.execPath, [FAKE, ...argv], {
    env: { PATH: "/usr/bin:/bin", HOME: w.dir, ...env, CONNECT_FAKE: JSON.stringify({ base: w.base, dir: w.dir, secretTool: w.secretTool, noGh: true, ...fake }) },
  });
  let stdout = "", stderr = "";
  p.stdout.on("data", (d) => (stdout += d));
  p.stderr.on("data", (d) => (stderr += d));
  const done = new Promise((resolve) => p.on("close", (code) => {
    w.out.push(stdout, stderr);
    assert.equal(stderr, "");
    assert.match(stdout, /^[^\n]+\n$/); // exactly one line
    resolve({ code, ...JSON.parse(stdout) });
  }));
  return { done, kill: (s) => p.kill(s) };
}

async function rendezvous(w, id) {
  const file = join(w.dir, "connect", id + ".json");
  for (let n = 0; n < 500; n++) {
    try { return { file, ...JSON.parse(await readFile(file, "utf8")) }; } catch { await new Promise((r) => setTimeout(r, 10)); }
  }
  throw new Error("no rendezvous file");
}

function http(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", () => resolve({ status: 0 }));
    req.end(body);
  });
}
const post = (r, body, headers = {}) => http(r.port, "/token", { method: "POST", headers: { "X-Herdr-Ask": r.ask, "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

async function connect(w, input = INPUT, options) {
  const id = randomBytes(16).toString("hex");
  const helper = start(w, ["connect", "--rendezvous", id], options);
  const r = await rendezvous(w, id);
  assert.deepEqual(await http(r.port, "/ready", { headers: { "X-Herdr-Ask": r.ask } }), { status: 200, text: r.proof });
  assert.equal((await post(r, input)).status, 202);
  return helper.done;
}

/** Every file but the two places the token belongs, plus all output and arguments. */
async function noToken(w) {
  const seen = [...w.out, ...w.args];
  for (const name of await readdir(w.dir, { recursive: true })) {
    if (name.startsWith("keyring") || name === join("store", "credentials.json")) continue;
    const path = join(w.dir, name);
    if ((await stat(path)).isFile()) seen.push(await readFile(path, "utf8"));
  }
  for (const text of seen) for (const secret of [TOKEN, BASIC]) assert.ok(!text.includes(secret), "the token is in: " + text.slice(0, 200));
}

const exists = (path) => stat(path).then(() => true, () => false);
async function nothingSaved(w) {
  assert.deepEqual(await readdir(join(w.dir, "keyring")), []);
  assert.equal(await exists(join(w.dir, "store", "credentials.json")), false);
  assert.equal(await readFile(w.config, "utf8").catch(() => null), w.configured ?? null);
  assert.equal(await readFile(join(w.dir, "issues.json"), "utf8"), "{}\n");
}
const configure = async (w, ...sources) => { w.configured = JSON.stringify({ sources }); await writeFile(w.config, w.configured); };
/** The collector's `get`, sent to the fake server. */
const getFrom = (w) => (url, params, headers, options) => { const u = new URL(url); return getJson(w.base + "/" + u.host + u.pathname, params, headers, options); };
const sourcesOf = async (w) => parseConfig(JSON.parse(await readFile(w.config, "utf8")));
/** status in this process; `token` and `gh` stand in for the usual logins. */
async function status(w, { gh, ...deps } = {}) {
  let line;
  const fake = (url, options) => { const u = new URL(url); return fetch(w.base + "/" + u.host + u.pathname + u.search, options); };
  const github = { ...CONNECTORS.github, token: async () => { if (!gh) throw new Error("not connected: test"); return gh; } };
  await run(["status"], { fetch: fake, store: w.store, config: w.config, connectors: { ...CONNECTORS, github }, write: (s) => (line = s), ...deps });
  const out = JSON.parse(line);
  return Object.fromEntries(out.connections.map((c) => [c.key, c]));
}

test("connect: checks, saves in the keyring, adds the source; collect reads with it", async (t) => {
  const w = await world(t);
  const id = randomBytes(16).toString("hex");
  await mkdir(join(w.dir, "connect"));
  await writeFile(join(w.dir, "connect", "old.json"), "{}");
  await utimes(join(w.dir, "connect", "old.json"), 1, 1);
  const helper = start(w, ["connect", "--rendezvous", id]);
  const r = await rendezvous(w, id);
  assert.equal((await stat(r.file)).mode & 0o777, 0o600);
  assert.equal((await stat(join(w.dir, "connect"))).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(join(w.dir, "connect")), [id + ".json"]); // the stale one is gone
  assert.equal((await post(r, { site: " acme.atlassian.net/jira/software/projects/APP/boards/1?x=1 ", email: EMAIL, token: TOKEN + "\n" })).status, 202);
  assert.deepEqual(await helper.done, { code: 0, ok: true, key: KEY, site: SITE, kind: "token", account: "Ada", gateway: false, saved: "keyring", sourceAdded: true });
  assert.equal(await exists(r.file), false);
  assert.deepEqual(await w.store.load(KEY), { provider: "jira", kind: "token", host: SITE, email: EMAIL, token: TOKEN });
  assert.deepEqual((await sourcesOf(w)).map((s) => [s.id, s.site]), [["github", undefined], ["jira", SITE]]);
  const data = await collect((await sourcesOf(w)).filter((s) => s.provider === "jira"), null, { store: w.store, get: getFrom(w) });
  assert.deepEqual([data.issues.map((x) => x.ref), data.sources[0].error], [["APP-1"], null]);
  assert.ok(w.calls.every((c) => !c.auth || /^(acme\.atlassian\.net|api\.atlassian\.com)\//.test(c.path)));
  await noToken(w);
});

test("connect: a token with scopes goes through the gateway", async (t) => {
  const w = await world(t, { "acme.atlassian.net/rest/api/3/myself": () => [401, "no"] });
  const got = await connect(w);
  assert.deepEqual([got.ok, got.gateway], [true, true]);
  assert.equal((await w.store.load(KEY)).cloudId, "cloud-1");
  await noToken(w);
});

test("connect: without a keyring the token is in the private file, and remove deletes it", async (t) => {
  const w = await world(t);
  w.secretTool = join(w.dir, "none");
  assert.equal((await connect(w)).saved, "file");
  const file = join(w.dir, "store", "credentials.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await start(w, ["remove", KEY]).done, { code: 0, ok: true, removed: true });
  assert.ok(!(await readFile(file, "utf8")).includes(TOKEN));
  await noToken(w);
});

const api = "api.atlassian.com/ex/jira/cloud-1/rest/api/3/";
const site401 = { "acme.atlassian.net/rest/api/3/myself": () => [401, "no"] };
const gateway = (status, body = {}) => ({ ...site401, [api + "myself"]: () => [status, body] });
const myself = (...answer) => ({ "acme.atlassian.net/rest/api/3/myself": () => answer });
const tenant = (...answer) => ({ "acme.atlassian.net/_edge/tenant_info": () => answer });
const failures = [
  ["input", "an empty field", {}, { ...INPUT, email: "  " }],
  ["input", "http", {}, { ...INPUT, site: "http://acme.atlassian.net" }],
  ["input", "a login in the address", {}, { ...INPUT, site: "https://u:p@acme.atlassian.net" }],
  ["input", "too long a token", {}, { ...INPUT, token: "x".repeat(5000) }],
  ["site", "no such site", {}, { ...INPUT, site: "nosuch.atlassian.net" }],
  ["site", "not an Atlassian address", {}, { ...INPUT, site: "https://elsewhere.invalid" }],
  ["site", "a page without a cloud ID", tenant(200, "<html>"), INPUT],
  ["site", "a redirect", tenant(302, "", { Location: "https://evil.atlassian.net/" }), INPUT],
  ["site", "a redirect of myself", myself(302, "", { Location: "https://evil.atlassian.net/steal" }), INPUT],
  ["rejected", "a wrong token", {}, { ...INPUT, token: "wrong-token-123456" }],
  ["rejected", "a wrong email", {}, { ...INPUT, email: "other@example.com" }],
  ["scope", "the gateway names the scope", gateway(401, { message: "Unauthorized; scope does not match" }), INPUT],
  ["scope", "no scope to search", { ...site401, [api + "search/jql"]: () => [403, {}] }, INPUT],
  ["access", "no access", myself(403, {}), INPUT],
  ["busy", "rate limit", myself(429, {}), INPUT],
  ["busy", "gateway down", gateway(503), INPUT],
  ["busy", "site down", tenant(500, ""), INPUT],
  ["internal", "an answer without an account", myself(200, {}), INPUT],
];
test("connect: each failure has its own code, and nothing is written", async (t) => {
  for (const [error, why, answers, input] of failures) {
    const w = await world(t, answers);
    const got = await connect(w, input);
    assert.deepEqual([got.code, got.ok, got.error], [1, false, error], why);
    assert.ok(got.message.length > 10, why);
    await nothingSaved(w);
    await noToken(w);
    assert.ok(w.calls.every((c) => !c.path.startsWith("evil.")), why);
    if (error === "input" || error === "site" && !why.includes("myself")) assert.ok(w.calls.every((c) => !c.auth), why + ": no token sent");
  }
});

test("connect: no network, a source with its own token, and a broken config", async (t) => {
  const offline = await world(t);
  offline.base = "http://127.0.0.1:1";
  assert.equal((await connect(offline)).error, "network");
  await nothingSaved(offline);

  const own = await world(t);
  await configure(own, { id: "jira", provider: "jira", site: SITE, email: EMAIL, tokenEnv: "X" });
  assert.equal((await connect(own)).error, "configured");
  assert.equal(own.calls.length, 0);
  await nothingSaved(own);

  const broken = await world(t);
  await writeFile(broken.config, (broken.configured = "{nope"));
  assert.equal((await connect(broken)).error, "internal");
  await nothingSaved(broken);
});

test("connect: an answer that breaks off is the network, not a wrong site or login", async (t) => {
  const cut = () => "cut";
  const routes = [["acme.atlassian.net/_edge/tenant_info"], ["acme.atlassian.net/rest/api/3/myself"], [api + "myself", site401]];
  for (const [route, more] of routes) {
    const w = await world(t, { ...more, [route]: cut });
    assert.equal((await connect(w)).error, "network", route);
    await nothingSaved(w);
  }
  const w = await world(t, { "acme.atlassian.net/rest/api/3/myself": cut, "api.github.com/user": cut });
  await configure(w, { provider: "github" }, { provider: "jira", site: SITE, email: EMAIL, tokenCommand: ["printf", "configured-token"] });
  assert.deepEqual(Object.values(await status(w, { gh: "G" })).map((c) => c.state), ["unchecked", "unchecked"]);
});

test("connect: answers within its total, and saves nothing without room for the keyring", async (t) => {
  const timeouts = { total: 3000, keyring: 1500 };
  const timed = async (w) => {
    const from = Date.now(), got = await connect(w, INPUT, { timeouts });
    assert.ok(Date.now() - from < timeouts.total + 1500, "took " + (Date.now() - from) + " ms");
    await nothingSaved(w);
    return got;
  };
  const slow = await world(t, { "acme.atlassian.net/rest/api/3/myself": () => "hang" });
  const held = ["jira_acme.atlassian.net", "connectors", "credentials-file"].map(async (name) => {
    const w = await world(t);
    await mkdir(join(w.dir, "store"));
    await writeFile(join(w.dir, "store", name + ".lock"), ""); // another login holds it
    const got = await timed(w);
    assert.deepEqual([got.error, got.message], ["internal", "Connecting took too long, so nothing was saved. Try again."], name);
  });
  await Promise.all([...held, timed(slow).then((got) => assert.equal(got.error, "network"))]);
  const none = await world(t);
  assert.equal((await start(none, ["connect", "--rendezvous", "d".repeat(32)], { timeouts: { total: 100, keyring: 200 } }).done).error, "handoff");
});

/** Waits until the helper has asked Atlassian the last thing before saving, then a moment more. */
async function checked(w) {
  for (let n = 0; n < 500 && !w.calls.some((c) => c.path.endsWith("/myself")); n++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 300));
}

test("connect: waits for the config before it takes the site's lock, and not long once it has it", async (t) => {
  const w = await world(t);
  await mkdir(join(w.dir, "store"));
  const config = join(w.dir, "store", "connectors.lock"), site = join(w.dir, "store", "jira_acme.atlassian.net.lock");
  await writeFile(config, "");
  const waiting = connect(w);
  await checked(w);
  assert.equal(await exists(site), false); // an OAuth refresh of this site is not held up
  await rm(config);
  assert.equal((await waiting).ok, true);

  const held = await world(t);
  await mkdir(join(held.dir, "store"));
  await writeFile(join(held.dir, "store", "jira_acme.atlassian.net.lock"), "");
  const from = Date.now();
  const answer = connect(held, INPUT, { timeouts: { hold: 800 } });
  await checked(held);
  assert.equal(await exists(join(held.dir, "store", "connectors.lock")), true);
  assert.match((await answer).message, /nothing was saved/); // long before the total runs out
  assert.ok(Date.now() - from < 10e3);
  assert.equal(await exists(join(held.dir, "store", "connectors.lock")), false);
  await nothingSaved(held);
});

test("connect: a save that started and failed claims neither way", async (t) => {
  const w = await world(t);
  await mkdir(join(w.dir, "store"));
  await writeFile(join(w.dir, "store", "credentials.json"), "{broken");
  const got = await connect(w);
  assert.deepEqual([got.ok, got.error, got.message], [false, "internal", "Couldn't save the token completely. Check the keyring and credentials.json, then connect again."]);
  assert.deepEqual(await readdir(join(w.dir, "keyring")), [KEY]); // it was, in fact, written
  await noToken(w);
});

test("handoff: bad requests are ignored, the good one after them still counts", async (t) => {
  const w = await world(t);
  const id = randomBytes(16).toString("hex");
  const helper = start(w, ["connect", "--rendezvous", id]);
  const r = await rendezvous(w, id);
  const ready = (headers, path = "/ready") => http(r.port, path, { headers: { "X-Herdr-Ask": r.ask, ...headers } });
  const bad = [
    ready({ "X-Herdr-Ask": "wrong" }), http(r.port, "/ready"), ready({ Origin: "https://evil.example" }), ready({ Via: "1.1 proxy" }),
    ready({ Host: "localhost:" + r.port }), ready({}, "/other"), ready({}, "/token"),
    post(r, INPUT, { "X-Herdr-Ask": "x".repeat(r.ask.length) }), post(r, INPUT, { Origin: "null" }), post(r, INPUT, { "X-Forwarded-For": "1.2.3.4" }),
    post(r, INPUT, { "Content-Type": "text/plain" }), post(r, "not json"), post(r, { site: SITE }),
  ];
  for (const answer of await Promise.all(bad)) assert.deepEqual(answer, { status: 404, text: "" });
  assert.equal((await post(r, { ...INPUT, pad: "x".repeat(20000) })).status, 0); // dropped
  assert.equal((await post(r, INPUT)).status, 202);
  assert.equal((await helper.done).ok, true);
  await noToken(w);
});

test("handoff: the deadline, a signal and a bad id end it without files", async (t) => {
  const w = await world(t);
  const late = await start(w, ["connect", "--rendezvous", "a".repeat(32)], { timeouts: { token: 150 } }).done;
  assert.deepEqual([late.code, late.error], [1, "handoff"]);
  const helper = start(w, ["connect", "--rendezvous", "b".repeat(32)]);
  await rendezvous(w, "b".repeat(32));
  helper.kill("SIGTERM");
  assert.equal((await helper.done).error, "handoff");
  assert.deepEqual(await readdir(join(w.dir, "connect")), []);
  assert.equal((await start(w, ["connect", "--rendezvous", "../x"]).done).error, "handoff");
  assert.equal((await start(w, ["connect"]).done).error, "input");
  await rm(join(w.dir, "connect"), { recursive: true });
  await writeFile(join(w.dir, "connect"), "in the way");
  assert.equal((await start(w, ["connect", "--rendezvous", "c".repeat(32)]).done).error, "handoff");
  await nothingSaved(w);
});

test("later rejection: status says rejected and collect records it", async (t) => {
  let revoked = false;
  const w = await world(t, {
    "acme.atlassian.net/rest/api/3/myself": () => (revoked ? [401, "no"] : [200, { accountId: "a", displayName: "Ada" }]),
    "acme.atlassian.net/rest/api/3/search/jql": () => [200, { issues: [], isLast: true }, revoked ? { "x-seraph-loginreason": "AUTHENTICATED_FAILED" } : {}],
  });
  await connect(w);
  const works = (await start(w, ["status"]).done).connections.find((c) => c.key === KEY);
  assert.deepEqual(works, { key: KEY, provider: "jira", site: SITE, source: "token", state: "works", account: "Ada", email: EMAIL, detail: null, removable: true });
  revoked = true;
  const after = (await start(w, ["status"]).done).connections.find((c) => c.key === KEY);
  assert.deepEqual([after.state, after.removable, after.email], ["rejected", true, EMAIL]);
  const jira = (await sourcesOf(w)).filter((s) => s.provider === "jira");
  assert.match((await collect(jira, null, { store: w.store, get: getFrom(w) })).sources[0].error, /Login rejected \(401\)/);
  await noToken(w);
});

test("remove: deletes from the keyring, and never claims what it couldn't do", async (t) => {
  const w = await world(t);
  await connect(w);
  await writeFile(join(w.dir, "stuck"), "");
  const stuck = await start(w, ["remove", KEY]).done;
  assert.deepEqual([stuck.code, stuck.ok, stuck.error], [1, false, "keyring"]);
  assert.ok(await w.store.load(KEY));
  await rm(join(w.dir, "stuck"));
  assert.deepEqual(await start(w, ["remove", KEY]).done, { code: 0, ok: true, removed: true });
  assert.equal(await w.store.load(KEY), null);
  assert.deepEqual(await start(w, ["remove", KEY]).done, { code: 0, ok: true, removed: false });
  assert.equal((await start(w, ["remove", "jira:../x y"]).done).error, "input");
  assert.ok((await sourcesOf(w)).some((s) => s.site === SITE)); // the source stays
  await noToken(w);
});

test("status: OAuth is checked with a call its scopes allow", async (t) => {
  let sites = [200, [{ id: "cloud-1" }]];
  const w = await world(t, { "api.atlassian.com/oauth/token/accessible-resources": () => sites, "api.atlassian.com/ex/jira/cloud-1/rest/api/3/myself": () => [401, {}] });
  await configure(w, { provider: "jira", site: SITE });
  await w.store.save(KEY, { provider: "jira", host: SITE, clientId: "I", accessToken: "A", cloudId: "cloud-1" });
  const jira = async () => (await status(w))[KEY];
  assert.deepEqual([(await jira()).state, (await jira()).source, (await jira()).removable], ["works", "oauth", true]);
  assert.equal(w.calls.at(-1).auth, "Bearer A");
  for (const [answer, state] of [[[200, [{ id: "other" }]], "rejected"], [[401, {}], "rejected"], [[500, {}], "unchecked"]]) {
    sites = answer;
    assert.equal((await jira()).state, state);
  }
  await w.store.save(KEY, { provider: "jira", accessToken: "A", expiresAt: 1 }); // expired, nothing to refresh with
  assert.equal((await jira()).state, "rejected");
});

test("status: a configured token, env, gh, no login and trouble", async (t) => {
  let github = [200, { login: "octo" }];
  const bearer = [];
  const w = await world(t, {
    "api.github.com/user": (req) => (bearer.push(req.headers.authorization), github),
    [api + "myself"]: () => [401, {}], // a scoped token without read:jira-user
    [api + "search/jql"]: () => [200, { issues: [] }],
    "b.atlassian.net/rest/api/3/myself": () => "hang",
  });
  await configure(w, { provider: "github" }, { provider: "jira", site: SITE, email: EMAIL, cloudId: "cloud-1", tokenCommand: ["printf", "configured-token"] },
    { id: "b", provider: "jira", site: "https://b.atlassian.net" }, { id: "c", provider: "jira", site: "https://c.atlassian.net", email: EMAIL, tokenEnv: "HERDR_UNSET" }, { provider: "gitlab" });
  let got = await status(w, { gh: "G", timeouts: { call: 1000 } });
  assert.deepEqual(Object.keys(got), ["github:github.com", KEY, "jira:b.atlassian.net", "jira:c.atlassian.net"]);
  assert.deepEqual([got["github:github.com"].source, got["github:github.com"].state, got["github:github.com"].account, got["github:github.com"].removable], ["gh", "works", "octo", false]);
  assert.equal(bearer[0], "Bearer G");
  assert.deepEqual([got[KEY].source, got[KEY].state, got[KEY].removable], ["config", "works", false]); // search answers
  assert.deepEqual([got["jira:b.atlassian.net"].state, got["jira:b.atlassian.net"].source], ["none", null]);
  assert.deepEqual([got["jira:c.atlassian.net"].state, got["jira:c.atlassian.net"].source], ["unchecked", "config"]);
  assert.match(got["jira:c.atlassian.net"].detail, /HERDR_UNSET is not set/);

  github = [401, {}];
  assert.equal((await status(w, { gh: "G" }))["github:github.com"].state, "rejected");
  for (const answer of [[403, {}], [429, {}], [500, {}]]) { github = answer; assert.equal((await status(w, { gh: "G" }))["github:github.com"].state, "unchecked"); }
  assert.deepEqual([(await status(w))["github:github.com"].state, (await status(w))["github:github.com"].source], ["none", null]);

  await w.store.save("jira:b.atlassian.net", { provider: "jira", kind: "token", host: "https://b.atlassian.net", email: EMAIL, token: TOKEN });
  assert.equal((await status(w, { timeouts: { call: 300 } }))["jira:b.atlassian.net"].detail, "The check timed out.");

  github = [401, {}];
  const env = await start(w, ["status"], { env: { GH_TOKEN: "E" }, noGh: false, timeouts: { call: 1000 } }).done;
  assert.deepEqual([env.connections[0].source, env.connections[0].state], ["env", "rejected"]);
  await noToken(w);
});

test("precedence: a source's own token, then the stored login, then the usual one", async () => {
  const used = [];
  const fake = { host: () => "h", token: async (s) => (s.tokenEnv ? "env" : s.tokenCommand ? "command" : "usual"), list: async (s, l) => { used.push([s.id, l.token, !!l.oauth]); return { issues: [], truncated: false }; } };
  const sources = parseConfig({ sources: [{ id: "a", provider: "jira", site: SITE }, { id: "b", provider: "jira", site: SITE, tokenEnv: "X" }, { id: "c", provider: "jira", site: SITE, tokenCommand: ["x"] }] });
  for (const saved of [{ kind: "token", token: "stored", email: EMAIL }, { accessToken: "oauth" }, null]) await collect(sources, null, { connectors: { jira: fake }, store: { load: async () => saved } });
  assert.deepEqual(used.sort(), [["a", "oauth", true], ["a", "stored", false], ["a", "usual", false], ...Array(3).fill(["b", "env", false]), ...Array(3).fill(["c", "command", false])]);
});
