// OAuth against a fake provider on 127.0.0.1; no real login, no system keyring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOGIN, REDIRECT, callback, connection } from "../helper/auth/oauth.mjs";
import { createStore } from "../helper/auth/store.mjs";
import { addSource } from "../helper/auth.mjs";
import { collect, parseConfig } from "../helper/issues.mjs";

async function temp(t) { const d = await mkdtemp(join(tmpdir(), "issues-")); t.after(() => rm(d, { recursive: true, force: true })); return d; }
async function provider(t, answer) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const json = req.headers["content-type"] === "application/json";
    const call = { path: req.url, body: json ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)), auth: req.headers.authorization };
    calls.push(call);
    const [status, body] = answer(call, calls.length);
    res.writeHead(status); res.end(JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return { host: "http://127.0.0.1:" + server.address().port, calls };
}
async function freePort() { const s = createServer(); await new Promise((r) => s.listen(0, "127.0.0.1", r)); const { port } = s.address(); await new Promise((r) => s.close(r)); return port; }
/** A browser that accepts at once and comes back to the test's port. */
const browser = (port, seen) => async (url) => {
  const u = new URL(url); seen.push(u);
  const back = await fetch(`http://127.0.0.1:${port}/callback?code=C&state=${u.searchParams.get("state")}`);
  assert.equal(back.status, 200);
};

test("github: device flow waits, then stores expiry and refresh token", async (t) => {
  const p = await provider(t, (_c, n) => n === 1 ? [200, { device_code: "D", user_code: "AB-CD", verification_uri: "https://x/device", interval: 0, expires_in: 60 }]
    : n === 2 ? [200, { error: "authorization_pending" }] : [200, { access_token: "A", refresh_token: "R", expires_in: 28800 }]);
  const said = [];
  const got = await LOGIN.github({ host: p.host, clientId: "I" }, { say: (s) => said.push(s), open: async (u) => said.push(u) });
  assert.deepEqual([got.accessToken, got.refreshToken], ["A", "R"]);
  assert.ok(got.expiresAt > Date.now() + 28000e3);
  assert.match(said.join(), /AB-CD.*https:\/\/x\/device/);
  assert.equal(p.calls[2].body.device_code, "D");
  const denied = await provider(t, (_c, n) => n === 1 ? [200, { device_code: "D", user_code: "U", interval: 0 }] : [200, { error: "access_denied", error_description: "cancelled" }]);
  await assert.rejects(LOGIN.github({ host: denied.host, clientId: "I" }, { say() {}, open: async () => {} }), /cancelled/);
});

test("gitlab: PKCE verifier matches the challenge, no secret is sent", async (t) => {
  const p = await provider(t, () => [200, { access_token: "A", refresh_token: "R", expires_in: 7200 }]);
  const port = await freePort(), seen = [];
  await LOGIN.gitlab({ host: p.host, clientId: "I" }, { say() {}, open: browser(port, seen) }, { port });
  const q = seen[0].searchParams, b = p.calls[0].body;
  assert.equal(q.get("code_challenge"), createHash("sha256").update(b.code_verifier).digest("base64url"));
  assert.deepEqual([q.get("scope"), q.get("redirect_uri"), b.redirect_uri, b.code, b.client_secret], ["read_api", REDIRECT, REDIRECT, "C", undefined]);
});

test("jira: finds the site's cloud id, refuses a site the login can't reach", async (t) => {
  const p = await provider(t, (c) => c.path === "/oauth/token" ? [200, { access_token: "A", refresh_token: "R", expires_in: 3600 }] : [200, [{ id: "c1", url: "https://acme.atlassian.net" }]]);
  const at = { auth: p.host, api: p.host }, port = await freePort();
  const ui = { say() {}, open: browser(port, []) };
  const got = await LOGIN.jira({ host: "https://acme.atlassian.net", clientId: "I", clientSecret: "S" }, ui, { port }, at);
  assert.equal(got.cloudId, "c1");
  assert.equal(p.calls[0].body.client_secret, "S");
  assert.equal(p.calls[1].auth, "Bearer A");
  await assert.rejects(LOGIN.jira({ host: "https://other.atlassian.net", clientId: "I", clientSecret: "S" }, ui, { port }, at), /no access to https:\/\/other/);
});

test("callback: ignores a wrong state, reports a refusal, times out", async () => {
  const port = await freePort(), at = `http://127.0.0.1:${port}/callback`;
  const code = await callback("good", async () => {
    assert.equal((await fetch(at + "?code=EVIL&state=bad")).status, 400);
    await fetch(at + "?code=OK&state=good");
  }, { port });
  assert.equal(code, "OK");
  await assert.rejects(callback("s", () => fetch(at + "?error=access_denied&state=s"), { port }), { code: "access_denied" });
  await assert.rejects(callback("s", () => {}, { port, timeout: 30 }), /timed out/);
});

test("refresh: concurrent calls use the single-use token once", async (t) => {
  const p = await provider(t, () => [200, { access_token: "A2", refresh_token: "R2", expires_in: 7200 }]);
  const dir = await temp(t), key = "gitlab:x";
  const a = createStore({ dir, secretTool: null }), b = createStore({ dir, secretTool: null });
  await a.save(key, { provider: "gitlab", host: p.host, clientId: "I", accessToken: "A1", refreshToken: "R1", expiresAt: Date.now() - 1 });
  const got = await Promise.all([connection(a, key), connection(b, key), connection(a, key)]);
  assert.deepEqual(got.map((c) => c.accessToken), ["A2", "A2", "A2"]);
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].body.refresh_token, "R1");
  assert.equal((await b.load(key)).refreshToken, "R2");
  assert.equal(await connection(a, "gitlab:none"), null);
});

test("refresh: a dead login says so, a server fault keeps it", async (t) => {
  let answer = [403, { error: "invalid_grant" }];
  const p = await provider(t, () => answer);
  const store = createStore({ dir: await temp(t), secretTool: null });
  await store.save("jira:x", { provider: "jira", clientId: "I", clientSecret: "S", accessToken: "A", refreshToken: "R", expiresAt: 1 });
  const at = { auth: p.host, api: p.host };
  await assert.rejects(connection(store, "jira:x", at), /connect again/);
  answer = [500, {}];
  await assert.rejects(connection(store, "jira:x", at), /HTTP 500/);
  assert.equal((await store.load("jira:x")).refreshToken, "R");
});

test("store: private file, keyring failure falls back, stale lock is taken over", async (t) => {
  const dir = await temp(t);
  const s = createStore({ dir, secretTool: "false" });
  assert.equal(await s.save("k", { a: 1 }), "file");
  assert.deepEqual(await s.load("k"), { a: 1 });
  assert.equal((await stat(s.file)).mode & 0o777, 0o600);
  await s.remove("k");
  assert.deepEqual(JSON.parse(await readFile(s.file, "utf8")), {});
  // A keyring that answers lookup with an item, or with trouble, hasn't deleted it.
  for (const secretTool of ["true", join(dir, "locked")]) {
    await writeFile(join(dir, "locked"), "#!/bin/sh\necho locked >&2\nexit 1\n", { mode: 0o700 });
    await assert.rejects(createStore({ dir, secretTool }).remove("k"), { code: "keyring" });
  }
  // No secret-tool at all means there is only the file. One that can't run, or dies, may still have the item.
  await createStore({ dir, secretTool: join(dir, "no-such-program") }).remove("k");
  await writeFile(join(dir, "not-executable"), "", { mode: 0o600 });
  await writeFile(join(dir, "killed"), "#!/bin/sh\nkill -9 $$\n", { mode: 0o700 });
  for (const name of ["not-executable", "killed"]) await assert.rejects(createStore({ dir, secretTool: join(dir, name) }).remove("k"), { code: "keyring" });
  assert.equal(await createStore({ dir, secretTool: join(dir, "not-executable") }).load("k"), null); // as before
  const { utimes } = await import("node:fs/promises");
  await writeFile(join(dir, "k.lock"), "");
  await utimes(join(dir, "k.lock"), 1, 1);
  assert.equal(await s.lock("k", async () => "ran"), "ran");
});

test("auth.mjs: an API token is no OAuth app to offer again", async (t) => {
  // Its own HOME, and a PATH without secret-tool: neither the real config nor the keyring.
  const home = await temp(t);
  await mkdir(join(home, ".config/herdr-factory"), { recursive: true });
  await writeFile(join(home, ".config/herdr-factory/connectors.json"), JSON.stringify({ sources: [{ provider: "jira", site: "https://acme.atlassian.net" }] }));
  await createStore({ dir: join(home, ".local/share/herdr-factory"), secretTool: null })
    .save("jira:acme.atlassian.net", { provider: "jira", kind: "token", host: "https://acme.atlassian.net", email: "e", token: "secret-token" });
  const auth = (argv, input = "") => new Promise((resolve) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL("../helper/auth.mjs", import.meta.url)), ...argv], { env: { HOME: home, PATH: home } });
    let out = "";
    // Answer only once asked: a line that arrives before the question is lost.
    for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; if (input && /Client ID.*: /.test(out)) p.stdin.end(input); });
    p.on("close", () => resolve(out));
    if (!input) p.stdin.end();
  });
  assert.equal(await auth(["status"]), "jira: connected to https://acme.atlassian.net with an API token\n");
  const login = await auth(["login", "jira", "--host", "acme.atlassian.net"], "\n");
  assert.match(login, /Client ID: /);
  assert.doesNotMatch(login, /undefined|secret-token/);
});

test("auth.mjs: a login prints what each source answered and writes no list", async (t) => {
  const p = await provider(t, (_c, n) => n === 1 ? [200, { device_code: "D", user_code: "U", verification_uri: "https://x/device", interval: 0, expires_in: 60 }]
    : n === 2 ? [200, { access_token: "A" }] : [200, { total_count: 0, items: [] }]);
  // No source yet: nothing asks the real gh.
  const home = await temp(t), config = join(home, ".config/herdr-factory/connectors.json");
  await mkdir(join(home, ".config/herdr-factory"), { recursive: true });
  await writeFile(config, JSON.stringify({ sources: [] }));
  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../helper/auth.mjs", import.meta.url)), "login", "github", "--host", p.host], { env: { HOME: home, PATH: home } });
    let text = "", asked = false;
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { text += d; if (!asked && /Client ID: /.test(text)) { asked = true; child.stdin.end("I\n"); } });
    child.on("close", () => resolve(text));
  });
  assert.ok(out.includes("  GitHub: 0 issues\n"), out);
  await assert.rejects(readFile(join(home, ".local/state/herdr-factory/issues.json")), { code: "ENOENT" });
});

test("sources: connecting adds one once and keeps GitHub through gh", async (t) => {
  const dir = await temp(t), path = join(dir, "c", "connectors.json");
  const add = (provider, host) => addSource(provider, host, path, { store: createStore({ dir, secretTool: null }) });
  assert.equal(await add("github", "https://github.com"), false);
  assert.equal(await add("jira", "https://acme.atlassian.net"), true);
  assert.equal(await add("jira", "https://acme.atlassian.net"), false);
  assert.equal(await add("jira", "https://b.atlassian.net"), true);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).sources, [
    { id: "github", provider: "github" }, { id: "jira", provider: "jira", site: "https://acme.atlassian.net" },
    { id: "b.atlassian.net", provider: "jira", site: "https://b.atlassian.net" }]);
});

test("sources: logins that finish together all keep their source", async (t) => {
  const dir = await temp(t), path = join(dir, "connectors.json");
  const sites = [1, 2, 3, 4, 5].map((n) => `https://s${n}.atlassian.net`);
  await Promise.all(sites.map((site) => addSource("jira", site, path, { store: createStore({ dir, secretTool: null }) })));
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).sources.map((s) => s.site).filter(Boolean).sort(), sites);
});

test("store: a bounded wait gives up, and nothing is saved once it is too late to start", async (t) => {
  const dir = await temp(t), s = createStore({ dir, secretTool: null });
  await writeFile(join(dir, "k.lock"), "");
  await assert.rejects(s.lock("k", async () => assert.fail("ran"), 50), /still running/);
  await assert.rejects(s.save("k", { a: 1 }, { startBy: Date.now() - 1 }), /too late/);
  assert.equal(await s.load("k"), null);
  assert.equal(await s.save("k", { a: 1 }, { startBy: Date.now() + 5000 }), "file");
  assert.deepEqual(await s.load("k"), { a: 1 });
});

test("collect: OAuth beats the default login, a source's own token beats OAuth", async () => {
  const used = [];
  const fake = { host: () => "h", token: async () => "default", list: async (_s, l) => { used.push(l.token); return { issues: [], truncated: false }; } };
  const store = { load: async () => ({ accessToken: "oauth" }) };
  await collect(parseConfig({ sources: [{ id: "a", provider: "github" }, { id: "b", provider: "github", tokenEnv: "X" }] }), { connectors: { github: fake }, store });
  assert.deepEqual(used.sort(), ["default", "oauth"]);
});
