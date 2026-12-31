// Git for the runs: a worktree for an issue, and what is going on in a checkout.

import { execFile } from "node:child_process";
import { access, lstat, mkdir, readFile, realpath, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isObject } from "./gates.ts";

export const CONFIG = join(homedir(), ".config/herdr-factory/factory.json");

type Ran = { ok: boolean; code: number | string | null; out: string; err: string };
export function exec(cmd: string, args: string[], { cwd, timeout = 30000, env }: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 8 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err ? err.code ?? null : 0, out: String(stdout ?? "").trim(), err: String(stderr || err?.message || "").trim() }));
  });
}
const git = (cwd: string, args: string[], timeout?: number) => exec("git", args, { cwd, timeout });

export async function readJson(path: string, fallback: unknown): Promise<unknown> {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw new Error(`couldn't read ${path}: ${(e as Error).message}`); }
}

/** The main checkout a folder belongs to, or null outside git. */
export async function mainCheckout(folder: string): Promise<string | null> {
  const r = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!r.ok) return null;
  return r.out.endsWith("/.git") ? r.out.slice(0, -5) : r.out;
}

/** Where Herdr puts worktrees (settings.json, as in its own dialog). */
export async function worktreeRoot(appHome = process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app")) {
  const settings = await readJson(join(appHome, "settings.json"), {});
  const worktrees = isObject(settings) ? settings.worktrees : undefined;
  const dir = (isObject(worktrees) ? worktrees.directory : undefined) ?? "~/.herdr/worktrees";
  if (typeof dir !== "string") throw new TypeError("dir.replace is not a function"); // only text is a folder
  return dir.replace(/^~(?=\/|$)/, homedir()).replace(/\/+$/, "");
}

const shortRef = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, "");
const hasRef = async (repo: string, ref: string) => (await git(repo, ["show-ref", "--verify", "--quiet", ref])).ok;

/**
 * The branch a start without `--base` begins at → { ref, name }. The remote's default; unknown, main or master;
 * without those, what is checked out (`checkedOut`; name null on a detached HEAD). Only reads.
 */
export async function defaultStart(repo: string): Promise<Start> {
  const head = await git(repo, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
  for (const ref of [...(head.ok ? [head.out] : []), "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"])
    if (await hasRef(repo, ref)) return { ref, name: shortRef(ref) };
  const out = await git(repo, ["symbolic-ref", "-q", "HEAD"]);
  return { ref: out.ok ? out.out : "HEAD", name: out.ok ? shortRef(out.out) : null, checkedOut: true };
}

/** `name`: null on a detached HEAD, which only `checkedOut` can be. */
type Start = { ref: string; name: string | null; checkedOut?: boolean };

/** A branch by full ref or short name, local first. Tags, commits and a remote's HEAD aren't branches. */
async function findBranch(repo: string, wanted: string): Promise<Start> {
  // A short name can begin with "refs/" too. A full ref that is missing is never taken for a short one.
  for (const ref of /^refs\/(heads|remotes)\//.test(wanted) ? [wanted] : ["refs/heads/" + wanted, "refs/remotes/" + wanted])
    if ((await hasRef(repo, ref)) && !(await git(repo, ["symbolic-ref", "-q", ref])).ok) return { ref, name: shortRef(ref) };
  throw new Error(`There is no branch ${shortRef(wanted)} in this repository: pick another one.`);
}

/** What the one * of a refspec's side stands for in `ref` ("" without a *), or null when `ref` doesn't fit. */
function starred(side: string, ref: string) {
  const [before, after] = side.split("*");
  if (after === undefined) return side === ref ? "" : null;
  return ref.length >= before.length + after.length && ref.startsWith(before) && ref.endsWith(after) ? ref.slice(before.length, ref.length - after.length) : null;
}

/**
 * Where a remote-tracking ref is fetched from → { remote, source }: by the configured refspecs, the most specific
 * one first; when none has it, by its name. Right before anything is written to it, or null: also when every
 * refspec that has it is excluded.
 */
async function trackedFrom(repo: string, ref: string) {
  // A remote's name can have a slash: the longest one that fits is it.
  const remotes = (await git(repo, ["remote"])).out.split("\n").filter(Boolean).sort((a, b) => b.length - a.length);
  const found: { remote: string; source: string; weight: number; excluded: boolean }[] = [];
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
async function startPoint(repo: string, wanted: string | undefined) {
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
export async function listBranches(repo: string) {
  const r = await git(repo, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(refname:lstrip=2)%00%(committerdate:unix)%00%(symref)", "refs/heads", "refs/remotes"]);
  if (!r.ok) return [];
  return r.out.split("\n").map((line) => line.split("\0")).filter(([ref, , , symref]) => ref && !symref)
    .map(([ref, name, at]) => ({ ref, name, kind: ref.startsWith("refs/heads/") ? "local" : "remote", at: Number(at) }));
}

const hasBranch = async (repo: string, branch: string) => (await git(repo, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch])).ok;
/** A path as git will name it, also when its last parts aren't there yet. */
const real = (path: string): Promise<string> => realpath(path).catch(async () => (dirname(path) === path ? path : join(await real(dirname(path)), basename(path))));

/**
 * The first free name from `wanted` and the folder of its worktree, under `trees` → { branch, path }.
 * Taken: the branch exists, or the folder does (git adds no worktree to one with files in it).
 */
export async function freeName(repo: string, wanted: string, trees: string) {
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
export async function addWorktree(repo: string, wanted: string, trees: string, shown: { branch?: string; folder?: string } = {}, start?: string) {
  const from = await startPoint(repo, start);
  const { branch, path } = await freeName(repo, wanted, trees);
  const meanwhile = (name: string) => new Error(`The branch ${name} was taken meanwhile: start again.`);
  if (shown.branch !== undefined && branch !== shown.branch) throw meanwhile(shown.branch);
  if (shown.folder !== undefined && path !== shown.folder) throw new Error(`The folder for the worktree changed meanwhile, it would be ${path} now: start again.`);
  // The branch first: that fails when it exists, so from here on it is this call's to remove.
  const made = await git(repo, ["branch", "--no-track", branch, from.ref]);
  if (!made.ok) throw (await hasBranch(repo, branch)) ? meanwhile(branch) : new Error("git branch failed: " + made.err.slice(0, 300));
  const drop = () => git(repo, ["branch", "-D", branch]);
  // Then the folder, the same way: git would also take an empty one that someone else made meanwhile.
  try {
    await mkdir(dirname(path), { recursive: true });
    await mkdir(path).catch((e: NodeJS.ErrnoException) => { throw e.code === "EEXIST" ? meanwhile(branch) : e; });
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
export const RECORDED_FILES = 200; // what a run's log names

/** `git status --porcelain=v2 -z` → { changed, files: the first few names, conflicted }. */
export function readStatus(out: string, shown = SHOWN_FILES) {
  const names: string[] = [], parts = out.split("\0");
  let conflicted = 0;
  for (let i = 0; i < parts.length; i++) {
    const kind = parts[i][0], fields: Record<string, number> = { 1: 8, 2: 9, u: 10, "?": 1 }, before = fields[kind]; // the fields before the name
    if (!before) continue;
    names.push(parts[i].split(" ").slice(before).join(" "));
    if (kind === "2") i++; // a renamed file's old name follows
    if (kind === "u") conflicted++;
  }
  return { changed: names.length, files: names.slice(0, shown), conflicted };
}

/**
 * The last commit of a checkout and what came after the base → { head, time (s), since, changed, files }.
 * These three calls only read. As any `git status`, the third can run a filter that the person's git settings name.
 * Throws git's words.
 */
export async function commitFacts(path: string, base: string, shown = RECORDED_FILES) {
  await access(path); // without the folder, execFile would blame git for not being there
  const read = async (...args: string[]) => { const r = await git(path, args, 10000); if (!r.ok) throw new Error(r.err.slice(0, 300)); return r.out; };
  const [last, since, status] = await Promise.all([
    read("rev-list", "-1", "--no-commit-header", "--format=%H%x20%ct", "HEAD"), read("rev-list", "--count", `${base}..HEAD`),
    read("--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "-z", "--untracked-files=all"),
  ]);
  const [head, time] = last.split(" "), { changed, files } = readStatus(status, shown);
  return { head, time: Number(time), since: Number(since), changed, files };
}

/** All tracked files with uncommitted changes, by their path from the top. As commitFacts, it only reads. */
export async function trackedChanges(path: string): Promise<string[]> {
  const r = await git(path, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "-z", "--untracked-files=no"], 10000);
  if (!r.ok) throw new Error(r.err.slice(0, 300));
  return readStatus(r.out, Infinity).files;
}

/**
 * The checkout a folder is in, or null outside git:
 *   { top, repo, branch (null: detached), head (null: no commits), isDefault, from, busy, changed, files, conflicted }
 * `from`: where the branch left the default one, or null. Only reads. Throws when git can't tell.
 */
export async function treeState(folder: string) {
  const found = await git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
  if (!found.ok) return null;
  const top = await realpath(found.out), read = (...args: string[]) => git(top, args);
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
  return { top, repo, branch: name, head: head.ok ? head.out : null, isDefault: name !== null && defaults.includes(name), from, busy: marks.find(Boolean) ?? null, ...readStatus(status.out) };
}

/** Why nobody can be let loose on a checkout, or null. Uncommitted files are apart: see `changed`. */
export function treeProblem(tree: Awaited<ReturnType<typeof treeState>>): string | null {
  if (!tree) return "This folder isn't in a git repository.";
  if (tree.busy) return `A ${tree.busy} is going on here: finish or abort it first.`;
  if (tree.conflicted) return "Some files have conflicts: solve them first.";
  if (!tree.head) return "This branch has no commits yet: make the first one.";
  if (!tree.branch) return "No branch is checked out here (detached HEAD): switch to one first.";
  return null;
}

/** "3 files changed, …" since the base, uncommitted changes included; null when the worktree is gone. */
export async function diffStat(path: string, base: string): Promise<string | null> {
  const r = await git(path, ["--no-optional-locks", "diff", "--shortstat", base]);
  return r.ok ? r.out || "no changes yet" : null;
}
