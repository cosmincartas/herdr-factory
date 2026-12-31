// A Factory project's issues, for `issues.mjs --projects <projects.json>`: every repository and Jira
// key the projects name, each read once, in one file of its own. A source of connectors.json lends
// only its login and limit here, never its filters. Also one issue's comments, for `--comments`.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createStore } from "./auth/store.mjs";
import { DEFAULT_LIMIT, baseUrl, getJson } from "./connectors/shared.mjs";
import { CONFIG, CONNECTORS, connectionKey, explain, freeId, parseConfig, readConfig, signIn, writeWhole } from "./issues.mjs";

export const PROJECT_STATE = join(homedir(), ".local/state/herdr-factory/project-issues.json");

// Checked before a name becomes part of a search or an address.
const NAME = { github: /^[\w.-]+\/[\w.-]+$/, jira: /^[A-Z][A-Z0-9_]{1,9}$/ };
const WHAT = { github: "a GitHub repository name", jira: "a Jira project key" };
// Factory stops the helper after 180 s: what has arrived by now is written while there is time.
const BUDGET_MS = 140e3;

async function readProjects(path) {
  let data;
  try { data = JSON.parse(await readFile(path, "utf8")); }
  catch (e) {
    if (e.code === "ENOENT") return [];
    throw new Error(`couldn't read ${path}: ${e.message}`);
  }
  const names = (x) => x === undefined || (Array.isArray(x) && x.every((y) => typeof y === "string"));
  if (data?.version !== 1 || !Array.isArray(data.projects) || !data.projects.every((p) => typeof p?.id === "string" && names(p.github) && names(p.jira)))
    throw new Error(`${path} doesn't hold a list of projects`);
  return data.projects.map((p) => ({ id: p.id, github: p.github ?? [], jira: p.jira ?? [] }));
}

const borrow = ({ id, provider, host, site, email, cloudId, tokenCommand, tokenEnv, limit }) =>
  ({ id, provider, host, site, email, cloudId, tokenCommand, tokenEnv, limit });

/**
 * The github.com source that names the repository, else one without filters, else any; without one, gh's
 * login under the id Connect would give it.
 */
function githubSource(sources, repo) {
  const mine = sources.filter((s) => !s.invalid && s.provider === "github" && CONNECTORS.github.host(s).replace(/:\d+$/, "") === "github.com");
  return mine.find((s) => s.repos?.some((r) => r.toLowerCase() === repo)) ?? mine.find((s) => !s.repos?.length && !s.query) ?? mine[0]
    ?? { id: freeId(sources, "github", "https://github.com"), provider: "github", limit: DEFAULT_LIMIT };
}

/** The first valid source of each Jira site. */
function jiraSites(sources) {
  const all = sources.filter((s) => !s.invalid && s.provider === "jira");
  return all.filter((s, i) => all.findIndex((x) => connectionKey(x) === connectionKey(s)) === i);
}

/** Every unit once, and per project the units that answer each of its names (one per Jira site). */
function plan(projects, sources) {
  const units = new Map(), sites = jiraSites(sources);
  const add = (provider, name, source, error = null) => {
    const id = provider + ":" + (source ? CONNECTORS[provider].host(source) : "") + "/" + name;
    const host = source && (provider === "github" ? "https://github.com" : baseUrl(source.site, "site"));
    if (!units.has(id)) units.set(id, { id, provider, name, source, host, error });
    return id;
  };
  const ask = (provider, name) => {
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

const record = ({ id, provider, name, source, host }, rest) => ({
  id, provider, name, source: source?.id ?? null, host: host ?? null, limit: source?.limit ?? null,
  fetched: null, truncated: false, error: null, issues: [], ...rest,
});

/** Jira answers nothing, or 400, for a project the login can't see: that must not read as "no issues". */
async function search(connector, source, name, login) {
  if (source.provider !== "jira") return connector.list(source, login);
  let found, refused;
  try { found = await connector.list(source, login); }
  catch (e) {
    if (e?.status !== 400) throw e;
    refused = e;
  }
  if (!found?.issues.length && !(await connector.hasProject(source, name, login)))
    throw Object.assign(new Error("not found, or this login can't see it"), { kind: "missing" });
  if (refused) throw refused;
  return found;
}

/** `kind` says what the person can do: only "login" is solved by connecting again. */
function failure(e, source, token) {
  let kind = e?.kind ?? "other", text = explain(e);
  if (e?.status === 422 && source.provider === "github") [kind, text] = ["missing", "not found, or this login can't read it"];
  else if (e?.status === 401) {
    // A new OAuth login would not be used: the source's own token setting wins.
    if (source.tokenCommand || source.tokenEnv) text = "Login rejected (401): check the token setting in connectors.json";
    else kind = "login";
  }
  if (token) text = text.split(token).join("…"); // a bad header's error quotes it
  return { kind, text };
}

/** The run's time: `over` rejects when it is up, and from then on `check` refuses to start anything. */
function deadline(ms) {
  const late = () => new Error("the tracker didn't answer in time");
  let up = false, timer;
  const over = new Promise((_, reject) => { timer = setTimeout(() => { up = true; reject(late()); }, ms); });
  over.catch(() => {});
  return { over, check: () => { if (up) throw late(); }, stop: () => clearTimeout(timer) };
}

async function fetchUnit(unit, { connectors, get, signedIn, identity, time }) {
  const { source, name } = unit;
  if (!source) return record(unit, { error: unit.error });
  let token;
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
function once(make) {
  const made = new Map();
  return (source, ...rest) => made.get(source.id) ?? made.set(source.id, make(source, ...rest)).get(source.id);
}

async function fetchProjects({ projects, config = CONFIG, store = createStore(), get = getJson, connectors = CONNECTORS, budget = BUDGET_MS }) {
  const started = Date.now();
  const list = await readProjects(projects);
  const { units, groups } = plan(list, parseConfig(await readConfig(config)));
  const time = deadline(budget);
  const deps = {
    connectors, time,
    get: async (...request) => { time.check(); return get(...request); }, // also the next page of a given-up unit
    signedIn: once((s) => signIn(s, connectors[s.provider], store)),
    identity: once((s, login) => connectors[s.provider].whoami(s, login).catch(() => null)),
  };
  const queues = new Map(); // one GitHub search at a time per login: it allows 30 a minute
  const fresh = await Promise.all(units.map((u) => {
    if (u.provider !== "github" || !u.source) return fetchUnit(u, deps);
    const next = (queues.get(u.source.id) ?? Promise.resolve()).then(() => fetchUnit(u, deps));
    queues.set(u.source.id, next);
    return next;
  })).finally(time.stop);
  return { started, list, groups, fresh };
}

/** A failed unit keeps its last good issues. A record fetched since this run started is newer: it wins whole. */
function merged(unit, old, started) {
  if (old?.fetched > started) return old;
  if (!unit.error || !old?.fetched) return unit;
  return { ...unit, fetched: old.fetched, truncated: !!old.truncated, issues: old.issues ?? [] };
}

/** The file's content: this run's units over the `previous` file's. */
function assemble({ started, list, groups, fresh }, previous) {
  const old = new Map((previous?.version === 1 ? previous.units ?? [] : []).map((u) => [u.id, u]));
  const units = new Map(fresh.map((u) => [u.id, merged(u, old.get(u.id), started)]));
  // A Jira site that never had the key is left out, unless no site has it: then one says so.
  const never = (id) => units.get(id).error?.kind === "missing" && !units.get(id).fetched;
  const shown = (group) => {
    const there = group.filter((id) => !never(id));
    return there.length ? there : group.slice(0, 1);
  };
  const projects = list.map((p, i) => ({ ...p, units: [...new Set(groups[i].flatMap(shown))] }));
  return { version: 1, generated: Date.now(), projects, units: [...new Set(projects.flatMap((p) => p.units))].map((id) => units.get(id)) };
}

/**
 * One issue's newest comments, with the login that the fetch uses for its `unit`. Nothing is written:
 * other people wrote them.
 */
export async function issueComments({ projects, unit: id, ref, config = CONFIG, store = createStore(), get = getJson, connectors = CONNECTORS }) {
  const { units } = plan(await readProjects(projects), parseConfig(await readConfig(config)));
  const unit = units.find((u) => u.id === id);
  if (!unit) throw new Error("no project has this issue source anymore: refresh the list");
  if (unit.error) throw new Error(unit.error.text);
  let token;
  try {
    const connector = connectors[unit.provider];
    const login = await signIn(unit.source, connector, store);
    token = login.token;
    return await connector.comments(unit.source, ref, { ...login, get });
  } catch (e) { throw new Error(failure(e, unit.source, token).text); }
}

/** What --print shows: this run alone. */
export const projectIssues = async (options) => assemble(await fetchProjects(options), null);

/** Reads every project's sources and replaces the file. */
export async function refreshProjects({ out = PROJECT_STATE, store = createStore(), ...options }) {
  const run = await fetchProjects({ ...options, store });
  // The last file is read only now, and under a lock: a slow run must not put back older issues.
  return store.lock("project-issues", async () => {
    const data = assemble(run, await readFile(out, "utf8").then(JSON.parse).catch(() => null));
    await writeWhole(out, data);
    return data;
  });
}
