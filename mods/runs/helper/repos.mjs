// Which local repository an issue belongs to, and a worktree for it.

import { execFile } from "node:child_process";
import { access, lstat, mkdir, readFile, readdir, realpath, rename, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const CONFIG = join(homedir(), ".config/herdr-factory/factory.json");

export function exec(cmd, args, { cwd, timeout = 30000, env } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 8 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err ? err.code ?? null : 0, out: String(stdout ?? "").trim(), err: String(stderr || err?.message || "").trim() }));
  });
}
const git = (cwd, args, timeout) => exec("git", args, { cwd, timeout });

export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (e) { if (e.code === "ENOENT") return fallback; throw new Error(`couldn't read ${path}: ${e.message}`); }
}

/** What an issue's repository is remembered under: "owner/repo", or a Jira project's key. */
export const projectKey = (issue) => (issue.provider === "jira" ? issue.ref.split("-")[0] : issue.project ?? issue.ref);

/** "git@github.com:Owner/Repo.git" → "owner/repo". */
export const slugOf = (url) => /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url ?? "")?.[1].toLowerCase() ?? null;

/** The main checkout a folder belongs to, or null outside git. */
export async function mainCheckout(folder) {
  const r = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!r.ok) return null;
  return r.out.endsWith("/.git") ? r.out.slice(0, -5) : r.out;
}

/** Checkouts for an issue, best first: the remembered one, then those beside `near` with its remote. */
export async function findRepos(issue, near, config) {
  const key = projectKey(issue), found = [];
  const add = (path) => { if (path && !found.includes(path)) found.push(path); };
  const saved = config.repos?.[key];
  if (saved) add(await mainCheckout(saved.replace(/^~(?=\/)/, homedir())));
  if (issue.provider === "jira") return found; // a Jira project doesn't say which repository
  const mains = (await Promise.all([...new Set(near)].map(mainCheckout))).filter(Boolean);
  const folders = new Set(mains);
  for (const parent of new Set(mains.map(dirname))) {
    for (const d of await readdir(parent, { withFileTypes: true }).catch(() => [])) if (d.isDirectory()) folders.add(join(parent, d.name));
  }
  const matches = (await Promise.all([...folders].map(async (f) => {
    const r = await git(f, ["config", "--get", "remote.origin.url"]);
    return r.ok && slugOf(r.out) === key.toLowerCase() ? mainCheckout(f) : null;
  }))).filter(Boolean);
  const name = key.split("/").pop().toLowerCase();
  for (const m of matches.sort((a, b) => (basename(b).toLowerCase() === name) - (basename(a).toLowerCase() === name) || a.localeCompare(b))) add(m);
  return found;
}

export async function rememberRepo(issue, repo, path = CONFIG) {
  const config = await readJson(path, {});
  if (config.repos?.[projectKey(issue)] === repo) return;
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + ".tmp-" + process.pid;
  await writeFile(tmp, JSON.stringify({ ...config, repos: { ...config.repos, [projectKey(issue)]: repo } }, null, 2) + "\n");
  await rename(tmp, path);
}

/** Where Herdr puts worktrees (settings.json, as in its own dialog). */
export async function worktreeRoot(appHome = process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app")) {
  const dir = (await readJson(join(appHome, "settings.json"), {}))?.worktrees?.directory ?? "~/.herdr/worktrees";
  return dir.replace(/^~(?=\/|$)/, homedir()).replace(/\/+$/, "");
}

const shortRef = (ref) => ref.replace(/^refs\/(heads|remotes)\//, "");
const hasRef = async (repo, ref) => (await git(repo, ["show-ref", "--verify", "--quiet", ref])).ok;

/**
 * The branch a start without `--base` begins at → { ref, name }. The remote's default; unknown, main or master;
 * without those, what is checked out (`checkedOut`; name null on a detached HEAD). Only reads.
 */
export async function defaultStart(repo) {
  const head = await git(repo, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
  for (const ref of [...(head.ok ? [head.out] : []), "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"])
    if (await hasRef(repo, ref)) return { ref, name: shortRef(ref) };
  const out = await git(repo, ["symbolic-ref", "-q", "HEAD"]);
  return { ref: out.ok ? out.out : "HEAD", name: out.ok ? shortRef(out.out) : null, checkedOut: true };
}

/** A branch by full ref or short name, local first. Tags, commits and a remote's HEAD aren't branches. */
async function findBranch(repo, wanted) {
  // A short name can begin with "refs/" too. A full ref that is missing is never taken for a short one.
  for (const ref of /^refs\/(heads|remotes)\//.test(wanted) ? [wanted] : ["refs/heads/" + wanted, "refs/remotes/" + wanted])
    if ((await hasRef(repo, ref)) && !(await git(repo, ["symbolic-ref", "-q", ref])).ok) return { ref, name: shortRef(ref) };
  throw new Error(`There is no branch ${shortRef(wanted)} in this repository: pick another one.`);
}

/** What the one * of a refspec's side stands for in `ref` ("" without a *), or null when `ref` doesn't fit. */
function starred(side, ref) {
  const [before, after] = side.split("*");
  if (after === undefined) return side === ref ? "" : null;
  return ref.length >= before.length + after.length && ref.startsWith(before) && ref.endsWith(after) ? ref.slice(before.length, ref.length - after.length) : null;
}

/**
 * Where a remote-tracking ref is fetched from → { remote, source }: by the configured refspecs, the most specific
 * one first; when none has it, by its name. Right before anything is written to it, or null: also when every
 * refspec that has it is excluded.
 */
async function trackedFrom(repo, ref) {
  // A remote's name can have a slash: the longest one that fits is it.
  const remotes = (await git(repo, ["remote"])).out.split("\n").filter(Boolean).sort((a, b) => b.length - a.length);
  const found = [];
  for (const remote of remotes) {
    const specs = (await git(repo, ["config", "--get-all", `remote.${remote}.fetch`])).out.split("\n");
    const excluded = specs.filter((x) => x.startsWith("^")).map((x) => x.slice(1));
    for (const spec of specs) {
      const [from, to] = spec.replace(/^\+/, "").split(":");
      const part = to ? starred(to, ref) : null;
      if (part === null) continue;
      const source = from.replace("*", () => part); // a function: a name can hold "$$"
      // No ref (an empty *), so this mapping can't have made it.
      if (from.includes("*") && !(await git(repo, ["check-ref-format", source])).ok) continue;
      found.push({ remote, source, weight: to.replace("*", "").length, excluded: excluded.some((x) => starred(x, source) !== null) });
    }
  }
  // Excluded everywhere isn't unmapped: a branch with the same name can be another one.
  if (found.length) return found.filter((x) => !x.excluded).sort((a, b) => b.weight - a.weight)[0] ?? null;
  const name = shortRef(ref), remote = remotes.find((x) => name.startsWith(x + "/"));
  return remote ? { remote, source: "refs/heads/" + name.slice(remote.length + 1) } : null; // in full: a tag can have the same name
}

/** Where a new branch starts: `wanted`, else the default. A remote branch is fetched first. */
async function startPoint(repo, wanted) {
  const from = wanted === undefined ? await defaultStart(repo) : await findBranch(repo, wanted);
  if (from.checkedOut) return { ...from, warning: "The remote's default branch isn't known: started from what is checked out." };
  if (!from.ref.startsWith("refs/remotes/")) return { ...from, warning: null };
  const at = await trackedFrom(repo, from.ref);
  // To the ref by name: a narrowed refspec would leave it as it was. In English, to tell a gone branch from an unreachable remote.
  const fetched = at && (await exec("git", ["fetch", "--quiet", at.remote, `+${at.source}:${from.ref}`], { cwd: repo, timeout: 60000, env: { LC_ALL: "C" } }));
  // Only for a picked branch: the default starts from the last fetched state either way.
  if (wanted !== undefined && fetched && !fetched.ok && fetched.err.includes("couldn't find remote ref " + at.source))
    throw new Error(`The branch ${from.name} is gone at the remote: pick another one.`);
  return { ...from, warning: fetched?.ok ? null : `Couldn't fetch ${from.name}: started from the last fetched state.` };
}

/** Local and remote branches, most recently committed first → [{ ref, name, kind, at }]. No network. */
export async function listBranches(repo) {
  const r = await git(repo, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(refname:lstrip=2)%00%(committerdate:unix)%00%(symref)", "refs/heads", "refs/remotes"]);
  if (!r.ok) return [];
  return r.out.split("\n").map((line) => line.split("\0")).filter(([ref, , , symref]) => ref && !symref)
    .map(([ref, name, at]) => ({ ref, name, kind: ref.startsWith("refs/heads/") ? "local" : "remote", at: Number(at) }));
}

const hasBranch = async (repo, branch) => (await git(repo, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch])).ok;
/** A path as git will name it, also when its last parts aren't there yet. */
const real = (path) => realpath(path).catch(async () => (dirname(path) === path ? path : join(await real(dirname(path)), basename(path))));

/**
 * The first free name from `wanted` and the folder of its worktree, under `trees` → { branch, path }.
 * Taken: the branch exists, or the folder does (git adds no worktree to one with files in it).
 */
export async function freeName(repo, wanted, trees) {
  for (let n = 1; ; n++) {
    const branch = n > 1 ? `${wanted}-${n}` : wanted;
    const path = await real(resolve(repo, trees, basename(repo), branch.replace(/[^\w.-]+/g, "-")));
    if (!(await hasBranch(repo, branch)) && !(await lstat(path).then(() => true, () => false))) return { branch, path };
  }
}

/**
 * A new worktree on a new branch → { path, branch, base, startedFrom, warning, undo() }. `shown`: the only branch
 * and folder it may get. `start`: the branch it starts from, without one the default.
 */
export async function addWorktree(repo, wanted, trees, shown = {}, start) {
  const from = await startPoint(repo, start);
  const { branch, path } = await freeName(repo, wanted, trees);
  const meanwhile = (name) => new Error(`The branch ${name} was taken meanwhile: start again.`);
  if (shown.branch !== undefined && branch !== shown.branch) throw meanwhile(shown.branch);
  if (shown.folder !== undefined && path !== shown.folder) throw new Error(`The folder for the worktree changed meanwhile, it would be ${path} now: start again.`);
  // The branch first: that fails when it exists, so from here on it is this call's to remove.
  const made = await git(repo, ["branch", "--no-track", branch, from.ref]);
  if (!made.ok) throw (await hasBranch(repo, branch)) ? meanwhile(branch) : new Error("git branch failed: " + made.err.slice(0, 300));
  const drop = () => git(repo, ["branch", "-D", branch]);
  // Then the folder, the same way: git would also take an empty one that someone else made meanwhile.
  try {
    await mkdir(dirname(path), { recursive: true });
    await mkdir(path).catch((e) => { throw e.code === "EEXIST" ? meanwhile(branch) : e; });
  } catch (e) { await drop(); throw e; }
  const r = await git(repo, ["worktree", "add", path, branch], 300000);
  if (!r.ok) {
    // A failing hook leaves the worktree, which git removes itself. rmdir takes the reserved folder only while it
    // is empty: what someone else has put there since stays.
    await git(repo, ["worktree", "remove", "--force", path]);
    await rmdir(path).catch(() => {});
    await drop();
    throw new Error("git worktree add failed: " + r.err.slice(0, 300));
  }
  const base = (await git(path, ["rev-parse", "HEAD"])).out;
  const undo = async () => { await git(repo, ["worktree", "remove", "--force", path]); await git(repo, ["branch", "-D", branch]); };
  return { path: await realpath(path), branch, base, startedFrom: from.name, warning: from.warning, undo };
}

// What git keeps in its folder while something isn't finished.
const BUSY = { MERGE_HEAD: "merge", "rebase-merge": "rebase", "rebase-apply": "rebase", CHERRY_PICK_HEAD: "cherry-pick", REVERT_HEAD: "revert" };
const SHOWN_FILES = 5;

/** `git status --porcelain=v2 -z` → { changed, files: the first few names, conflicted }. */
export function readStatus(out) {
  const names = [], parts = out.split("\0");
  let conflicted = 0;
  for (let i = 0; i < parts.length; i++) {
    const kind = parts[i][0], before = { 1: 8, 2: 9, u: 10, "?": 1 }[kind]; // the fields before the name
    if (!before) continue;
    names.push(parts[i].split(" ").slice(before).join(" "));
    if (kind === "2") i++; // a renamed file's old name follows
    if (kind === "u") conflicted++;
  }
  return { changed: names.length, files: names.slice(0, SHOWN_FILES), conflicted };
}

/**
 * The checkout a folder is in, or null outside git:
 *   { top, repo, branch (null: detached), head (null: no commits), isDefault, from, busy, changed, files, conflicted }
 * `from`: where the branch left the default one, or null. Only reads. Throws when git can't tell.
 */
export async function treeState(folder) {
  const found = await git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
  if (!found.ok) return null;
  const top = await realpath(found.out), read = (...args) => git(top, args);
  const [repo, branch, head, remote, status, ...marks] = await Promise.all([
    mainCheckout(top), read("symbolic-ref", "--short", "-q", "HEAD"), read("rev-parse", "--verify", "-q", "HEAD"),
    read("symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"),
    // Neither writes the index nor starts the file monitor that the repository's settings name. Untracked files count whatever its settings say.
    read("--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "-z", "--untracked-files=all"),
    ...Object.entries(BUSY).map(async ([file, what]) => {
      const r = await read("rev-parse", "--path-format=absolute", "--git-path", file);
      if (!r.ok) throw new Error("git couldn't tell what is going on in " + top);
      return access(r.out).then(() => what, () => null);
    }),
  ]);
  if (!repo || !status.ok) throw new Error(`git couldn't tell what is uncommitted in ${top}: ${status.err}`.slice(0, 300));
  const name = branch.ok ? branch.out : null;
  const defaults = remote.ok ? [remote.out.replace(/^origin\//, "")] : ["main", "master"];
  let from = null;
  for (const ref of head.ok ? (remote.ok ? [remote.out] : defaults) : []) {
    const r = await read("merge-base", "HEAD", ref);
    if (r.ok && r.out) { from = r.out; break; }
  }
  return { top, repo, branch: name, head: head.ok ? head.out : null, isDefault: defaults.includes(name), from, busy: marks.find(Boolean) ?? null, ...readStatus(status.out) };
}

/** Why nobody can be let loose on a checkout, or null. Uncommitted files are apart: see `changed`. */
export function treeProblem(tree) {
  if (!tree) return "This folder isn't in a git repository.";
  if (tree.busy) return `A ${tree.busy} is going on here: finish or abort it first.`;
  if (tree.conflicted) return "Some files have conflicts: solve them first.";
  if (!tree.head) return "This branch has no commits yet: make the first one.";
  if (!tree.branch) return "No branch is checked out here (detached HEAD): switch to one first.";
  return null;
}

/** "3 files changed, …" since the base, uncommitted changes included; null when the worktree is gone. */
export async function diffStat(path, base) {
  const r = await git(path, ["--no-optional-locks", "diff", "--shortstat", base]);
  return r.ok ? r.out || "no changes yet" : null;
}
