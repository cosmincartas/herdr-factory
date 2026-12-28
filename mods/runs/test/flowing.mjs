// A run with a flow in a temp folder, for judged.test.mjs and check.test.mjs. Real git; no Herdr, hc or agents.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { append } from "../helper/log.mjs";
import { parseRunbook } from "../helper/runbooks.mjs";
import { listRuns, paths, start } from "../helper/runs.mjs";

export const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const STAGES = ["prepare", "scope", "design", "build", "review", "verify", "deliver"];
export const HEADER = `needs: review < build, verify < build, deliver < review + verify
optional: design
retry: build 1
evidence: scope criteria.md, build commit, review reviewer after commit, verify tester after build + check, deliver report.md + clean + current review + current verify`;
export const FLOW = parseRunbook(`---\nname: x\nstages: ${STAGES.join(", ")}\n${HEADER}\n---\n${STAGES.map((s) => `## ${s}\n`).join("\n")}`).flow;
export const ISSUE = { key: "gh:Acme/Shop#7", ref: "Acme/Shop#7", title: "Checkout fails", url: "https://github.com/Acme/Shop/issues/7", status: "Open", type: null, priority: null, labels: [], body: "x" };

export async function world(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "judged-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin"), repo = join(dir, "work", "Shop");
  await mkdir(origin); git(origin, "init", "-q", "-b", "trunk"); git(origin, "commit", "-q", "--allow-empty", "-m", "one");
  await mkdir(join(dir, "work")); git(dir, "clone", "-q", origin, repo);
  const at = paths(join(dir, "state")); await mkdir(at.state);
  await writeFile(at.projectIssues, JSON.stringify({ version: 1, units: [{ id: "u", issues: [ISSUE] }] }));
  const deps = { at, config: join(dir, "factory.json"), gates: join(dir, "gates.json"), trees: join(dir, "trees"), check: async () => [], open: async () => ({ terminal: "t1", space: "sp1" }), alive: async () => true, end: async () => [] };
  return { dir, repo, at, deps };
}

/** A run with the flow above, as if its runbook declared it, and what a test does with one. */
export async function flowing(t, { gates, handedOver } = {}) {
  const w = await world(t);
  if (gates) await writeFile(w.deps.gates, JSON.stringify({ version: 1, gates: { feature: gates } }));
  const run = await start(handedOver ? { goal: "Fix it", runbook: "feature", worktree: w.repo, space: "sp", existing: "keep", onDefault: true }
    : { key: ISSUE.key, runbook: "feature", root: w.repo }, w.deps);
  const dir = join(w.at.runs, run.id), made = join(dir, "run.json");
  await writeFile(made, JSON.stringify({ ...JSON.parse(await readFile(made, "utf8")), flow: FLOW }));
  const { id, worktree } = run;
  const log = () => readFile(join(dir, "events.jsonl"), "utf8").catch(() => "");
  const events = async () => (await log()).trimEnd().split("\n").map((l) => JSON.parse(l));
  const progress = (...args) => execFileSync(join(dir, "progress"), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  /** The command fails with `re`, and writes nothing. */
  const refused = async (re, ...args) => {
    const before = await log();
    assert.throws(() => progress(...args), (e) => { assert.match(e.stderr, re); return true; });
    assert.equal(await log(), before);
  };
  const stage = (name, state = "done", ...more) => progress("stage", name, state, "ok", ...more);
  const file = (name, text = "x\n") => writeFile(join(dir, name), text);
  /** An agent's result, written `after` seconds from now: after every commit and report of the test. */
  const result = async (agent, text = "Fine.\n", after = 60) => {
    await mkdir(join(dir, "agents", agent), { recursive: true });
    const path = join(dir, "agents", agent, "result.md"), when = new Date(Date.now() + after * 1000);
    await writeFile(path, text); await utimes(path, when, when);
    return `agents/${agent}/result.md`;
  };
  let commits = 0;
  const commit = async () => { await writeFile(join(worktree, `f${++commits}`), "x\n"); git(worktree, "add", "."); git(worktree, "commit", "-q", "-m", "f"); return git(worktree, "rev-parse", "HEAD"); };
  /** What the check script will write. */
  const passed = () => append(dir, { type: "check", command: ["npm", "test"], code: 0, commit: git(worktree, "rev-parse", "HEAD"), output: "checks/check-1.log" });
  const listed = async () => (await listRuns(w.at))[0];
  const states = async () => Object.fromEntries((await listed()).stages.map((s) => [s.id, s.state]));
  const ask = (...options) => /Question (q\w+) recorded/.exec(progress("finish", "needs-you", "Go on?", ...options))[1];
  const built = async () => { stage("prepare"); await file("criteria.md"); stage("scope"); progress("stage", "design", "skipped"); await commit(); stage("build"); };
  const reviewed = async () => stage("review", "done", "--result", await result("reviewer-1"));
  const verified = async () => { await passed(); stage("verify", "done", "--result", await result("tester-1")); };
  return { ...w, id, dir, worktree, log, events, progress, refused, stage, file, result, commit, passed, listed, states, ask, built, reviewed, verified };
}
