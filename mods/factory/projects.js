// The rules of the Factory's projects: what projects.json may hold, what can be changed in it, what
// is refused, and what is suggested. Pure, tested by node.
//
// A repository here is { key, folder, name, remotes }: the git common dir (one repository, whatever
// the worktree), its main checkout, that folder's name, and [{ name, url }].

/** A project's colors and the fill of each: the sidebar's space marks, strong enough under a letter. */
export const COLORS = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const NONE = { version: 1, projects: [] };

const isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const isText = (x) => typeof x === "string" && x !== "";
const isList = (x) => x === undefined || (Array.isArray(x) && x.every((y) => typeof y === "string"));

/** projects.json's text (null: no file) → { data } or { error }: what is wrong with it. Unknown fields are kept. */
export function parse(text) {
  if (text === null) return { data: NONE };
  let data;
  try { data = JSON.parse(text); } catch (e) { return { error: `it isn't JSON (${e.message})` }; }
  if (!isObject(data)) return { error: "it doesn't hold a list of projects" };
  if (data.version !== 1) return { error: "its version isn't 1: a newer version of the Factory may have written it" };
  if (!Array.isArray(data.projects)) return { error: "it doesn't hold a list of projects" };
  const ids = new Set();
  for (const p of data.projects) {
    if (!isObject(p) || ![p.id, p.name, p.root].every(isText)) return { error: "a project in it lacks an id, a name or a root" };
    if (!isList(p.github) || !isList(p.jira)) return { error: `the issue sources of "${p.name}" aren't lists of names` };
    if (ids.has(p.id)) return { error: `two projects have the id "${p.id}"` };
    ids.add(p.id);
  }
  return { data: { ...data, projects: data.projects.map((p) => ({ ...p, github: p.github ?? [], jira: p.jira ?? [] })) } };
}

export const serialize = (data) => JSON.stringify(data, null, 2) + "\n";

// ---------- git's answers ----------

const base = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/**
 * `git rev-parse --path-format=absolute --show-toplevel --git-common-dir` → { key, folder, name }.
 * A worktree counts as its main checkout. A bare repository has none, so its worktree stands for it.
 */
export function repoFrom(stdout) {
  const [top, common] = stdout.trim().split(/\r?\n/);
  if (!top || !common) return null;
  if (common.endsWith("/.git")) return { key: common, folder: common.slice(0, -5), name: base(common.slice(0, -5)) };
  const bare = common.endsWith("/.bare");
  return { key: common, folder: top, name: bare ? base(common.slice(0, -6)) : base(top) };
}

/** `git remote -v` → [{ name, url }]. A login in a URL is left out: the page shows it. */
export const remotesFrom = (stdout) => stdout.split(/\r?\n/).flatMap((line) => {
  const m = /^([^\t]+)\t(.+) \(fetch\)(?: \[.*\])?$/.exec(line);
  return m ? [{ name: m[1], url: m[2].replace(/^(https?:\/\/)[^/@]*@/i, "$1") }] : [];
});

/** "git@github.com:Owner/Repo.git" → "Owner/Repo"; null for an address that isn't on GitHub. */
export function githubOf(url) {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]*@)?([\w.-]+)(?::\d+)?\/|(?:[\w.-]+@)?([\w.-]+):)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  // ssh.github.com is GitHub over port 443; "github.com-work" is the usual alias for a second account.
  return m && /^(?:(?:ssh\.|www\.)?github\.com|github\.com-.+)$/i.test(m[1] ?? m[2]) ? m[3] : null;
}

/** "owner/repo" at the end of an address, without case and whatever the host; or null. */
const slugOf = (url) => /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1].toLowerCase() ?? null;

/** The remote a repository is known by: origin, else the first. */
export const mainRemote = (remotes) => remotes.find((r) => r.name === "origin") ?? remotes[0] ?? null;

/** The GitHub repository to suggest: origin's when that is on GitHub, else the first remote that is. */
export function mainGithub(remotes) {
  for (const r of [mainRemote(remotes), ...remotes]) if (r && githubOf(r.url)) return githubOf(r.url);
  return null;
}

/** Whether the GitHub repositories of a project and the remotes of its root have nothing in common. */
export const mismatch = (github, remotes) => github.length > 0 && !github.some((g) => remotes.some((r) => slugOf(r.url) === g.toLowerCase()));

// ---------- issue sources ----------

const SOURCES = {
  github: { read: (t) => (/^[\w.-]+\/[\w.-]+$/.test(t) ? t : null), shape: "isn't a GitHub repository: type it as owner/repo." },
  jira: { read: (t) => (/^[A-Z][A-Z0-9_]{1,9}$/.test(t.toUpperCase()) ? t.toUpperCase() : null), shape: "isn't a Jira project key: 2 to 10 letters, digits or _, starting with a letter." },
};

// ---------- changes: each is (data, keyOf) → { data } or { error } ----------

/** The other project that has this repository as its root, or null. `keyOf(root)`: its common dir, if git found one. */
export const taken = (projects, keyOf, repo, exceptId = null) =>
  projects.find((p) => p.id !== exceptId && (keyOf(p.root) ? keyOf(p.root) === repo.key : p.root === repo.folder)) ?? null;

const refusal = (other) => `The project "${other.name}" already has that repository as its root.`;

function nextId(projects, name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
  let id = slug;
  for (let n = 2; projects.some((p) => p.id === id); n++) id = `${slug}-${n}`;
  return id;
}

/** The color that the fewest projects have. */
function nextColor(projects) {
  const used = (color) => projects.filter((p) => p.color === color).length;
  return Object.keys(COLORS).reduce((best, c) => (used(c) < used(best) ? c : best));
}

/** A project's fill: its color, else one that its id picks. */
export function fillOf(project) {
  const all = Object.values(COLORS);
  return COLORS[project.color] ?? all[[...project.id].reduce((n, c) => n + c.codePointAt(0), 0) % all.length];
}

export const add = ({ repo, github, jira }) => (data, keyOf) => {
  const other = taken(data.projects, keyOf, repo);
  if (other) return { error: refusal(other) };
  const id = nextId(data.projects, repo.name);
  const project = { id, name: repo.name, root: repo.folder, color: nextColor(data.projects), github, jira };
  return { data: { ...data, projects: [...data.projects, project] }, id };
};

/** A change to one project: `edit(project)` → { project }, the new one, or { error }. */
const change = (id, edit) => (data, keyOf) => {
  const project = data.projects.find((p) => p.id === id);
  if (!project) return { error: "That project was removed meanwhile." };
  const edited = edit(project, data.projects, keyOf);
  return edited.error ? edited : { data: { ...data, projects: data.projects.map((p) => (p === project ? edited.project : p)) }, id };
};

export const rename = (id, text) => change(id, (p) => (text.trim() ? { project: { ...p, name: text.trim() } } : { error: "A project needs a name." }));

export const setRoot = (id, repo) => change(id, (p, projects, keyOf) => {
  const other = taken(projects, keyOf, repo, id);
  return other ? { error: refusal(other) } : { project: { ...p, root: repo.folder } };
});

/** `kind`: "github" or "jira". */
export const addSource = (id, kind, text) => change(id, (p) => {
  const { read, shape } = SOURCES[kind], typed = text.trim(), name = read(typed);
  if (!name) return { error: typed ? `"${typed}" ${shape}` : "Type a name first." };
  if (p[kind].some((x) => x.toLowerCase() === name.toLowerCase())) return { error: `${name} is already in this project.` };
  return { project: { ...p, [kind]: [...p[kind], name] } };
});

export const removeSource = (id, kind, name) => change(id, (p) => ({ project: { ...p, [kind]: p[kind].filter((x) => x !== name) } }));

export const remove = (id) => (data) => ({ data: { ...data, projects: data.projects.filter((p) => p.id !== id) }, id });

// ---------- suggestions ----------

/**
 * Projects that could be added: [{ repo, github, jira }], by name.
 *   open        the repositories of the open spaces; only those on GitHub are suggested
 *   remembered  [{ key, repo }]: factory.json's repos, the key an owner/repo or a Jira project
 */
export function suggestions(projects, keyOf, open, remembered) {
  const found = new Map();
  const offer = (repo) => {
    if (!found.has(repo.key)) {
      const github = mainGithub(repo.remotes);
      found.set(repo.key, { repo, github: github ? [github] : [], jira: [] });
    }
    return found.get(repo.key);
  };
  for (const repo of open) if (repo && mainGithub(repo.remotes)) offer(repo);
  for (const { key, repo } of remembered) {
    if (!repo) continue;
    const s = offer(repo), jira = key.includes("/") ? null : SOURCES.jira.read(key);
    if (jira && !s.jira.includes(jira)) s.jira.push(jira);
  }
  return [...found.values()].filter((s) => !taken(projects, keyOf, s.repo))
    .sort((a, b) => a.repo.name.localeCompare(b.repo.name) || a.repo.folder.localeCompare(b.repo.folder));
}
