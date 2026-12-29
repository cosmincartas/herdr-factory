// node --test mods/runs/test/facts.test.mjs   Real git in temp folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gather, resultFile } from "../helper/facts.mjs";
import { commitFacts } from "../helper/repos.mjs";

const AT = 1700000000; // the time of every commit, in seconds
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
  { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_COMMITTER_DATE: `${AT} +0000` } }).trim();

async function world(t) {
  const top = await realpath(await mkdtemp(join(tmpdir(), "facts-")));
  t.after(() => rm(top, { recursive: true, force: true }));
  const tree = join(top, "tree"), dir = join(top, "run");
  await mkdir(tree); await mkdir(join(dir, "agents"), { recursive: true });
  git(tree, "init", "-q", "-b", "main");
  await writeFile(join(tree, ".gitignore"), "ignored.txt\n"); await writeFile(join(tree, "a.txt"), "a\n");
  git(tree, "add", "."); git(tree, "commit", "-q", "-m", "one");
  const base = git(tree, "rev-parse", "HEAD");
  const flow = { evidence: { scope: [{ kind: "file", file: "criteria.md" }], build: [{ kind: "commit" }], deliver: [{ kind: "file", file: "report.md" }, { kind: "clean" }] } };
  const put = async (name, text = "found\n") => { await mkdir(join(dir, name, ".."), { recursive: true }); await writeFile(join(dir, name), text); };
  return { top, tree, dir, base, put, run: { worktree: tree, base, adopted: false, flow } };
}

test("commitFacts: a base that is HEAD, commits since, and what is uncommitted", async (t) => {
  const w = await world(t);
  assert.deepEqual(await commitFacts(w.tree, w.base), { head: w.base, time: AT, since: 0, changed: 0, files: [] });
  for (const n of [1, 2]) git(w.tree, "commit", "-q", "--allow-empty", "-m", "more " + n);
  await writeFile(join(w.tree, "ignored.txt"), "x");
  const clean = await commitFacts(w.tree, w.base);
  assert.deepEqual([clean.head, clean.since, clean.changed], [git(w.tree, "rev-parse", "HEAD"), 2, 0]);
  await writeFile(join(w.tree, "a.txt"), "changed\n");
  assert.deepEqual((await commitFacts(w.tree, w.base)).files, ["a.txt"]);
  for (let n = 1; n <= 6; n++) await writeFile(join(w.tree, `new ${n}.txt`), "x");
  const dirty = await commitFacts(w.tree, w.base);
  assert.equal(dirty.changed, 7);
  assert.equal(dirty.files.length, 7); // the log names them; a reply and a dialog name fewer
  for (let n = 7; n <= 200; n++) await writeFile(join(w.tree, `new ${n}.txt`), "x");
  const many = await commitFacts(w.tree, w.base);
  assert.deepEqual([many.changed, many.files.length], [201, 200]);
});

test("commitFacts: the file monitor that the repository names isn't started", async (t) => {
  const w = await world(t), mark = join(w.top, "started"), hook = join(w.top, "monitor");
  await writeFile(hook, `#!/bin/sh\ntouch '${mark}'\n`); await chmod(hook, 0o755);
  git(w.tree, "config", "core.fsmonitor", hook);
  await commitFacts(w.tree, w.base);
  assert.equal(existsSync(mark), false);
});

test("resultFile: a filled file of an agent counts, with its role and time", async (t) => {
  const w = await world(t);
  for (const name of ["agents/reviewer-1/result.md", "agents/tester/deep/er.md", "agents/worker-facts/result.md"]) await w.put(name);
  await utimes(join(w.dir, "agents/reviewer-1/result.md"), AT + 5, AT + 5);
  assert.deepEqual(await resultFile(w.dir, "agents/reviewer-1/result.md"), { file: "agents/reviewer-1/result.md", role: "reviewer", mtime: (AT + 5) * 1000, size: 6 });
  assert.equal((await resultFile(w.dir, join(w.dir, "agents/tester/deep/er.md"))).role, "tester");
  assert.equal((await resultFile(w.dir, "agents/worker-facts/result.md")).role, "worker");
});

test("resultFile: what doesn't count, and why", async (t) => {
  const w = await world(t);
  await w.put("agents/scout-1/empty.md", ""); await w.put("agents/scout-1/blank.md", " \n\t\n");
  await w.put("agents/loose.md"); await w.put("report.md"); await w.put("notes/scout-1/result.md");
  for (const name of ["agents/helper-1/result.md", "agents/reviewers/result.md", "agents/Scout-1/result.md"]) await w.put(name);
  await writeFile(join(w.top, "elsewhere.md"), "x"); await symlink(join(w.top, "elsewhere.md"), join(w.dir, "agents/scout-1/out.md"));
  await mkdir(join(w.dir, "agents/scout-1/folder"));
  for (const [given, why] of [
    ["agents/scout-1/empty.md", /is empty/], ["agents/scout-1/blank.md", /is empty/], ["agents/scout-1/none.md", /doesn't exist/],
    ["agents/scout-1/folder", /isn't a file$/], ["agents/loose.md", /isn't a file under agents\/<name>\//], ["report.md", /under agents/],
    ["notes/scout-1/result.md", /under agents/], ["agents/scout-1/out.md", /under agents/], ["../elsewhere.md", /under agents/],
    ["agents/helper-1/result.md", /names no role/], ["agents/reviewers/result.md", /names no role/], ["agents/Scout-1/result.md", /names no role/],
  ]) await assert.rejects(resultFile(w.dir, given), why, given);
});

test("resultFile: agents/ that leads to another run's folder brings nothing in", async (t) => {
  const w = await world(t), other = join(w.top, "other/agents");
  await mkdir(join(other, "reviewer-1"), { recursive: true }); await writeFile(join(other, "reviewer-1/result.md"), "x\n");
  await rm(join(w.dir, "agents"), { recursive: true }); await symlink(other, join(w.dir, "agents"));
  await assert.rejects(resultFile(w.dir, "agents/reviewer-1/result.md"), /isn't a file under agents/);
});

test("resultFile: a link to another agent's file has that agent's role", async (t) => {
  const w = await world(t);
  await w.put("agents/scout-1/result.md"); await mkdir(join(w.dir, "agents/reviewer-1"));
  await symlink("../scout-1/result.md", join(w.dir, "agents/reviewer-1/result.md"));
  const found = await resultFile(w.dir, "agents/reviewer-1/result.md");
  assert.deepEqual([found.file, found.role], ["agents/scout-1/result.md", "scout"]);
});

test("gather: git, the files the flow names and the given results", async (t) => {
  const w = await world(t);
  await w.put("report.md", "Went on without tests, see q1x2y3.\n"); await w.put("criteria.md", "\n");
  await w.put("agents/tester-1/result.md"); await utimes(join(w.dir, "agents/tester-1/result.md"), AT + 1, AT + 1);
  await writeFile(join(w.tree, "untracked.txt"), "x");
  const facts = await gather({ ...w.run, adopted: true }, w.dir, { results: ["agents/tester-1/result.md", "agents/tester-1/none.md"], ids: ["q1x2y3", "q9z9z9"] });
  assert.match(facts.results[1].error, /none\.md doesn't exist/);
  assert.deepEqual({ ...facts, results: [facts.results[0], facts.results[1].file] }, {
    head: w.base, headTime: AT, since: 0, changed: 1, files: ["untracked.txt"], adopted: true,
    docs: { "criteria.md": null, "report.md": { size: 35, mentions: ["q1x2y3"] } },
    results: [{ file: "agents/tester-1/result.md", role: "tester", mtime: (AT + 1) * 1000 }, "agents/tester-1/none.md"], error: null,
  });
});

test("gather: a worktree that is gone is said in words, and the files are still judged", async (t) => {
  const w = await world(t);
  await w.put("criteria.md"); await rm(w.tree, { recursive: true });
  const facts = await gather(w.run, w.dir);
  assert.ok(facts.error.startsWith(`The worktree ${w.tree} can't be read: `), facts.error);
  assert.doesNotMatch(facts.error, /spawn git/);
  assert.deepEqual([facts.head, facts.docs["criteria.md"], facts.docs["report.md"]], [null, { size: 6, mentions: [] }, null]);
});
