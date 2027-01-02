// What the runs need from Herdr and the Factory, and the engine doesn't know: the projects' issues, the folder for
// worktrees, and how a terminal is shown.

import { homedir } from "node:os";
import { join } from "node:path";
import { exec, readJson } from "./repos.ts";
import { isObject } from "./gates.ts";
import type { Host, ProjectIssue } from "./engine.ts";
import { paths } from "./state.ts";

const isIssue = (key: string | undefined) => (x: unknown): x is ProjectIssue => isObject(x) && x.key === key;

/** An issue of the Factory's projects, as issues.mjs writes them. */
async function findIssue(key: string | undefined, file: string): Promise<ProjectIssue> {
  const data = await readJson(file, null);
  const units: unknown[] = isObject(data) && Array.isArray(data.units) ? data.units : [];
  const issue = units.flatMap((u): unknown => (isObject(u) ? u.issues ?? [] : [])).find(isIssue(key));
  if (!issue) throw new Error(`issue ${key ?? ""} isn't in the project's issues: refresh the issues`);
  return issue;
}

/** Where Herdr puts worktrees (settings.json, as in its own dialog). */
async function worktreeRoot(appHome = process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app")) {
  const settings = await readJson(join(appHome, "settings.json"), {});
  const worktrees = isObject(settings) ? settings.worktrees : undefined;
  const dir = (isObject(worktrees) ? worktrees.directory : undefined) ?? "~/.herdr/worktrees";
  if (typeof dir !== "string") throw new TypeError("dir.replace is not a function"); // only text is a folder
  return dir.replace(/^~(?=\/|$)/, homedir()).replace(/\/+$/, "");
}

/** Herdr as the engine's host. `run`: what starts a program. */
export const herdr = (at = paths(), run = exec): Host => ({
  issue: (key) => findIssue(key, at.projectIssues),
  trees: () => worktreeRoot(),
  /** Opens a tab of `space`, or without one the worktree as a space. */
  async open({ folder, argv }, { space: existing, focus }) {
    const [command, args] = existing ? ["tab.new", { space: existing, name: "Factory", folder, argv, focus }] : ["space.new", { folder, machine: "", argv, focus }];
    const r = await run("herdr-app", ["do", command, JSON.stringify(args)], { timeout: 60000 });
    let opened: { space?: string; error?: string } = {};
    const isOpened = (x: unknown): x is typeof opened => isObject(x);
    try { const found: unknown = JSON.parse(r.out); if (isOpened(found)) opened = found; } catch {}
    if (!r.ok || opened.error) throw new Error(`Herdr couldn't run ${command}: ${opened.error ?? r.err}`.slice(0, 300));
    return existing ?? opened.space ?? null;
  },
});
