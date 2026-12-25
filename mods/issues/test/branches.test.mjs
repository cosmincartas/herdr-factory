// "Existing branch" of the worktree dialog, with real git in a temp folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutArgs, existingBranches, readRefs } from "../../factory-worktree/branches.js";

test("branches: local ones, and remote ones without a local one; each can be checked out", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "it's a $(x) ü-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const origin = join(dir, "origin"), repo = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", origin); git(origin, "commit", "-q", "--allow-empty", "-m", "one");
  git(origin, "branch", "fix/theirs"); git(dir, "clone", "-q", origin, repo); git(repo, "branch", "mine");
  const all = readRefs(git(repo, "for-each-ref", "--format=%(refname)%09%(refname:short)%09%(committerdate:unix)", "refs/heads", "refs/remotes"));
  const offered = existingBranches([{ ref: "HEAD", kind: "current" }, ...all]);
  assert.deepEqual(offered.map((b) => [b.kind, b.branch]).sort(), [["local", "main"], ["local", "mine"], ["remote", "fix/theirs"]]);
  const mine = offered.find((b) => b.branch === "mine"), theirs = offered.find((b) => b.kind === "remote");
  git(repo, ...checkoutArgs(mine, join(dir, "a"))); git(repo, ...checkoutArgs(theirs, join(dir, "b")));
  assert.equal(git(join(dir, "a"), "branch", "--show-current"), "mine");
  assert.equal(git(join(dir, "b"), "branch", "--show-current"), "fix/theirs");
  assert.equal(git(join(dir, "b"), "rev-parse", "--abbrev-ref", "@{upstream}"), "origin/fix/theirs");
});
