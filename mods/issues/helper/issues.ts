#!/usr/bin/env node
// Issues helper: reads issues from the sources in ~/.config/herdr-factory/connectors.json
// (no dependencies, Node 18+). Read-only: it never changes an issue. Tokens go only to their own
// provider and are never written out.
//
// Usage: node issues.mjs --projects <projects.json> [--print] [--config <file>] [--out <file>]
//        node issues.mjs --comments <ref> --unit <unit id> --projects <projects.json> [--config <file>]
//   --projects  the Factory's projects' issues, in ~/.local/state/herdr-factory/project-issues.json (projects.mjs)
//   --comments  one of those issues' newest comments instead, on stdout only
//   --print     write the JSON to stdout, not to the file

import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connection } from "./auth/oauth.mjs";
import { createStore } from "./auth/store.mjs";
import * as github from "./connectors/github.mjs";
import * as gitlab from "./connectors/gitlab.mjs";
import * as jira from "./connectors/jira.mjs";
import { DEFAULT_LIMIT, getJson, message } from "./connectors/shared.mjs";

export const CONNECTORS = { github, gitlab, jira };
export const NAMES = { github: "GitHub", gitlab: "GitLab", jira: "Jira" };
export const CONFIG = join(homedir(), ".config/herdr-factory/connectors.json");
// Without a config file, gh's login is enough to show something.
const DEFAULT_CONFIG = { sources: [{ id: "github", provider: "github" }] };

/** The stored connection a source uses: one per provider and address. */
export const connectionKey = (s) => s.provider + ":" + CONNECTORS[s.provider].host(s);

/** The config's sources with defaults filled in. A bad source gets `invalid`, so the others still load. */
export function parseConfig(config) {
  if (!Array.isArray(config?.sources)) throw new Error('the config needs a "sources" list');
  const ids = new Set();
  return config.sources.map((raw, i) => {
    const s = { ...raw, id: String(raw?.id ?? raw?.provider ?? "source-" + (i + 1)) };
    s.name = String(s.name ?? (s.id === s.provider ? NAMES[s.provider] ?? s.id : s.id));
    s.limit ??= DEFAULT_LIMIT;
    try {
      if (!Object.hasOwn(CONNECTORS, s.provider)) throw new Error(`unknown provider "${s.provider}": use github, gitlab or jira`);
      if (ids.has(s.id)) throw new Error(`the id "${s.id}" is used twice`);
      if (!Number.isInteger(s.limit) || s.limit < 1 || s.limit > 1000) throw new Error('"limit" must be 1 to 1000');
      if ("token" in s) throw new Error('don\'t put a token in this file: use "tokenCommand" or "tokenEnv"');
      if (s.tokenCommand != null && !(Array.isArray(s.tokenCommand) && s.tokenCommand.length && s.tokenCommand.every((x) => typeof x === "string"))) throw new Error('"tokenCommand" must be a list: ["program", "argument"]');
      CONNECTORS[s.provider].validate(s);
    } catch (e) { s.invalid = message(e); }
    // Kept apart from the source it repeats, so its error can't replace that one's issues.
    if (ids.has(s.id)) s.id += "-" + (i + 1);
    ids.add(s.id);
    return s;
  });
}

export function explain(e) {
  if (e?.status === 401) return "Login rejected (401): connect again or check the token" + (e.message.includes(": ") ? ". " + e.message : "");
  if (e?.status === 429) return "Rate limited (429): try again later";
  return message(e);
}

/** An unused source id: the provider's name, else the address. */
export function freeId(sources, provider, host) {
  const ids = new Set(sources.map((s) => s.id));
  const wanted = ids.has(provider) ? new URL(host).host : provider;
  let id = wanted;
  for (let n = 2; ids.has(id); n++) id = wanted + "-" + n;
  return id;
}

/** What `list` logs in with: the source's own token setting wins, then the stored login, then the provider's usual one. */
export async function signIn(source, connector, store) {
  const saved = source.tokenCommand || source.tokenEnv ? null : await connection(store, connectionKey(source));
  if (!saved) return { token: await connector.token(source) };
  return saved.kind === "token" ? { token: saved.token, email: saved.email, cloudId: saved.cloudId }
    : { oauth: true, token: saved.accessToken, cloudId: saved.cloudId };
}

/** Asks every source at once → [{ name, count, error }]: what a login prints. */
export function collect(sources, { get = getJson, connectors = CONNECTORS, store = createStore() } = {}) {
  return Promise.all(sources.map(async (s) => {
    try {
      if (s.invalid) throw new Error(s.invalid);
      const c = connectors[s.provider];
      const { issues } = await c.list(s, { ...(await signIn(s, c, store)), get });
      return { name: s.name, count: new Set(issues.map((x) => x.key)).size, error: null };
    } catch (e) { return { name: s.name, count: 0, error: explain(e) }; }
  }));
}

export async function readConfig(path) {
  let text;
  try { text = await readFile(path, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return DEFAULT_CONFIG; throw e; }
  try { return JSON.parse(text); }
  catch (e) { throw new Error(`${path} is not valid JSON: ${e.message}`); }
}

export async function writeWhole(out, data) {
  await mkdir(dirname(out), { recursive: true, mode: 0o700 });
  const tmp = out + ".tmp-" + process.pid;
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 }); // private issues: for this user only
    await rename(tmp, out); // a reader never sees half a file
  } catch (e) { await rm(tmp, { force: true }); throw e; }
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, fallback) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
  const config = arg("--config", CONFIG);
  const print = (data) => process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  if (argv.includes("--comments")) {
    const projects = arg("--projects", null), unit = arg("--unit", null);
    if (!projects || !unit) throw new Error("--comments needs --unit and --projects");
    const { issueComments } = await import("./projects.mjs");
    print(await issueComments({ projects, unit, ref: arg("--comments", ""), config }));
  } else {
    const projects = arg("--projects", null);
    if (!projects) throw new Error("--projects needs the path of projects.json");
    const { projectIssues, refreshProjects } = await import("./projects.mjs"); // it imports this file
    if (argv.includes("--print")) print(await projectIssues({ projects, config }));
    else await refreshProjects({ projects, config, out: arg("--out", undefined) });
  }
}

// Run only as a script. Compare real paths: install.sh links the mod into ~/.config/herdr-app.
const isMain = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) main().catch((e) => { process.stderr.write(message(e) + "\n"); process.exitCode = 1; });
