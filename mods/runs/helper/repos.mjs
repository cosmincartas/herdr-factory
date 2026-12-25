// Which local repository an issue belongs to, and a worktree for it.

import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const CONFIG = join(homedir(), ".config/herdr-factory/factory.json");

export function exec(cmd, args, { cwd, timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 8 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) =>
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

/** The branch new work starts from: the remote's default, fetched; else what is checked out. */
async function startPoint(repo) {
  const head = await git(repo, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  if (!head.ok) return { ref: "HEAD", warning: "The remote's default branch isn't known: started from what is checked out." };
  const fetched = await git(repo, ["fetch", "--quiet", "origin", head.out.replace(/^origin\//, "")], 60000);
  return { ref: head.out, warning: fetched.ok ? null : `Couldn't fetch ${head.out}: started from the last fetched state.` };
}

/** A new worktree on a new branch → { path, branch, base, warning, undo() }. */
export async function addWorktree(repo, wanted, root) {
  const from = await startPoint(repo);
  const taken = async (b) => (await git(repo, ["show-ref", "--verify", "--quiet", "refs/heads/" + b])).ok;
  let branch = wanted;
  for (let n = 2; await taken(branch); n++) branch = `${wanted}-${n}`;
  const path = join(root, basename(repo), branch.replace(/[^\w.-]+/g, "-"));
  const r = await git(repo, ["worktree", "add", "--no-track", "-b", branch, path, from.ref], 300000);
  if (!r.ok) throw new Error("git worktree add failed: " + r.err.slice(0, 300));
  const base = (await git(path, ["rev-parse", "HEAD"])).out;
  const undo = async () => { await git(repo, ["worktree", "remove", "--force", path]); await git(repo, ["branch", "-D", branch]); };
  return { path: await realpath(path), branch, base, warning: from.warning, undo };
}

/** "3 files changed, …" since the base, uncommitted changes included; null when the worktree is gone. */
export async function diffStat(path, base) {
  const r = await git(path, ["--no-optional-locks", "diff", "--shortstat", base]);
  return r.ok ? r.out || "no changes yet" : null;
}
