// node --test mods/runs/test/install.test.mjs   install.sh's links for the runbooks skill, in a throwaway HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = await realpath(join(import.meta.dirname, "../../.."));

/** A throwaway HOME, and install.sh run with it: → { home, install, agents, claude }. */
async function fresh(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "install-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home };
  delete env.HERDR_APP_HOME; // it would send Herdr's links outside the throwaway HOME
  const install = () => execFileSync("bash", [join(repo, "install.sh")], { env, encoding: "utf8" });
  return { home, install, agents: join(home, ".agents/skills/runbooks"), claude: join(home, ".claude/skills/runbooks") };
}

/** Everything under `dir`, links not followed: what a run could have changed. */
async function tree(dir) {
  const names = (await readdir(dir, { recursive: true })).sort();
  return Promise.all(names.map(async (name) => {
    const path = join(dir, name), s = await lstat(path);
    return [name, s.isSymbolicLink() ? await readlink(path) : s.isDirectory() ? "dir" : "file", s.mtimeMs, s.ino];
  }));
}

test("install.sh links the runbooks skill, and a second run changes nothing", async (t) => {
  const w = await fresh(t);
  w.install();
  assert.equal(await readlink(w.agents), join(repo, "skills/runbooks"));
  assert.equal(await readlink(w.claude), w.agents);
  assert.equal(await realpath(w.claude), join(repo, "skills/runbooks"));
  assert.match(await readFile(join(w.claude, "SKILL.md"), "utf8"), /^---\nname: runbooks\n/);
  const before = await tree(w.home), said = w.install();
  assert.deepEqual(await tree(w.home), before);
  assert.ok(said.includes("ok      agents/skills/runbooks") && said.includes("ok      claude/skills/runbooks"));
  assert.doesNotMatch(said, /^(linked|moved)/m);
});

test("install.sh moves aside what else is there", async (t) => {
  const w = await fresh(t);
  await mkdir(w.claude, { recursive: true });
  await writeFile(join(w.claude, "SKILL.md"), "mine\n");
  w.install();
  assert.equal(await readlink(w.claude), w.agents);
  const kept = join(w.home, ".config/herdr-app/.pre-herdr-factory");
  const [stamp] = await readdir(kept);
  assert.equal(await readFile(join(kept, stamp, "claude/skills/runbooks/SKILL.md"), "utf8"), "mine\n");
});

test("install.sh makes no link to itself where ~/.claude/skills is ~/.agents/skills", async (t) => {
  const w = await fresh(t);
  await mkdir(join(w.home, ".agents/skills"), { recursive: true });
  await mkdir(join(w.home, ".claude"));
  await symlink(join(w.home, ".agents/skills"), join(w.home, ".claude/skills"));
  w.install();
  w.install();
  assert.equal(await readlink(w.agents), join(repo, "skills/runbooks"));
  assert.equal(await realpath(w.claude), join(repo, "skills/runbooks"));
});
