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
import { connection } from "./auth/oauth.ts";
import { createStore } from "./auth/store.ts";
import type { Store } from "./auth/store.ts";
import * as github from "./connectors/github.ts";
import * as gitlab from "./connectors/gitlab.ts";
import * as jira from "./connectors/jira.ts";
import { DEFAULT_LIMIT, fields, getJson, isObject, message, setting } from "./connectors/shared.ts";
import type { Connector, Fields, Login, Source } from "./connectors/shared.ts";
import type { Comments, ProjectIssues, Provider } from "../../../shared/issues/contract.ts";

export type Valid = Source & { name: string; invalid?: undefined };
/** A source as parseConfig leaves it. One with `invalid`, what is wrong with it, is only named. */
export type Configured = Valid | { id: string; name: string; invalid: string };
export const valid = (s: Configured): s is Valid => !s.invalid;
/** Every provider's connector. Projects only come from GitHub and Jira, which both have comments. */
export type Connectors = Record<Provider, Connector> & Record<"github" | "jira", { comments: NonNullable<Connector["comments"]> }>;

export const CONNECTORS: Connectors = { github, gitlab, jira };
export const NAMES: Record<Provider, string> = { github: "GitHub", gitlab: "GitLab", jira: "Jira" };
/** The names by any word: what names no provider has none. */
const named: Record<string, string> = NAMES;
export const CONFIG = join(homedir(), ".config/herdr-factory/connectors.json");
// Without a config file, gh's login is enough to show something.
const DEFAULT_CONFIG = { sources: [{ id: "github", provider: "github" }] };

/** The stored connection a source uses: one per provider and address. */
export const connectionKey = (s: Source) => s.provider + ":" + CONNECTORS[s.provider].host(s);
const isProvider = (name: string): name is Provider => Object.hasOwn(CONNECTORS, name);

const optional = (x: unknown) => setting(x) ?? undefined;
const texts = (x: unknown) => (Array.isArray(x) ? x.map(String) : undefined);
/** The settings of a source that its connector has taken, as the types that the connectors read. */
const settings = (s: Fields) => ({
  host: optional(s.host), site: optional(s.site), email: optional(s.email), cloudId: optional(s.cloudId), tokenEnv: optional(s.tokenEnv),
  tokenCommand: texts(s.tokenCommand), repos: texts(s.repos), projects: texts(s.projects), query: optional(s.query), jql: optional(s.jql),
  params: isObject(s.params) ? s.params : undefined,
});

/** The config's sources with defaults filled in. A bad source gets `invalid`, so the others still load. */
export function parseConfig(config: unknown): Configured[] {
  const { sources } = fields(config);
  if (!Array.isArray(sources)) throw new Error('the config needs a "sources" list');
  const ids = new Set<string>();
  return sources.map((raw: unknown, i): Configured => {
    const s = fields(raw);
    let id = String(s.id ?? s.provider ?? "source-" + (i + 1));
    const name = String(s.name ?? (id === s.provider ? named[id] ?? id : id));
    // Kept apart from the source it repeats, so its error can't replace that one's issues.
    const taken = () => {
      if (ids.has(id)) id += "-" + (i + 1);
      ids.add(id);
      return id;
    };
    try {
      const provider = String(s.provider), limit = s.limit ?? DEFAULT_LIMIT;
      if (!isProvider(provider)) throw new Error(`unknown provider "${s.provider}": use github, gitlab or jira`);
      if (ids.has(id)) throw new Error(`the id "${id}" is used twice`);
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('"limit" must be 1 to 1000');
      if ("token" in s) throw new Error('don\'t put a token in this file: use "tokenCommand" or "tokenEnv"');
      if (s.tokenCommand != null && !(Array.isArray(s.tokenCommand) && s.tokenCommand.length && s.tokenCommand.every((x: unknown) => typeof x === "string"))) throw new Error('"tokenCommand" must be a list: ["program", "argument"]');
      CONNECTORS[provider].validate(s);
      if (s.invalid) return { id: taken(), name, invalid: String(s.invalid) };
      return { ...settings(s), id: taken(), name, provider, limit };
    } catch (e) { return { id: taken(), name, invalid: message(e) }; }
  });
}

export function explain(e: unknown): string {
  const { status, message: said } = fields(e);
  if (status === 401) return "Login rejected (401): connect again or check the token" + (String(said).includes(": ") ? ". " + said : "");
  if (status === 429) return "Rate limited (429): try again later";
  return message(e);
}

/** An unused source id: the provider's name, else the address. */
export function freeId(sources: { id: string }[], provider: string, host: string): string {
  const ids = new Set(sources.map((s) => s.id));
  const wanted = ids.has(provider) ? new URL(host).host : provider;
  let id = wanted;
  for (let n = 2; ids.has(id); n++) id = wanted + "-" + n;
  return id;
}

/** What `list` logs in with: the source's own token setting wins, then the stored login, then the provider's usual one. */
export async function signIn(source: Source, connector: Pick<Connector, "token">, store: Store): Promise<Login> {
  const saved = source.tokenCommand || source.tokenEnv ? null : await connection(store, connectionKey(source));
  if (!saved) return { token: await connector.token(source) };
  return saved.kind === "token" ? { token: saved.token ?? "", email: saved.email, cloudId: saved.cloudId }
    : { oauth: true, token: saved.accessToken ?? "", cloudId: saved.cloudId };
}

/** Asks every source at once → [{ name, count, error }]: what a login prints. */
export function collect(sources: Configured[],
  { get = getJson, connectors = CONNECTORS, store = createStore() }: { get?: typeof getJson; connectors?: Connectors; store?: Store } = {}) {
  return Promise.all(sources.map(async (s) => {
    try {
      if (!valid(s)) throw new Error(s.invalid);
      const c = connectors[s.provider];
      const { issues } = await c.list(s, { ...(await signIn(s, c, store)), get });
      return { name: s.name, count: new Set(issues.map((x) => x.key)).size, error: null };
    } catch (e) { return { name: s.name, count: 0, error: explain(e) }; }
  }));
}

export async function readConfig(path: string): Promise<unknown> {
  let text: string;
  try { text = await readFile(path, "utf8"); }
  catch (e) { if (fields(e).code === "ENOENT") return DEFAULT_CONFIG; throw e; }
  try { return JSON.parse(text); }
  catch (e) { throw new Error(`${path} is not valid JSON: ${fields(e).message}`); }
}

export async function writeWhole(out: string, data: ProjectIssues) {
  await mkdir(dirname(out), { recursive: true, mode: 0o700 });
  const tmp = out + ".tmp-" + process.pid;
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 }); // private issues: for this user only
    await rename(tmp, out); // a reader never sees half a file
  } catch (e) { await rm(tmp, { force: true }); throw e; }
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = <T extends string | null | undefined>(k: string, fallback: T) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
  const config = arg("--config", CONFIG);
  const print = (data: ProjectIssues | Comments) => process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  if (argv.includes("--comments")) {
    const projects = arg("--projects", null), unit = arg("--unit", null);
    if (!projects || !unit) throw new Error("--comments needs --unit and --projects");
    const { issueComments } = await import("./projects.ts");
    print(await issueComments({ projects, unit, ref: arg("--comments", ""), config }));
  } else {
    const projects = arg("--projects", null);
    if (!projects) throw new Error("--projects needs the path of projects.json");
    const { projectIssues, refreshProjects } = await import("./projects.ts"); // it imports this file
    if (argv.includes("--print")) print(await projectIssues({ projects, config }));
    else await refreshProjects({ projects, config, out: arg("--out", undefined) });
  }
}

// Run only as a script. Compare real paths: install.sh links the mod into ~/.config/herdr-app.
const isMain = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) main().catch((e) => { process.stderr.write(message(e) + "\n"); process.exitCode = 1; });
