#!/usr/bin/env node
// Connects issue providers with OAuth.
//
//   node auth.mjs login <github|gitlab|jira> [--host <address>] [--pause]
//   node auth.mjs status
//   node auth.mjs logout <source id>
//
// login asks for your OAuth app's client ID (and Jira's secret), signs in through the
// browser, stores the connection in the system keyring and adds a source to
// connectors.json when none uses that provider and address yet.

import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { LOGIN, REDIRECT } from "./auth/oauth.mjs";
import { createStore } from "./auth/store.mjs";
import { baseUrl, message } from "./connectors/shared.mjs";
import { CONFIG, CONNECTORS, NAMES, connectionKey, parseConfig, readConfig, refreshFile } from "./issues.mjs";

const HOSTS = { github: "https://github.com", gitlab: "https://gitlab.com" };

const STEPS = {
  github: (host) => [
    `1. Create a GitHub App: ${host}/settings/apps/new (for an organization: its Settings, Developer settings)`,
    "   Any name and homepage URL. Turn Webhook off and Enable Device Flow on.",
    "   Repository permissions: Issues, Read-only.",
    "2. Install the app (Install App in its menu) on the accounts and repositories to read.",
    "3. Copy its Client ID (starts with Iv).",
  ],
  gitlab: (host) => [
    `1. Add an application: ${host}/-/user_settings/applications`,
    `   Redirect URI: ${REDIRECT}`,
    "   Confidential: off. Scope: read_api.",
    "2. Copy its Application ID.",
  ],
  jira: () => [
    "1. Create an OAuth 2.0 integration: https://developer.atlassian.com/console/myapps/",
    "   Permissions: Jira API, scope read:jira-work.",
    `   Authorization: OAuth 2.0 (3LO), callback URL ${REDIRECT}`,
    "2. In Settings, copy its Client ID and Secret.",
  ],
};

/**
 * Adds a source for this provider and address unless one is there. Returns whether it did. Logins that
 * finish together take turns, so none drops another's source. `before` runs first, once it is our turn.
 */
export const addSource = (provider, host, path = CONFIG, { store = createStore(), wait, before } = {}) =>
  store.lock("connectors", async () => { await before?.(); return append(provider, host, path); }, wait);

async function append(provider, host, path) {
  const config = await readConfig(path); // without a file: GitHub through gh, which then stays
  const sources = parseConfig(config);
  const key = provider + ":" + new URL(host).host;
  if (sources.some((s) => !s.invalid && connectionKey(s) === key)) return false;
  const ids = new Set(sources.map((s) => s.id));
  const wanted = ids.has(provider) ? new URL(host).host : provider;
  let id = wanted;
  for (let n = 2; ids.has(id); n++) id = wanted + "-" + n;
  const source = { id, provider, ...(provider === "jira" ? { site: host } : host === HOSTS[provider] ? {} : { host }) };
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + ".tmp-" + process.pid;
  await writeFile(tmp, JSON.stringify({ ...config, sources: [...config.sources, source] }, null, 2) + "\n");
  await rename(tmp, path);
  return true;
}

function prompter() {
  let hidden = false;
  const output = new Writable({ write(chunk, _enc, done) { if (!hidden) process.stdout.write(chunk); done(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  rl.on("SIGINT", () => process.exit(130));
  return {
    ask: async (q) => (await rl.question(q)).trim(),
    secret: async (q) => {
      process.stdout.write(q);
      hidden = true;
      try { return (await rl.question("")).trim(); } finally { hidden = false; process.stdout.write("\n"); }
    },
    close: () => rl.close(),
  };
}

function openBrowser(url) {
  console.log(`Opening ${url}\nIf no browser appears, open that address yourself.`);
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  return new Promise((resolve) => { execFile(cmd, [url], { timeout: 10000 }, () => resolve()); });
}

async function login(provider, hostArg, store) {
  if (!Object.hasOwn(LOGIN, provider)) throw new Error("say which provider: github, gitlab or jira");
  const p = prompter();
  try {
    let answer = hostArg;
    if (!answer) {
      const d = HOSTS[provider];
      answer = (await p.ask(d ? `${NAMES[provider]} address [${d}]: ` : "Jira site, for example https://acme.atlassian.net: ")) || d;
    }
    if (!answer) throw new Error("no address given");
    const typed = baseUrl(/^https?:\/\//.test(answer) ? answer : "https://" + answer, "address");
    // A Jira address is often pasted from a page: only the site counts.
    const host = provider === "jira" ? new URL(typed).origin : typed;
    const key = provider + ":" + new URL(host).host;
    const saved = await store.load(key);
    const old = saved?.kind === "token" ? null : saved; // an API token has no OAuth app to offer again
    if (!old) console.log(`\nYou need an OAuth app of your own, once:\n${STEPS[provider](host).join("\n")}\n`);
    const clientId = (await p.ask(old ? `Client ID [${old.clientId}]: ` : "Client ID: ")) || old?.clientId;
    if (!clientId) throw new Error("no client ID given");
    let clientSecret;
    if (provider === "jira") {
      const kept = old?.clientId === clientId ? old.clientSecret : null;
      clientSecret = (await p.secret(`Client secret (not shown)${kept ? " [keep]" : ""}: `)) || kept;
      if (!clientSecret) throw new Error("no client secret given");
    }
    const app = { host, clientId, ...(clientSecret ? { clientSecret } : {}) };
    const got = await LOGIN[provider](app, { say: (s) => console.log("\n" + s), open: openBrowser });
    const where = await store.lock(key, () => store.save(key, { provider, ...app, ...got }));
    console.log(`\nConnected to ${host}. ` + (where === "keyring" ? "The login is in your system keyring." : `No system keyring answered, so the login is in ${store.file} (readable only by you).`));
    if (await addSource(provider, host, CONFIG, { store })) console.log(`Added a source to ${CONFIG}.`);
    const data = await refreshFile({ store });
    for (const s of data.sources) console.log(`  ${s.name}: ${s.error ?? s.count + " issues"}`);
  } finally { p.close(); }
}

async function main() {
  const argv = process.argv.slice(2);
  const [command, name] = argv;
  const at = argv.indexOf("--host");
  const store = createStore();
  if (command === "login") return login(name, at >= 0 ? argv[at + 1] : null, store);
  if (command !== "status" && command !== "logout") throw new Error("usage: auth.mjs login <github|gitlab|jira> [--host <address>] | status | logout <source id>");
  const sources = parseConfig(await readConfig(CONFIG));
  if (command === "status") {
    for (const s of sources) {
      const explicit = s.tokenCommand || s.tokenEnv;
      const c = s.invalid || explicit ? null : await store.load(connectionKey(s));
      console.log(`${s.id}: ` + (s.invalid ?? (explicit ? "uses its own token setting" : c ? `connected to ${c.host} with ${c.kind === "token" ? "an API token" : "OAuth"}` : "no stored login")));
    }
    return;
  }
  const s = sources.find((x) => x.id === name && !x.invalid);
  if (!s) throw new Error(`no source "${name ?? ""}" in ${CONFIG}`);
  const key = connectionKey(s);
  await store.lock(key, () => store.remove(key));
  console.log(`Removed the login for ${key} from this computer. To revoke it as well, remove the app's access in your ${NAMES[s.provider]} account settings.`);
}

const isMain = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) {
  try { await main(); }
  catch (e) { console.error("\nError: " + message(e)); process.exitCode = 1; }
  if (process.argv.includes("--pause") && process.stdin.isTTY) {
    const p = prompter();
    await p.ask("\nPress Enter to close. ");
    p.close();
  }
}
