// bridge/packages.sh as it runs: a copy in a folder of its own, with a fake `npm` first on PATH.
// The fake writes the package `dep` at the version of the lockfile beside it; no network, no real npm.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const SCRIPT = new URL("../bridge/packages.sh", import.meta.url).pathname;
const until = async (ready) => { for (let i = 0; i < 400; i++) { const x = await ready(); if (x) return x; await new Promise((r) => setTimeout(r, 25)); } assert.fail("nothing came in 10 s"); };

// Its mode is the file "mode": ok, fail (npm's lines for a missing package), or hang (until the file "go" is there).
const NPM = String.raw`#!/bin/sh
echo "$* in $(pwd)" >>"$FAKE/calls"
case "$(cat "$FAKE/mode" 2>/dev/null)" in
  fail) printf 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nope - Not found\nnpm error 404\nnpm error A complete log of this run can be found in: /x/_logs/1.log\n' >&2; exit 1 ;;
  hang) mkdir -p node_modules/half; : >"$FAKE/started"; while [ ! -e "$FAKE/go" ]; do sleep 0.05; done ;;
esac
mkdir -p node_modules/dep
v=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package-lock.json | head -n 1)
printf '{"name":"dep","version":"%s","type":"module","main":"index.js"}' "$v" >node_modules/dep/package.json
printf 'export const v = "%s"; export const late = () => import("./late-%s.js");' "$v" "$v" >node_modules/dep/index.js
printf 'export const v = "%s";' "$v" >"node_modules/dep/late-$v.js"
echo "added 1 package"
`;

const roots = [], kids = new Set();
after(async () => {
  for (const k of kids) try { process.kill(-k.pid, "SIGKILL"); } catch {}
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

// A bridge folder at lockfile version 1. `start` runs the script, in a process group of its own so that a test can kill all of it.
async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "packages-"))), fake = join(root, "fake"), bridge = join(root, "bridge");
  roots.push(root);
  await mkdir(fake);
  await mkdir(bridge);
  await writeFile(join(fake, "npm"), NPM, { mode: 0o755 });
  await copyFile(SCRIPT, join(bridge, "packages.sh"));
  await writeFile(join(bridge, "package.json"), '{"type":"module"}');
  const t = {
    root, fake, bridge, env: { ...process.env, PATH: fake + delimiter + process.env.PATH, FAKE: fake },
    lock: (v) => writeFile(join(bridge, "package-lock.json"), `{"packages":{"node_modules/dep":{"version": "${v}"}}}\n`),
    mode: (m) => writeFile(join(fake, "mode"), m),
    calls: async () => (await readFile(join(fake, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean).length,
    version: async () => JSON.parse(await readFile(join(bridge, "node_modules/dep/package.json"), "utf8").catch(() => "{}")).version ?? null,
    folders: async () => (await readdir(join(bridge, ".packages")).catch(() => [])).filter((n) => /^\d{8}-\d{6}-\d+$/.test(n)),
    link: () => readlink(join(bridge, "node_modules")).catch(() => null),
    start(env = t.env, shell = "sh") {
      const child = spawn(shell, [join(bridge, "packages.sh")], { env, detached: true });
      kids.add(child);
      let stdout = "", stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const done = new Promise((r) => child.on("close", (code) => r({ code, stdout, stderr })));
      return { child, done };
    },
    run: (...a) => t.start(...a).done,
  };
  await t.lock(1);
  return t;
}
// The pid of a process that has ended.
const deadPid = () => spawnSync("true").pid;

test("an update of the lockfile gets its packages at the next start", async () => {
  const t = await setup();
  assert.equal((await t.run()).code, 0);
  assert.equal(await t.version(), "1");
  await t.lock(2);
  assert.equal((await t.run()).code, 0);
  assert.deepEqual([await t.version(), await t.calls()], ["2", 2]);
});

test("with the right packages a start runs no npm, and says nothing", async () => {
  const t = await setup();
  await t.run();
  const again = await t.run();
  assert.deepEqual([again.code, again.stdout, again.stderr, await t.calls()], [0, "", "", 1]);
});

test("with the right packages a start doesn't need npm or node on PATH", async () => {
  const t = await setup();
  await t.run();
  const bin = join(t.root, "bin");
  await mkdir(bin);
  for (const x of ["cmp", "dirname", "ln", "mkdir", "readlink", "rm", "ps", "grep", "sleep"]) await symlink(execFileSync("sh", ["-c", "command -v " + x], { encoding: "utf8" }).trim(), join(bin, x));
  const env = { ...t.env, PATH: bin };
  const shell = execFileSync("sh", ["-c", "command -v sh"], { encoding: "utf8" }).trim();
  assert.deepEqual(await t.run(env, shell).then((r) => [r.code, r.stdout]), [0, ""]);
  await t.lock(2);
  const lacking = await t.run(env, shell);
  assert.equal(lacking.code, 1);
  assert.match(lacking.stderr, /npm isn't on PATH/);
});

test("a node_modules folder of an earlier install, without the stamp, is replaced", async () => {
  const t = await setup();
  await mkdir(join(t.bridge, "node_modules/dep"), { recursive: true });
  await writeFile(join(t.bridge, "node_modules/dep/package.json"), '{"version":"0"}');
  assert.equal((await t.run()).code, 0);
  assert.deepEqual([await t.version(), (await t.link())?.startsWith(".packages/"), await t.folders().then((f) => f.length)], ["1", true, 1]);
});

test("an install that was cut off is repaired at the next start", async () => {
  const t = await setup();
  await t.mode("hang");
  const first = t.start();
  await until(() => readFile(join(t.fake, "started")).catch(() => null));
  process.kill(-first.child.pid, "SIGKILL"); // the script and its npm
  await first.done;
  await t.mode("ok");
  const next = await t.run();
  assert.deepEqual([next.code, await t.version(), await t.folders().then((f) => f.length)], [0, "1", 1]);
});

test("a failed install says why, and leaves the packages that were there", async () => {
  const t = await setup();
  await t.run();
  const before = await t.link();
  await t.lock(2);
  await t.mode("fail");
  const r = await t.run();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /E404 404 Not Found - GET https:\/\/registry\.npmjs\.org\/nope/);
  assert.ok(r.stderr.includes(join(t.bridge, ".packages/npm.log")), r.stderr);
  assert.doesNotMatch(r.stderr, /A complete log/);
  assert.deepEqual([await t.link(), await t.version()], [before, "1"]);
  assert.notEqual(await readFile(join(t.bridge, "package-lock.json"), "utf8"), await readFile(join(t.bridge, "node_modules/.lock-installed"), "utf8"));
  await t.mode("ok");
  assert.deepEqual([(await t.run()).code, await t.version()], [0, "2"]);
});

test("two starts together install once, and both end with the packages", async () => {
  const t = await setup();
  await t.mode("hang");
  const first = t.start();
  await until(() => readFile(join(t.fake, "started")).catch(() => null));
  const second = t.start();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(second.child.exitCode, null, "the second waits");
  await writeFile(join(t.fake, "go"), "");
  const [a, b] = await Promise.all([first.done, second.done]);
  assert.deepEqual([a.code, b.code, await t.calls(), await t.version()], [0, 0, 1, "1"]);
});

test("eight starts on the lock of a process that ended install once", async () => {
  const t = await setup();
  await mkdir(join(t.bridge, ".packages"));
  await symlink("pid-" + deadPid(), join(t.bridge, ".packages/lock"));
  const all = await Promise.all(Array.from({ length: 8 }, () => t.run()));
  assert.deepEqual([all.map((r) => r.code), await t.calls(), await t.version()], [Array(8).fill(0), 1, "1"]);
});

test("a lock whose pid another program has now is not a start that installs", async () => {
  const t = await setup();
  const other = spawn("sleep", ["30"]);
  kids.add(other);
  await mkdir(join(t.bridge, ".packages"));
  await symlink("pid-" + other.pid, join(t.bridge, ".packages/lock"));
  assert.deepEqual([(await t.run()).code, await t.calls()], [0, 1]);
  other.kill();
});

test("a bridge that runs keeps its packages through an update, and the folder goes after it ended", async () => {
  const t = await setup();
  await t.run();
  // Imports dep at its start and again, late, after the update: from the folder it started from.
  await writeFile(join(t.bridge, "user.mjs"), `import { v, late } from "dep";
import { writeFileSync, existsSync } from "node:fs";
writeFileSync(process.argv[2] + "/up", "");
while (!existsSync(process.argv[2] + "/ask")) await new Promise((r) => setTimeout(r, 30));
writeFileSync(process.argv[2] + "/answer", v + " then " + (await late().then((m) => m.v, (e) => e.code)));
`);
  const real = await realpath(join(t.bridge, "node_modules/dep/index.js")); // a bridge's adapter has its folder in its command line
  const user = spawn(process.execPath, [join(t.bridge, "user.mjs"), t.fake, real]);
  kids.add(user);
  const ended = new Promise((r) => user.on("close", r));
  await until(() => readFile(join(t.fake, "up")).catch(() => null));
  await t.lock(2);
  assert.equal((await t.run()).code, 0);
  assert.deepEqual([await t.version(), await t.folders().then((f) => f.length)], ["2", 2]);
  await writeFile(join(t.fake, "ask"), "");
  await ended;
  assert.equal(await readFile(join(t.fake, "answer"), "utf8"), "1 then 1");
  assert.equal((await t.run()).code, 0);
  assert.deepEqual([await t.folders().then((f) => f.length), await t.calls()], [1, 2]);
});
