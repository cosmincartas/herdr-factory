#!/usr/bin/env node
// The Factory screen's Connections page: what is logged in, and Jira Cloud with an API token.
//
//   node connections.mjs status
//   node connections.mjs connect --rendezvous <32 hex>
//   node connections.mjs remove <provider:host>
//
// Each prints one JSON line and nothing on stderr. connect takes the token over loopback, because
// Herdr's exec has no stdin and arguments are visible to other programs (see the README).

import { randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addSource } from "./auth.mjs";
import { connection } from "./auth/oauth.mjs";
import { createStore } from "./auth/store.mjs";
import { DEFAULT_JQL } from "./connectors/jira.mjs";
import { baseUrl, message } from "./connectors/shared.mjs";
import { CONFIG, CONNECTORS, connectionKey, parseConfig, readConfig } from "./issues.mjs";

const GATEWAY = "https://api.atlassian.com";
const DIR = join(homedir(), ".local/share/herdr-factory/connect");
// token: wait for the mod; total: all of connect (the mod's exec gives 120 s); call: one request or check;
// keyring: what secret-tool may take, kept free at the end of total; hold: all lock waits while another
// lock is held, so that with keyring no lock lasts the 60 s after which others take it over.
const TIMEOUTS = { token: 30e3, total: 110e3, call: 20e3, keyring: 30e3, hold: 25e3 };
const MAX_BODY = 16 * 1024, STALE_MS = 60e3;
const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

const TEXT = {
  handoff: "The token didn't reach the helper. Try again.",
  input: "Enter the site, your Atlassian email and an API token.",
  address: "Enter the site as an https address, such as https://acme.atlassian.net.",
  configured: "This site has tokenCommand or tokenEnv in connectors.json. Remove that setting to use this form.",
  network: "Couldn't reach Atlassian. Check your network and try again.",
  site: "There is no Jira Cloud site at that address. Check it.",
  rejected: "Atlassian rejected the login. Check the email and the API token, and that this account has Jira on this site.",
  scope: "This token can't read issues. Give it the scopes read:jira-user and read:jira-work, or create one without scopes.",
  access: "This account may not use Jira on this site.",
  busy: "Atlassian is busy or has a problem. Try again later.",
};
const fail = (error, text = TEXT[error]) => { throw Object.assign(new Error(text), { error }); };
const basic = (email, token) => "Basic " + Buffer.from(email + ":" + token).toString("base64");
// null only for what isn't JSON: a body that breaks off or times out still throws.
const json = async (r) => { const text = await r.text(); try { return JSON.parse(text); } catch { return null; } };
const busy = (status) => status === 429 || status >= 500;

async function sources(config) {
  try { return parseConfig(await readConfig(config)).filter((s) => !s.invalid); }
  catch { return fail("internal", "Couldn't read connectors.json. Fix it and try again."); }
}

/** The only way the Jira token leaves: HTTPS, to its own site or Atlassian's gateway, no redirect. */
function sender(fetch, site) {
  return (url, authorization, signal) => {
    const u = new URL(url);
    if (u.protocol !== "https:" || (u.origin !== new URL(site).origin && u.origin !== GATEWAY)) throw new Error("the token may not go to " + u.origin);
    return fetch(u, { headers: { Accept: "application/json", "User-Agent": "herdr-issues", Authorization: authorization }, redirect: "manual", signal });
  };
}

// ---- connect ----

/** Waits on loopback for the mod to hand over { site, email, token }. */
async function handoff(id, dir, ms) {
  const ask = randomBytes(32).toString("base64url"), proof = randomBytes(32).toString("base64url");
  const file = join(dir, id + ".json");
  const same = (a) => { const x = Buffer.from(a), y = Buffer.from(ask); return x.length === y.length && timingSafeEqual(x, y); };
  let server, timer, stop;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    for (const name of await readdir(dir)) { // left by a helper that was killed
      const path = join(dir, name);
      if (await stat(path).then((s) => Date.now() - s.mtimeMs > STALE_MS, () => false)) await rm(path, { force: true });
    }
    return await new Promise((resolve, reject) => {
      let port, taken = false;
      server = createServer((req, res) => {
        const h = req.headers;
        const no = () => { res.writeHead(404, { Connection: "close" }); res.end(); };
        // Anything odd is ignored, not fatal: stopping would free the port for someone else.
        // Origin means a web page; the others mean a proxy.
        if (h.host !== "127.0.0.1:" + port || ["origin", "via", "forwarded", "x-forwarded-for"].some((k) => k in h) || !same(h["x-herdr-ask"] ?? "")) return no();
        if (req.method === "GET" && req.url === "/ready") {
          res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
          return res.end(proof);
        }
        if (req.method !== "POST" || req.url !== "/token" || !/^application\/json\b/.test(h["content-type"] ?? "")) return no();
        const chunks = [];
        let size = 0;
        req.on("error", () => {});
        req.on("data", (d) => { if ((size += d.length) > MAX_BODY) req.destroy(); else chunks.push(d); });
        req.on("end", () => {
          let body;
          try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch {}
          if (taken || size > MAX_BODY || !["site", "email", "token"].every((k) => typeof body?.[k] === "string")) return no();
          taken = true;
          res.on("close", () => resolve(body));
          res.writeHead(202, { "Content-Type": "application/json", Connection: "close" });
          res.end("{}");
        });
      });
      server.on("error", reject);
      server.listen(0, "127.0.0.1", async () => {
        port = server.address().port;
        try {
          await writeFile(file + ".tmp", JSON.stringify({ port, ask, proof }), { mode: 0o600, flag: "wx" });
          await rename(file + ".tmp", file);
        } catch (e) { reject(e); }
      });
      stop = () => reject(new Error("stopped"));
      timer = setTimeout(stop, ms);
      for (const s of SIGNALS) process.once(s, stop);
    });
  } catch { return fail("handoff"); }
  finally {
    clearTimeout(timer);
    for (const s of SIGNALS) if (stop) process.off(s, stop);
    server?.close();
    server?.closeAllConnections();
    await rm(file, { force: true }).catch(() => {});
  }
}

/** Only the site counts: a full page address may be pasted. */
function siteOf(typed) {
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : "https://" + typed); } catch { fail("input", TEXT.address); }
  if (u.protocol !== "https:" || u.username || u.password) fail("input", TEXT.address);
  return u.origin;
}

/** Asks Atlassian whether the login works → { account, cloudId? }, the cloud ID only if the gateway is needed. */
async function check({ fetch, site, email, token, until, call }) {
  const signal = () => AbortSignal.timeout(Math.max(1, Math.min(call, until - Date.now())));
  const reach = (request) => request().catch(() => fail("network"));
  const body = (r) => reach(() => json(r));
  const open = (url) => fetch(url, { headers: { Accept: "application/json", "User-Agent": "herdr-issues" }, redirect: "manual", signal: signal() });
  const send = sender(fetch, site);
  const signed = (url) => reach(async () => send(url, basic(email, token), signal()));

  // Without the login first: a wrong site or no network must not see the token.
  let info;
  try { info = await open(site + "/_edge/tenant_info"); }
  catch { await reach(() => open(GATEWAY + "/")); fail("site"); }
  if (busy(info.status)) fail("busy");
  const cloudId = info.status === 200 ? (await body(info))?.cloudId : null;
  if (typeof cloudId !== "string" || !/^[\w-]+$/.test(cloudId)) fail("site");

  // Never proven by search: Atlassian answers that 200 to a bad login.
  const account = async (r) => {
    const me = await body(r);
    if (!me?.accountId) fail("internal", "Atlassian sent an answer that couldn't be read. Try again.");
    return me.displayName ?? me.emailAddress ?? null;
  };
  const other = (r) => {
    if (busy(r.status)) fail("busy");
    fail("internal", `Atlassian answered HTTP ${r.status}. Try again.`);
  };
  const direct = await signed(site + "/rest/api/3/myself");
  if (direct.status === 200) return { account: await account(direct) };
  if (direct.status === 403) fail("access");
  if ((direct.status >= 300 && direct.status < 400) || direct.status === 404) fail("site");
  if (direct.status !== 401) other(direct);

  // A token with scopes only works through the gateway.
  const base = GATEWAY + "/ex/jira/" + cloudId + "/rest/api/3";
  const me = await signed(base + "/myself");
  if (me.status === 401 || me.status === 403) {
    const why = await body(me);
    fail(/scope/i.test([why?.message, ...(why?.errorMessages ?? [])].join(" ")) ? "scope" : "rejected");
  }
  if (me.status !== 200) other(me);
  const name = await account(me);
  const search = await signed(base + "/search/jql?" + new URLSearchParams({ jql: DEFAULT_JQL, maxResults: "1" }));
  if (search.status === 401 || search.status === 403) fail("scope");
  if (search.status !== 200) other(search);
  return { account: name, cloudId };
}

async function connect(id, { fetch, store, config, dir, timeouts }, secrets) {
  if (!/^[0-9a-f]{32}$/.test(id ?? "")) fail("handoff");
  // Everything up to the keyring is over by saveBy, so the answer comes within the total.
  const saveBy = Date.now() + timeouts.total - timeouts.keyring;
  const left = () => Math.max(0, saveBy - Date.now());
  const got = await handoff(id, dir, Math.min(timeouts.token, left()));
  const [typed, email, token] = [got.site, got.email, got.token].map((v) => v.trim());
  if (token) secrets.push(token, Buffer.from(email + ":" + token).toString("base64"));
  if (!typed || !email || !token || typed.length > 2000 || email.length > 320 || token.length > 4096) fail("input");
  const site = siteOf(typed);
  const key = "jira:" + new URL(site).host;
  if ((await sources(config)).some((s) => connectionKey(s) === key && (s.tokenCommand || s.tokenEnv))) fail("configured");
  const { account, cloudId } = await check({ fetch, site, email, token, until: saveBy, call: timeouts.call });

  const entry = { provider: "jira", kind: "token", host: site, email, token, ...(cloudId ? { cloudId } : {}) };
  let saved, sourceAdded;
  try {
    // Locks in one order: the config's (addSource's), then the site's, then the file's (save's).
    sourceAdded = await addSource("jira", site, config, {
      store, wait: left(),
      before: async () => {
        const waitBy = Math.min(saveBy, Date.now() + timeouts.hold);
        saved = await store.lock(key, () => store.save(key, entry, { startBy: waitBy }), Math.max(0, waitBy - Date.now()));
      },
    });
  } catch (e) {
    if (saved) fail("internal", "The token is saved, but connectors.json couldn't be written.");
    if (e.started) fail("internal", "Couldn't save the token completely. Check the keyring and credentials.json, then connect again.");
    fail("internal", e.code === "late" ? "Connecting took too long, so nothing was saved. Try again." : "Couldn't save the token. Check the keyring and try again.");
  }
  return { ok: true, key, site, kind: "token", account, gateway: !!cloudId, saved, sourceAdded };
}

// ---- status ----

const state = (name, detail = null, account = null) => ({ state: name, detail, account });
const redirected = () => state("unchecked", "The site redirects. Check its address.");
const answered = (r) => state("unchecked", `The server answered HTTP ${r.status}.`);

async function checkGithub(s, token, { fetch }, signal) {
  const host = baseUrl(s.host ?? "https://github.com", "host");
  const api = host === "https://github.com" ? "https://api.github.com" : host + "/api/v3";
  const r = await fetch(api + "/user", { headers: { Accept: "application/vnd.github+json", "User-Agent": "herdr-issues", Authorization: "Bearer " + token }, redirect: "manual", signal });
  if (r.status === 200) return state("works", null, (await json(r))?.login ?? null);
  if (r.status === 401) return state("rejected", "GitHub rejected this login.");
  // 403 is a rate limit, or a working token that may not read the user (an app's installation token).
  return answered(r);
}

async function checkJira(s, { token, oauth, email, cloudId }, { fetch }, signal) {
  const site = baseUrl(s.site, "site"), send = sender(fetch, site);
  const rejected = state("rejected", "Atlassian rejected this login.");
  if (oauth) {
    // The OAuth login has no read:jira-user scope, so "myself" would refuse a working one.
    const r = await send(GATEWAY + "/oauth/token/accessible-resources", "Bearer " + token, signal);
    if (r.status === 401 || r.status === 403) return rejected;
    const list = r.status === 200 ? await json(r) : null;
    if (!Array.isArray(list)) return answered(r);
    return list.some((x) => x.id === cloudId) ? state("works") : state("rejected", "This login no longer has access to this site.");
  }
  const base = (cloudId ? GATEWAY + "/ex/jira/" + cloudId : site) + "/rest/api/3";
  const r = await send(base + "/myself", basic(email, token), signal);
  if (r.status === 200) {
    const me = await json(r);
    return me?.accountId ? state("works", null, me.displayName ?? me.emailAddress ?? null) : answered(r);
  }
  if (r.status >= 300 && r.status < 400) return redirected();
  if (r.status !== 401 && r.status !== 403) return answered(r);
  if (!cloudId) return rejected;
  // A token with scopes may lack read:jira-user and still read issues. The gateway refuses a bad one here too.
  const search = await send(base + "/search/jql?" + new URLSearchParams({ jql: DEFAULT_JQL, maxResults: "1" }), basic(email, token), signal);
  if (search.status === 200) return state("works");
  return search.status === 401 || search.status === 403 ? rejected : answered(search);
}

/** One connection, checked the way collect() would log in for this source. */
async function look(key, s, item, deps, signal) {
  const c = deps.connectors[s.provider];
  const explicit = s.tokenCommand || s.tokenEnv;
  const env = s.provider === "jira" ? ["JIRA_API_TOKEN"] : c.host(s) === "github.com" ? ["GH_TOKEN", "GITHUB_TOKEN"] : ["GH_ENTERPRISE_TOKEN"];
  let login;
  try {
    let saved = explicit ? null : await deps.store.load(key);
    if (saved) {
      Object.assign(item, { source: saved.kind === "token" ? "token" : "oauth", removable: true, email: saved.email ?? null });
      saved = await connection(deps.store, key, deps.at);
      login = saved.kind === "token" ? { token: saved.token, email: saved.email, cloudId: saved.cloudId ?? s.cloudId }
        : { oauth: true, token: saved.accessToken, cloudId: saved.cloudId };
    } else {
      const fromEnv = env.some((k) => process.env[k]);
      item.source = explicit ? "config" : fromEnv ? "env" : null;
      item.email = s.email ?? null;
      login = { token: await c.token(s), email: s.email, cloudId: s.cloudId };
      item.source ??= s.provider === "github" ? "gh" : null;
    }
  } catch (e) {
    const text = message(e);
    if (/login expired/.test(text)) return state("rejected", "The login expired. Connect again.");
    if (!explicit && text.startsWith("not connected")) return state("none");
    return state("unchecked", text.slice(0, 240));
  }
  try { return await (s.provider === "github" ? checkGithub(s, login.token, deps, signal) : checkJira(s, login, deps, signal)); }
  catch (e) { return state("unchecked", e?.name === "TimeoutError" ? "The check timed out." : "Couldn't reach the server."); }
}

async function status(deps) {
  const mine = new Map(); // one per login; a source that uses the stored login speaks for it
  for (const s of await sources(deps.config)) {
    if (s.provider !== "github" && s.provider !== "jira") continue;
    const key = connectionKey(s), seen = mine.get(key);
    if (!seen || ((seen.tokenCommand || seen.tokenEnv) && !s.tokenCommand && !s.tokenEnv)) mine.set(key, s);
  }
  const connections = await Promise.all([...mine].map(async ([key, s]) => {
    const item = { key, provider: s.provider, site: new URL((s.provider === "jira" ? s.site : s.host) ?? "https://github.com").origin,
      source: null, state: "none", account: null, email: null, detail: null, removable: false };
    const controller = new AbortController();
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => { controller.abort(); resolve(state("unchecked", "The check timed out.")); }, deps.timeouts.call); });
    const result = await Promise.race([look(key, s, item, deps, controller.signal), late]);
    clearTimeout(timer);
    return { ...item, ...result };
  }));
  return { ok: true, connections };
}

// ---- remove ----

async function remove(key, { store }) {
  if (!/^(github|gitlab|jira):[\w.:-]+$/.test(key ?? "")) fail("input", "That isn't a connection.");
  try {
    return await store.lock(key, async () => {
      const had = await store.load(key).then(Boolean, () => true);
      await store.remove(key);
      return { ok: true, removed: had };
    });
  } catch (e) {
    return fail(e.code === "keyring" ? "keyring" : "internal", e.code === "keyring" ? "The keyring couldn't delete this login. Unlock it and try again." : "Couldn't remove this login. Try again.");
  }
}

/** Prints the one line and returns the exit code. The deps are for tests. */
export async function run(argv, { fetch = globalThis.fetch, store = createStore(), config = CONFIG, dir = DIR, connectors = CONNECTORS, at, timeouts, write = (s) => process.stdout.write(s) } = {}) {
  const deps = { fetch, store, config, dir, connectors, at, timeouts: { ...TIMEOUTS, ...timeouts } };
  const [command, ...rest] = argv;
  const secrets = [];
  let out;
  try {
    out = command === "status" && !rest.length ? await status(deps)
      : command === "connect" && rest[0] === "--rendezvous" && rest.length === 2 ? await connect(rest[1], deps, secrets)
      : command === "remove" && rest.length === 1 ? await remove(rest[0], deps)
      : fail("input", "Unknown command.");
  } catch (e) { out = { ok: false, error: e.error ?? "internal", message: e.error ? e.message : "Something went wrong. Try again." }; }
  // No server answer or typed field may echo the token.
  write(JSON.stringify(out, (_k, v) => (typeof v === "string" ? secrets.reduce((text, x) => (x.length < 8 ? text : text.replaceAll(x, "…")), v) : v)) + "\n");
  return out.ok ? 0 : 1;
}

// Run only as a script. Compare real paths: install.sh links the mod into ~/.config/herdr-app.
const isMain = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) process.exitCode = await run(process.argv.slice(2));
