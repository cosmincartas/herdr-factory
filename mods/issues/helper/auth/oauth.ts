// OAuth for the three providers. You register the app (the client ID is yours);
// nothing goes through a server of ours.
//
//   GitHub  device flow with a GitHub App: read-only "Issues" permission, no secret.
//           (An OAuth App would need the "repo" scope, which can also write code.)
//   GitLab  browser login with PKCE, scope read_api, no secret.
//   Jira    browser login, scope read:jira-work. Atlassian requires the client secret.
//
// All three replace the refresh token on each use, so a refresh runs under a lock
// and is saved before the new token is used.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

export const PORT = 47813;
export const REDIRECT = `http://localhost:${PORT}/callback`; // must equal the one registered
const TIMEOUT = 20000;
const LOGIN_MS = 10 * 60e3;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const EXPIRED = new Set(["invalid_grant", "bad_refresh_token", "unauthorized_client"]);

const ATLASSIAN = { auth: "https://auth.atlassian.com", api: "https://api.atlassian.com" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class OAuthError extends Error {
  constructor(code, description) { super(description || code); this.code = code; }
}

/** POST to an OAuth endpoint. Never follows a redirect: the body holds secrets. */
async function post(url, params, json = false) {
  const r = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT),
    headers: { Accept: "application/json", "User-Agent": "herdr-issues", "Content-Type": json ? "application/json" : "application/x-www-form-urlencoded" },
    body: json ? JSON.stringify(params) : new URLSearchParams(params).toString(),
  });
  let body;
  try { body = JSON.parse(await r.text()); } catch { throw new Error(`the login server answered HTTP ${r.status} without JSON`); }
  // GitHub reports errors with status 200.
  if (body.error) throw Object.assign(new OAuthError(body.error, body.error_description), { interval: body.interval });
  if (!r.ok) throw new Error(`the login server answered HTTP ${r.status}`);
  return body;
}

function tokens(body, previous) {
  if (!body.access_token) throw new Error("the login server sent no token");
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? previous?.refreshToken ?? null,
    expiresAt: body.expires_in ? Date.now() + body.expires_in * 1000 : null,
  };
}

/** Waits for the browser to come back to REDIRECT with this login's state → the code. */
export async function callback(state, start, { port = PORT, timeout = LOGIN_MS } = {}) {
  const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
  let server, timer;
  try {
    return await new Promise((resolve, reject) => {
      server = createServer((req, res) => {
        const u = new URL(req.url, "http://localhost");
        const reply = (status, text) => {
          res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer", Connection: "close" });
          res.end(`<!doctype html><title>Herdr</title><body style="font:16px system-ui;margin:4em">${text}`);
        };
        if (u.pathname !== "/callback") return reply(404, "Not found.");
        // Another page may call this address: ignore it and keep waiting.
        if (!same(u.searchParams.get("state") ?? "", state)) return reply(400, "This isn't the login Herdr is waiting for.");
        const error = u.searchParams.get("error"), code = u.searchParams.get("code");
        if (error || !code) { reply(200, "Login was not completed. You can close this tab."); return reject(new OAuthError(error ?? "no_code", u.searchParams.get("error_description") ?? "the login was not completed")); }
        reply(200, "Connected. You can close this tab and go back to Herdr.");
        resolve(code);
      });
      server.on("error", (e) => reject(e.code === "EADDRINUSE" ? new Error(`port ${port} is in use: is another login still open?`) : e));
      server.listen(port, "127.0.0.1", () => Promise.resolve(start()).catch(reject));
      timer = setTimeout(() => reject(new Error("the login timed out")), timeout);
    });
  } finally { clearTimeout(timer); server?.close(); }
}

/** ui: { say(text), open(url) }. app: { host, clientId, clientSecret? } → a connection to store. */
export const LOGIN = {
  async github(app, ui) {
    const d = await post(app.host + "/login/device/code", { client_id: app.clientId, scope: "offline_access" });
    ui.say(`Enter this code in the browser: ${d.user_code}`);
    await ui.open(d.verification_uri);
    let wait = d.interval ?? 5;
    for (const end = Date.now() + (d.expires_in ?? 900) * 1000; Date.now() < end; ) {
      await sleep(wait * 1000);
      try {
        return tokens(await post(app.host + "/login/oauth/access_token", { client_id: app.clientId, device_code: d.device_code, grant_type: DEVICE_GRANT }));
      } catch (e) {
        if (e.code === "slow_down") wait = e.interval ?? wait + 5;
        else if (e.code !== "authorization_pending") throw e;
      }
    }
    throw new Error("the code expired: start again");
  },

  async gitlab(app, ui, options) {
    const verifier = randomBytes(48).toString("base64url"), state = randomBytes(24).toString("base64url");
    const u = new URL(app.host + "/oauth/authorize");
    u.search = new URLSearchParams({
      client_id: app.clientId, redirect_uri: REDIRECT, response_type: "code", scope: "read_api", state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    }).toString();
    const code = await callback(state, () => ui.open(u.href), options);
    return tokens(await post(app.host + "/oauth/token", { client_id: app.clientId, code, grant_type: "authorization_code", redirect_uri: REDIRECT, code_verifier: verifier }));
  },

  async jira(app, ui, options, at = ATLASSIAN) {
    const state = randomBytes(24).toString("base64url");
    const u = new URL(at.auth + "/authorize");
    u.search = new URLSearchParams({
      audience: "api.atlassian.com", client_id: app.clientId, scope: "read:jira-work offline_access",
      redirect_uri: REDIRECT, state, response_type: "code", prompt: "consent",
    }).toString();
    const code = await callback(state, () => ui.open(u.href), options);
    const t = tokens(await post(at.auth + "/oauth/token", { grant_type: "authorization_code", client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: REDIRECT }, true));
    const r = await fetch(at.api + "/oauth/token/accessible-resources", { headers: { Authorization: "Bearer " + t.accessToken, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT) });
    if (!r.ok) throw new Error(`couldn't list your Jira sites: HTTP ${r.status}`);
    const sites = await r.json();
    const site = sites.find((s) => new URL(s.url).host === new URL(app.host).host);
    if (!site) throw new Error(`that login has no access to ${app.host}` + (sites.length ? "; it has " + sites.map((s) => s.url).join(", ") : ""));
    return { ...t, cloudId: site.id };
  },
};

const REFRESH = {
  github: (c) => post(c.host + "/login/oauth/access_token", { client_id: c.clientId, grant_type: "refresh_token", refresh_token: c.refreshToken }),
  gitlab: (c) => post(c.host + "/oauth/token", { client_id: c.clientId, grant_type: "refresh_token", refresh_token: c.refreshToken, redirect_uri: REDIRECT }),
  jira: (c, at) => post(at.auth + "/oauth/token", { grant_type: "refresh_token", client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }, true),
};

const expired = () => Object.assign(new Error("the login expired: connect again"), { kind: "login" });

/** The stored connection with a token that is still good, or null when there is none. */
export async function connection(store, key, at = ATLASSIAN) {
  const good = (c) => !c.expiresAt || c.expiresAt - 60e3 > Date.now();
  const c = await store.load(key);
  if (!c || good(c)) return c;
  return store.lock(key, async () => {
    const now = await store.load(key); // someone else may have refreshed it meanwhile
    if (!now || good(now)) return now;
    if (!now.refreshToken) throw expired();
    let body;
    try { body = await REFRESH[now.provider](now, at); }
    catch (e) { throw EXPIRED.has(e.code) ? expired() : e; }
    const next = { ...now, ...tokens(body, now) };
    await store.save(key, next);
    return next;
  });
}
