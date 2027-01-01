// node --test mods/runs/test/install.test.mjs   install.sh in a copy of the checkout, in a throwaway HOME: the build, the links
// (the runbooks skill's among them), and what it does when the build can't be made. npm is a fake, never the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { checkout, source } from "../../../tests/checkout.mjs";

const bash = spawnSync("sh", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();

/** A copy of the checkout, a throwaway HOME, and install.sh run with it: → { repo, home, app, install, run, agents, claude, npm }. */
async function fresh(t, options) {
  const c = await checkout(t, options);
  const home = await realpath(await mkdtemp(join(tmpdir(), "install-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { ...c.env, HOME: home };
  delete env.HERDR_APP_HOME; // it would send Herdr's links outside the throwaway HOME
  const run = (args = [], more = {}) => spawnSync(bash, [join(c.repo, "install.sh"), ...args], { env: { ...env, ...more }, encoding: "utf8" });
  const install = (...args) => { const r = run(args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  return { ...c, home, env, app: join(home, ".config/herdr-app"), run, install, agents: join(home, ".agents/skills/runbooks"), claude: join(home, ".claude/skills/runbooks") };
}

/** Everything under `dir`, links not followed: what a run could have changed. */
async function tree(dir) {
  const names = (await readdir(dir, { recursive: true }).catch(() => [])).sort();
  return Promise.all(names.map(async (name) => {
    const path = join(dir, name), s = await lstat(path);
    return [name, s.isSymbolicLink() ? await readlink(path) : s.isDirectory() ? "dir" : "file", s.mtimeMs, s.ino];
  }));
}
/** Where each link of Herdr's home and the explorer's script leads. */
async function links(w) {
  const at = [["bin", join(w.home, ".local/bin/herdr-explorer")], ...(await readdir(join(w.app, "mods")).catch(() => [])).sort().map((n) => [n, join(w.app, "mods", n)])];
  return Promise.all(at.map(async ([name, path]) => [name, await readlink(path).catch(() => null)]));
}
const modNames = async (w) => (await readdir(join(w.repo, "mods"), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const linkTo = async (w, to) => { // the links of an install that was made before the build: into mods/ (to = "mods") or dist/mods/
  for (const name of await modNames(w)) { await mkdir(join(w.app, "mods"), { recursive: true }); await symlink(join(w.repo, to, name), join(w.app, "mods", name)); }
  await mkdir(join(w.home, ".local/bin"), { recursive: true });
  await symlink(join(w.repo, to === "mods" ? "mods" : "dist/mods", "herdr-explorer/bin/herdr-explorer"), join(w.home, ".local/bin/herdr-explorer"));
};

test("install.sh links the runbooks skill, and a second run changes nothing", async (t) => {
  const w = await fresh(t);
  w.install();
  assert.equal(await readlink(w.agents), join(w.repo, "skills/runbooks"));
  assert.equal(await readlink(w.claude), w.agents);
  assert.equal(await realpath(w.claude), join(w.repo, "skills/runbooks"));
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
  assert.equal(await readlink(w.agents), join(w.repo, "skills/runbooks"));
  assert.equal(await realpath(w.claude), join(w.repo, "skills/runbooks"));
});

test("install: a clean clone installs the packages, builds, and links every mod to dist/; a second run needs neither", async (t) => {
  const w = await fresh(t, { packages: false });
  const said = w.install(), mods = await modNames(w);
  assert.ok(mods.length >= 15 && mods.includes("agent-observatory"));
  assert.equal(w.npm().length, 1);
  assert.match(w.npm()[0], /^ci --ignore-scripts/);
  for (const name of mods) {
    assert.equal(await readlink(join(w.app, "mods", name)), join(w.repo, "dist/mods", name));
    assert.ok(existsSync(join(w.repo, "dist/mods", name, "mod.json")), name + " is built");
    assert.match(said, new RegExp("^linked  mods/" + name + "$", "m"));
  }
  assert.equal(await readlink(join(w.home, ".local/bin/herdr-explorer")), join(w.repo, "dist/mods/herdr-explorer/bin/herdr-explorer"));

  const before = await tree(w.home), dist = await tree(join(w.repo, "dist")), again = w.install();
  assert.deepEqual([await tree(w.home), await tree(join(w.repo, "dist")), w.npm().length], [before, dist, 1]);
  const lines = again.split("\n").filter((l) => /^(ok|linked|replace|moved|built)/.test(l));
  assert.ok(lines.length > mods.length && lines.every((l) => l.startsWith("ok ")), lines.join("\n"));
});

test("install: links into mods/ move to dist/mods/, the explorer's script too", async (t) => {
  const w = await fresh(t);
  await linkTo(w, "mods");
  const said = w.install();
  for (const name of await modNames(w)) assert.equal(await readlink(join(w.app, "mods", name)), join(w.repo, "dist/mods", name));
  assert.equal(await readlink(join(w.home, ".local/bin/herdr-explorer")), join(w.repo, "dist/mods/herdr-explorer/bin/herdr-explorer"));
  assert.match(said, /^linked  bin\/herdr-explorer$/m);
  assert.ok(!existsSync(join(w.app, ".pre-herdr-factory")), "links are replaced, not moved aside");
});

test("install: a build that can't be made ends it with the reason, and every link and file of dist/ stays", async (t) => {
  const w = await fresh(t, { packages: false });
  await linkTo(w, "mods");
  const old = await links(w);
  // Packages that can't be installed.
  const failing = w.run([], { NPM_FAIL: "1" });
  assert.notEqual(failing.status, 0);
  assert.match(failing.stderr, /npm ci failed/);
  assert.deepEqual([await links(w), existsSync(join(w.repo, "dist"))], [old, false]);
  // A source error, with a build that was made before.
  w.install();
  const made = await links(w), dist = await tree(join(w.repo, "dist"));
  await writeFile(join(w.repo, "mods/issues/views/plain.ts"), (await readFile(join(w.repo, "mods/issues/views/plain.ts"), "utf8")) + "\nconst = ;\n");
  // A change that would build, in a mod that sorts before the broken one: none of it is published.
  await writeFile(join(w.repo, "mods/acp-view/main.js"), (await readFile(join(w.repo, "mods/acp-view/main.js"), "utf8")) + "\nglobalThis.x = 1;\n");
  await rm(join(w.app, "mods/runs")); // a link install.sh would make again, were the build good
  const gap = await links(w);
  const broken = w.run();
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /mods\/issues\/views\/plain\.ts/);
  assert.deepEqual(await tree(join(w.repo, "dist")), dist);
  assert.deepEqual(await links(w), gap, "no link is made or moved after a failed build");
  assert.notDeepEqual(gap, made);
});

test("install: the packages are installed with the dev ones, also in a shell with NODE_ENV=production", async (t) => {
  const w = await fresh(t, { packages: false }), r = w.run([], { NODE_ENV: "production" });
  assert.equal(r.status, 0, r.stderr); // the fake npm, like the real one, would leave Rolldown out without --include=dev
  assert.match(w.npm()[0], /^ci .*--include=dev/);
  assert.match(await readFile(join(source, "test.sh"), "utf8"), /package-lock\.json \] \|\| npm ci [^\n]*--include=dev/);
});

test("install: a package folder that is gone is installed again, though npm's record says it is there", async (t) => {
  const w = await fresh(t, { packages: false });
  // A copy of the real folder (the checkout's may be a link): it is the copy that is deleted from.
  await cp(await realpath(join(source, "node_modules")), join(w.repo, "node_modules"), { recursive: true });
  assert.ok((await lstat(join(w.repo, "node_modules"))).isDirectory(), "a folder, no link to the checkout's");
  assert.equal(w.run().status, 0);
  assert.deepEqual(w.npm(), [], "nothing is missing: no npm");
  await rm(join(w.repo, "node_modules/rolldown"), { recursive: true });
  const r = w.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.npm().length, 1);
});

test("install --dry-run changes nothing and needs neither node nor npm, and says what it would do", async (t) => {
  const w = await fresh(t, { packages: false }), spy = join(w.home, "spy"), log = join(w.home, "spy.log");
  await mkdir(spy);
  for (const tool of ["node", "npm"]) await writeFile(join(spy, tool), '#!/bin/sh\necho "' + tool + ' $*" >> "' + log + '"\nexit 1\n', { mode: 0o755 });
  await mkdir(join(w.app, "mods"), { recursive: true });
  await mkdir(join(w.app, "themes"));
  await symlink("/elsewhere", join(w.app, "mods/runs"));
  await writeFile(join(w.app, "themes/saffron-nightfall.json"), "mine");
  const before = await tree(w.home), r = w.run(["--dry-run"], { PATH: spy + ":" + w.env.PATH });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([existsSync(log), existsSync(join(w.repo, "node_modules")), existsSync(join(w.repo, "dist")), await tree(w.home)], [false, false, false, before]);
  assert.match(r.stdout, /^replace mods\/runs$/m);
  assert.match(r.stdout, /^move    themes\/saffron-nightfall\.json$/m);
  assert.match(r.stdout, /^link    mods\/factory$/m);
  assert.match(r.stdout, /^link    bin\/herdr-explorer$/m);
});

test("install: without Node.js, or with one that is too old, it says what to run and links nothing", async (t) => {
  const w = await fresh(t), tools = join(w.home, "tools"), old = join(w.home, "old");
  await mkdir(tools);
  await mkdir(old);
  for (const tool of ["dirname", "date"]) await symlink((await realpath(spawnSync("sh", ["-c", "command -v " + tool], { encoding: "utf8" }).stdout.trim())), join(tools, tool));
  await writeFile(join(old, "node"), '#!/bin/sh\n[ "$1" != -v ] || echo v20.1.0\nexit 1\n', { mode: 0o755 });
  await writeFile(join(old, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const none = w.run([], { PATH: tools }), tooOld = w.run([], { PATH: old + ":" + tools });
  for (const r of [none, tooOld]) {
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Install Node\.js 22\.12 or later with npm, then run \.\/install\.sh in a terminal\.\n$/);
  }
  assert.match(none.stderr, /node or npm isn't on PATH/);
  assert.match(tooOld.stderr, /v20\.1\.0 is too old/);
  assert.deepEqual([existsSync(join(w.home, ".config")), existsSync(join(w.repo, "dist"))], [false, false]);
});

test("install: it waits for a build that is running, and doesn't hold the lock after it", async (t) => {
  const w = await fresh(t), taken = () => spawnSync("flock", ["-n", w.repo, "true"]).status;
  const holder = spawn("flock", [w.repo, "sleep", "1"]), closed = new Promise((end) => holder.on("close", end));
  await sleep(200);
  assert.equal(taken(), 1, "the holder has the lock");
  const done = new Promise((end) => execFile(bash, [join(w.repo, "install.sh")], { env: w.env }, (e, stdout, stderr) => end({ code: e ? e.code : 0, stderr })));
  let finished = false;
  done.then(() => { finished = true; });
  await sleep(500);
  assert.equal(finished, false, "install.sh waits");
  const r = await done;
  assert.equal(r.code, 0, r.stderr);
  await closed;
  assert.equal(taken(), 0, "install.sh left no lock behind");
});
