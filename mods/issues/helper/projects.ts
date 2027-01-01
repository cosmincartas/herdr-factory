// A Factory project's issues, for `issues.mjs --projects <projects.json>`: every repository and Jira
// key the projects name, each read once, in one file of its own. A source of connectors.json lends
// only its login and limit here, never its filters. Also one issue's comments, for `--comments`.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createStore } from "./auth/store.ts";
import type { Store } from "./auth/store.ts";
import { DEFAULT_LIMIT, baseUrl, fields, getJson, isObject, list, required } from "./connectors/shared.ts";
import type { Asks, Connector, Fields, Listed, Login, Source } from "./connectors/shared.ts";
import { CONFIG, CONNECTORS, connectionKey, explain, freeId, parseConfig, readConfig, signIn, valid, writeWhole } from "./issues.ts";
import type { Configured, Connectors, Valid } from "./issues.ts";
import type { Comments, ProjectIssues, Unit, UnitError } from "../../../shared/issues/contract.ts";

type Provider = Unit["provider"];
type Project = { id: string; github: string[]; jira: string[] };
/** A unit of this run, with the source that answers it: none where it has an `error` already. */
type Planned = { id: string; provider: Provider; name: string; source: Source | null; host: string | null; error: UnitError | null };
type Run = { started: number; list: Project[]; groups: string[][][]; fresh: Unit[] };
type Options = { projects: string; config?: string; store?: Store; get?: typeof getJson; connectors?: Connectors; budget?: number };

export const PROJECT_STATE = join(homedir(), ".local/state/herdr-factory/project-issues.json");

// Checked before a name becomes part of a search or an address.
const NAME: Record<Provider, RegExp> = { github: /^[\w.-]+\/[\w.-]+$/, jira: /^[A-Z][A-Z0-9_]{1,9}$/ };
const WHAT: Record<Provider, string> = { github: "a GitHub repository name", jira: "a Jira project key" };
// Factory stops the helper after 180 s: what has arrived by now is written while there is time.
const BUDGET_MS = 140e3;

const names = (x: unknown): x is string[] | undefined => x === undefined || (Array.isArray(x) && x.every((y: unknown) => typeof y === "string"));
const isProject = (p: unknown): p is { id: string; github?: string[]; jira?: string[] } =>
  isObject(p) && typeof p.id === "string" && names(p.github) && names(p.jira);

async function readProjects(path: string): Promise<Project[]> {
  let data: unknown;
  try { data = JSON.parse(await readFile(path, "utf8")); }
  catch (e) {
    if (fields(e).code === "ENOENT") return [];
    throw new Error(`couldn't read ${path}: ${fields(e).message}`);
  }
  const { version, projects } = fields(data);
  if (version !== 1 || !Array.isArray(projects) || !projects.every(isProject))
    throw new Error(`${path} doesn't hold a list of projects`);
  return projects.map((p) => ({ id: p.id, github: p.github ?? [], jira: p.jira ?? [] }));
}

const borrow = ({ id, provider, host, site, email, cloudId, tokenCommand, tokenEnv, limit }: Source): Source =>
  ({ id, provider, host, site, email, cloudId, tokenCommand, tokenEnv, limit });

/**
 * The github.com source that names the repository, else one without filters, else any; without one, gh's
 * login under the id Connect would give it.
 */
function githubSource(sources: Configured[], repo: string): Source {
  const mine = sources.filter(valid).filter((s) => s.provider === "github" && CONNECTORS.github.host(s).replace(/:\d+$/, "") === "github.com");
  return mine.find((s) => s.repos?.some((r) => r.toLowerCase() === repo)) ?? mine.find((s) => !s.repos?.length && !s.query) ?? mine[0]
    ?? { id: freeId(sources, "github", "https://github.com"), provider: "github", limit: DEFAULT_LIMIT };
}

/** The first valid source of each Jira site. */
function jiraSites(sources: Configured[]): Valid[] {
  const all = sources.filter(valid).filter((s) => s.provider === "jira");
  return all.filter((s, i) => all.findIndex((x) => connectionKey(x) === connectionKey(s)) === i);
}

/** Every unit once, and per project the units that answer each of its names (one per Jira site). */
function plan(projects: Project[], sources: Configured[]) {
  const units = new Map<string, Planned>(), sites = jiraSites(sources);
  const add = (provider: Provider, name: string, source: Source | null, error: UnitError | null = null) => {
    const id = provider + ":" + (source ? CONNECTORS[provider].host(source) : "") + "/" + name;
    const host = source && (provider === "github" ? "https://github.com" : baseUrl(source.site, "site"));
    if (!units.has(id)) units.set(id, { id, provider, name, source, host, error });
    return id;
  };
  const ask = (provider: Provider, name: string) => {
    if (!NAME[provider].test(name)) return [add(provider, name, null, { kind: "invalid", text: `"${name}" isn't ${WHAT[provider]}` })];
    if (provider === "github") {
      const repo = name.toLowerCase();
      return [add(provider, repo, { ...borrow(githubSource(sources, repo)), repos: [repo] })];
    }
    if (!sites.length) return [add(provider, name, null, { kind: "login", text: "Jira isn't connected" })];
    const jql = `project = "${name}" AND statusCategory != Done ORDER BY updated DESC`; // quoted: "IN" is a key, too
    return sites.map((s) => add(provider, name, { ...borrow(s), jql }));
  };
  const groups = projects.map((p) => [...p.github.map((n) => ask("github", n)), ...p.jira.map((n) => ask("jira", n))]);
  return { units: [...units.values()], groups };
}

const record = ({ id, provider, name, source, host }: Planned, rest: Partial<Unit>): Unit => ({
  id, provider, name, source: source?.id ?? null, host: host ?? null, limit: source?.limit ?? null,
  fetched: null, truncated: false, error: null, issues: [], ...rest,
});

/** Jira answers nothing, or 400, for a project the login can't see: that must not read as "no issues". */
async function search(connector: Connector, source: Source, name: string, login: Asks & { me?: string | null }): Promise<Listed> {
  if (!connector.hasProject) return connector.list(source, login);
  let found: Listed | undefined, refused: unknown;
  try { found = await connector.list(source, login); }
  catch (e) {
    if (fields(e).status !== 400) throw e;
    refused = e;
  }
  if (!found?.issues.length && !(await connector.hasProject(source, name, login)))
    throw Object.assign(new Error("not found, or this login can't see it"), { kind: "missing" });
  if (refused || !found) throw refused;
  return found;
}

const KINDS: UnitError["kind"][] = ["invalid", "login", "missing", "other"];

/** `kind` says what the person can do: only "login" is solved by connecting again. */
function failure(e: unknown, source: Source, token: string | undefined): UnitError {
  const { status, kind: said } = fields(e);
  let kind = KINDS.find((k) => k === said) ?? "other", text = explain(e);
  if (status === 422 && source.provider === "github") [kind, text] = ["missing", "not found, or this login can't read it"];
  else if (status === 401) {
    // A new OAuth login would not be used: the source's own token setting wins.
    if (source.tokenCommand || source.tokenEnv) text = "Login rejected (401): check the token setting in connectors.json";
    else kind = "login";
  }
  if (token) text = text.split(token).join("…"); // a bad header's error quotes it
  return { kind, text };
}

/** The run's time: `over` rejects when it is up, and from then on `check` refuses to start anything. */
function deadline(ms: number) {
  const late = () => new Error("the tracker didn't answer in time");
  let up = false, timer: NodeJS.Timeout | undefined;
  const over = new Promise<never>((_, reject) => { timer = setTimeout(() => { up = true; reject(late()); }, ms); });
  over.catch(() => {});
  return { over, check: () => { if (up) throw late(); }, stop: () => clearTimeout(timer) };
}

type Deps = {
  connectors: Connectors; time: ReturnType<typeof deadline>; get: typeof getJson;
  signedIn: (source: Source) => Promise<Login>;
  identity: (source: Source, login: Asks) => Promise<string | null | undefined>;
};

async function fetchUnit(unit: Planned, { connectors, get, signedIn, identity, time }: Deps): Promise<Unit> {
  const { source, name } = unit;
  if (!source) return record(unit, { error: unit.error });
  let token: string | undefined;
  const read = async () => {
    time.check(); // a queued unit's turn may come too late
    const login = { ...(await signedIn(source)), get };
    token = login.token;
    const me = await identity(source, login);
    return search(connectors[source.provider], source, name, { ...login, me });
  };
  try {
    const { issues, truncated } = await Promise.race([read(), time.over]);
    return record(unit, { fetched: Date.now(), truncated, issues: [...new Map(issues.map((x) => [x.key, x])).values()] });
  } catch (e) {
    return record(unit, { error: failure(e, source, token) });
  }
}

/** make(source, …) once per source id. */
function once<Rest extends unknown[], T>(make: (source: Source, ...rest: Rest) => Promise<T>) {
  const made = new Map<string, Promise<T>>();
  return (source: Source, ...rest: Rest): Promise<T> => {
    const before = made.get(source.id);
    if (before) return before;
    const now = make(source, ...rest);
    made.set(source.id, now);
    return now;
  };
}

async function fetchProjects({ projects, config = CONFIG, store = createStore(), get = getJson, connectors = CONNECTORS, budget = BUDGET_MS }: Options): Promise<Run> {
  const started = Date.now();
  const list = await readProjects(projects);
  const { units, groups } = plan(list, parseConfig(await readConfig(config)));
  const time = deadline(budget);
  const deps: Deps = {
    connectors, time,
    get: async (...request) => { time.check(); return get(...request); }, // also the next page of a given-up unit
    signedIn: once((s: Source) => signIn(s, connectors[s.provider], store)),
    identity: once(async (s: Source, login: Asks) => connectors[s.provider].whoami?.(s, login).catch(() => null)),
  };
  const queues = new Map<string, Promise<Unit>>(); // one GitHub search at a time per login: it allows 30 a minute
  const fresh = await Promise.all(units.map((u) => {
    if (u.provider !== "github" || !u.source) return fetchUnit(u, deps);
    const next = (queues.get(u.source.id) ?? Promise.resolve()).then(() => fetchUnit(u, deps));
    queues.set(u.source.id, next);
    return next;
  })).finally(time.stop);
  return { started, list, groups, fresh };
}

/**
 * A unit of the file before that has something to keep. An older version can have written it, so only what is
 * read here is looked for.
 */
const kept = (u: Fields): u is Unit => typeof u.id === "string" && !!u.fetched;

/** A failed unit keeps its last good issues. A record fetched since this run started is newer: it wins whole. */
function merged(unit: Unit, old: Unit | undefined, started: number): Unit {
  if (old && (old.fetched ?? 0) > started) return old;
  if (!unit.error || !old?.fetched) return unit;
  return { ...unit, fetched: old.fetched, truncated: !!old.truncated, issues: old.issues ?? [] };
}

/** The file's content: this run's units over the `previous` file's. */
function assemble({ started, list: projectList, groups, fresh }: Run, previous: unknown): ProjectIssues {
  const { version, units: before } = fields(previous);
  const old = new Map(list(version === 1 ? before ?? [] : []).map(required).filter(kept).map((u) => [u.id, u]));
  const units = new Map(fresh.map((u) => [u.id, merged(u, old.get(u.id), started)]));
  // A Jira site that never had the key is left out, unless no site has it: then one says so.
  const never = (id: string) => units.get(id)?.error?.kind === "missing" && !units.get(id)?.fetched;
  const shown = (group: string[]) => {
    const there = group.filter((id) => !never(id));
    return there.length ? there : group.slice(0, 1);
  };
  const projects = projectList.map((p, i) => ({ ...p, units: [...new Set(groups[i].flatMap(shown))] }));
  return { version: 1, generated: Date.now(), projects, units: [...new Set(projects.flatMap((p) => p.units))].flatMap((id) => units.get(id) ?? []) };
}

/**
 * One issue's newest comments, with the login that the fetch uses for its `unit`. Nothing is written:
 * other people wrote them.
 */
export async function issueComments({ projects, unit: id, ref, config = CONFIG, store = createStore(), get = getJson, connectors = CONNECTORS }:
  Options & { unit: string; ref: string }): Promise<Comments> {
  const { units } = plan(await readProjects(projects), parseConfig(await readConfig(config)));
  const unit = units.find((u) => u.id === id);
  if (!unit) throw new Error("no project has this issue source anymore: refresh the list");
  const { source } = unit;
  if (!source) throw new Error(unit.error?.text);
  let token: string | undefined;
  try {
    const connector = connectors[unit.provider];
    const login = await signIn(source, connector, store);
    token = login.token;
    return await connector.comments(source, ref, { ...login, get });
  } catch (e) { throw new Error(failure(e, source, token).text); }
}

/** What --print shows: this run alone. */
export const projectIssues = async (options: Options) => assemble(await fetchProjects(options), null);

/** Reads every project's sources and replaces the file. */
export async function refreshProjects({ out = PROJECT_STATE, store = createStore(), ...options }: Options & { out?: string }) {
  const run = await fetchProjects({ ...options, store });
  // The last file is read only now, and under a lock: a slow run must not put back older issues.
  return store.lock("project-issues", async () => {
    const data = assemble(run, await readFile(out, "utf8").then((body): unknown => JSON.parse(body)).catch(() => null));
    await writeWhole(out, data);
    return data;
  });
}