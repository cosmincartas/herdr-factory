// The rules of the Factory's projects: what projects.json may hold, what can be changed in it and what
// is refused. Pure, tested by node.
//
// A repository here is { key, folder, name, remotes }: the git common dir (one repository, whatever
// the worktree), its main checkout, that folder's name, and [{ name, url }].

export type Remote = { name: string; url: string };
export type Repo = { key: string; folder: string; name: string };
export type Repository = Repo & { remotes: Remote[] };
/** A project as projects.json has it, with its fields that aren't known here. `color` is whatever the file says. */
export type Project = {
  id: string; name: string; root: string; github: string[]; jira: string[]; color?: unknown;
  /** Not in the file: data/store.ts sets it on a project of another machine. */
  machine?: string | null;
};
export type Data = { version: 1; projects: Project[] };
/** What a change gives: the new file's content and the project's id, or why it is refused. */
export type Change = { data: Data; id?: string; error?: undefined } | { error: string; data?: undefined; id?: undefined };
/** A folder's repository key, if git found one. */
type KeyOf = (root: string) => string | null | undefined;
type Op = (data: Data, keyOf: KeyOf) => Change;

/** A project's colors and the fill of each: the sidebar's space marks, strong enough under a letter. */
export const COLORS: Record<string, `#${string}`> = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const NONE: Data = { version: 1, projects: [] };

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const isText = (x: unknown): x is string => typeof x === "string" && x !== "";
const isList = (x: unknown): x is string[] | undefined => x === undefined || (Array.isArray(x) && x.every((y) => typeof y === "string"));

/** projects.json's text (null: no file) → { data } or { error }: what is wrong with it. Unknown fields are kept. */
export function parse(text: string | null): { data: Data; error?: undefined } | { error: string; data?: undefined } {
  if (text === null) return { data: NONE };
  let data: unknown;
  try { data = JSON.parse(text); } catch (e) { return { error: `it isn't JSON (${e instanceof Error ? e.message : e})` }; }
  if (!isObject(data)) return { error: "it doesn't hold a list of projects" };
  if (data.version !== 1) return { error: "its version isn't 1: a newer version of the Factory may have written it" };
  if (!Array.isArray(data.projects)) return { error: "it doesn't hold a list of projects" };
  const ids = new Set<string>(), projects: Project[] = [];
  const listed: unknown[] = data.projects;
  for (const p of listed) {
    const lacks = { error: "a project in it lacks an id, a name or a root" };
    if (!isObject(p)) return lacks;
    const { id, name, root, github, jira } = p;
    if (!isText(id) || !isText(name) || !isText(root)) return lacks;
    if (!isList(github) || !isList(jira)) return { error: `the issue sources of "${name}" aren't lists of names` };
    if (ids.has(id)) return { error: `two projects have the id "${id}"` };
    ids.add(id);
    projects.push({ ...p, id, name, root, github: github ?? [], jira: jira ?? [] });
  }
  return { data: { ...data, version: 1, projects } };
}

export const serialize = (data: Data) => JSON.stringify(data, null, 2) + "\n";

// ---------- git's answers ----------

const base = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/**
 * `git rev-parse --path-format=absolute --show-toplevel --git-common-dir` → { key, folder, name }.
 * A worktree counts as its main checkout. A bare repository has none, so its worktree stands for it.
 */
export function repoFrom(stdout: string): Repo | null {
  const [top, common] = stdout.trim().split(/\r?\n/);
  if (!top || !common) return null;
  if (common.endsWith("/.git")) return { key: common, folder: common.slice(0, -5), name: base(common.slice(0, -5)) };
  const bare = common.endsWith("/.bare");
  return { key: common, folder: top, name: bare ? base(common.slice(0, -6)) : base(top) };
}

/** `git remote -v` → [{ name, url }]. A login in a URL is left out: the page shows it. */
export const remotesFrom = (stdout: string): Remote[] => stdout.split(/\r?\n/).flatMap((line) => {
  const m = /^([^\t]+)\t(.+) \(fetch\)(?: \[.*\])?$/.exec(line);
  return m ? [{ name: m[1], url: m[2].replace(/^(https?:\/\/)[^/@]*@/i, "$1") }] : [];
});

/** "git@github.com:Owner/Repo.git" → "Owner/Repo"; null for an address that isn't on GitHub. */
export function githubOf(url: string) {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]*@)?([\w.-]+)(?::\d+)?\/|(?:[\w.-]+@)?([\w.-]+):)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  // ssh.github.com is GitHub over port 443; "github.com-work" is the usual alias for a second account.
  return m && /^(?:(?:ssh\.|www\.)?github\.com|github\.com-.+)$/i.test(m[1] ?? m[2]) ? m[3] : null;
}

/** "owner/repo" at the end of an address, without case and whatever the host; or null. */
const slugOf = (url: string) => /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1].toLowerCase() ?? null;

/** The remote a repository is known by: origin, else the first. */
export const mainRemote = (remotes: Remote[]) => remotes.find((r) => r.name === "origin") ?? remotes[0] ?? null;

/** The GitHub repository a new project takes: origin's when that is on GitHub, else the first remote that is. */
export function mainGithub(remotes: Remote[]) {
  for (const r of [mainRemote(remotes), ...remotes]) if (r && githubOf(r.url)) return githubOf(r.url);
  return null;
}

/** Whether the GitHub repositories of a project and the remotes of its root have nothing in common. */
export const mismatch = (github: string[], remotes: Remote[]) => github.length > 0 && !github.some((g) => remotes.some((r) => slugOf(r.url) === g.toLowerCase()));

// ---------- issue sources ----------

export type Source = "github" | "jira";
const SOURCES: Record<Source, { read: (t: string) => string | null; shape: string }> = {
  github: { read: (t) => (/^[\w.-]+\/[\w.-]+$/.test(t) ? t : null), shape: "isn't a GitHub repository: type it as owner/repo." },
  jira: { read: (t) => (/^[A-Z][A-Z0-9_]{1,9}$/.test(t.toUpperCase()) ? t.toUpperCase() : null), shape: "isn't a Jira project key: 2 to 10 letters, digits or _, starting with a letter." },
};

// ---------- changes: each is (data, keyOf) → { data } or { error } ----------

/** The other project that has this repository as its root, or null. `keyOf(root)`: its common dir, if git found one. */
export const taken = (projects: Project[], keyOf: KeyOf, repo: Repo, exceptId: string | null = null) =>
  projects.find((p) => p.id !== exceptId && (keyOf(p.root) ? keyOf(p.root) === repo.key : p.root === repo.folder)) ?? null;

/** Why Add a project refuses a repository that `other` has. */
export const inFactory = (other: Project) => `This repository is already in the Factory, as the project "${other.name}".`;
const refusal = (other: Project) => `The project "${other.name}" already has that repository as its root.`;

function nextId(projects: Project[], name: string) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
  let id = slug;
  for (let n = 2; projects.some((p) => p.id === id); n++) id = `${slug}-${n}`;
  return id;
}

/** The color that the fewest projects have. */
function nextColor(projects: Project[]) {
  const used = (color: string) => projects.filter((p) => p.color === color).length;
  return Object.keys(COLORS).reduce((best, c) => (used(c) < used(best) ? c : best));
}

/** A project's fill: its color, else one that its id picks. */
export function fillOf(project: Pick<Project, "id" | "color">) {
  const all = Object.values(COLORS);
  return COLORS[String(project.color)] ?? all[[...project.id].reduce((n, c) => n + c.codePointAt(0)!, 0) % all.length];
}

export const add = ({ repo, github }: { repo: Repo; github: string[] }): Op => (data, keyOf) => {
  const other = taken(data.projects, keyOf, repo);
  if (other) return { error: inFactory(other) };
  const id = nextId(data.projects, repo.name);
  const project = { id, name: repo.name, root: repo.folder, color: nextColor(data.projects), github, jira: [] };
  return { data: { ...data, projects: [...data.projects, project] }, id };
};

/** A change to one project: `edit(project)` → { project }, the new one, or { error }. */
type Edit = (project: Project, projects: Project[], keyOf: KeyOf) => { project: Project; error?: undefined } | { error: string; project?: undefined };
const change = (id: string, edit: Edit): Op => (data, keyOf) => {
  const project = data.projects.find((p) => p.id === id);
  if (!project) return { error: "That project was removed meanwhile." };
  const edited = edit(project, data.projects, keyOf);
  return edited.error !== undefined ? { error: edited.error } : { data: { ...data, projects: data.projects.map((p) => (p === project ? edited.project : p)) }, id };
};

export const rename = (id: string, text: string) => change(id, (p) => (text.trim() ? { project: { ...p, name: text.trim() } } : { error: "A project needs a name." }));

export const setRoot = (id: string, repo: Repo) => change(id, (p, projects, keyOf) => {
  const other = taken(projects, keyOf, repo, id);
  return other ? { error: refusal(other) } : { project: { ...p, root: repo.folder } };
});

/** `kind`: "github" or "jira". */
export const addSource = (id: string, kind: Source, text: string) => change(id, (p) => {
  const { read, shape } = SOURCES[kind], typed = text.trim(), name = read(typed);
  if (!name) return { error: typed ? `"${typed}" ${shape}` : "Type a name first." };
  if (p[kind].some((x) => x.toLowerCase() === name.toLowerCase())) return { error: `${name} is already in this project.` };
  return { project: { ...p, [kind]: [...p[kind], name] } };
});

export const removeSource = (id: string, kind: Source, name: string) => change(id, (p) => ({ project: { ...p, [kind]: p[kind].filter((x) => x !== name) } }));

export const remove = (id: string) => (data: Data): Change => ({ data: { ...data, projects: data.projects.filter((p) => p.id !== id) }, id });
