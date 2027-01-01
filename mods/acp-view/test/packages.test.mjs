// bridge/packages.sh as it runs: a copy in a folder of its own, with a fake `npm` first on PATH.
// The fake writes the package `dep` at the version of the lockfile beside it; no network, no real npm.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../bridge/packages.sh", import.meta.url));
const until = async (ready) => { for (let i = 0; i < 400; i++) { const x = await ready(); if (x) return x; await new Promise((r) => setTimeout(r, 25)); } assert.fail("nothing came in 10 s"); };

// Its mode is the file "mode": ok, fail (npm's lines for a missing package), noresvg (succeeds without the package
// the bridge loads first), native / nonative (the package loads a "native part": a package of its own, or not), hang (until the
// file "go" is there), orphan (hangs, then says EOLD and the file "wrote" is there) or newer (says ENEW, then hangs).
const NPM = String.raw`#!/bin/sh
echo "$* in $(pwd)" >>"$FAKE/calls"
case "$(cat "$FAKE/mode" 2>/dev/null)" in
  fail) printf 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nope - Not found\nnpm error 404\nnpm error A complete log of this run can be found in: /x/_logs/1.log\n' >&2; exit 1 ;;
  hang) mkdir -p node_modules/half; : >"$FAKE/started"; while [ ! -e "$FAKE/go" ]; do sleep 0.05; done ;;
  orphan) : >"$FAKE/started"; while [ ! -e "$FAKE/go" ]; do sleep 0.05; done; echo "npm error code EOLD this is the error of the attempt that was cut off, longer than the other" >&2; : >"$FAKE/wrote"; exit 1 ;;
  newer) echo "npm error code ENEW" >&2; : >"$FAKE/started2"; while [ ! -e "$FAKE/go2" ]; do sleep 0.05; done; exit 1 ;;
esac
mkdir -p node_modules/dep
case "$(cat "$FAKE/mode" 2>/dev/null)" in
  noresvg) ;;
  native) mkdir -p node_modules/@resvg/resvg-js node_modules/native-part; printf 'module.exports = {};' >node_modules/native-part/index.js; printf 'module.exports = require("native-part");' >node_modules/@resvg/resvg-js/index.js ;;
  nonative) mkdir -p node_modules/@resvg/resvg-js; printf 'module.exports = require("native-part");' >node_modules/@resvg/resvg-js/index.js ;;
  *) mkdir -p node_modules/@resvg/resvg-js; printf 'module.exports = {};' >node_modules/@resvg/resvg-js/index.js ;;
esac
v=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package-lock.json | head -n 1)
printf '{"name":"dep","version":"%s","type":"module","main":"index.js"}' "$v" >node_modules/dep/package.json
printf 'export const v = "%s"; export const late = () => import("./late-%s.js");' "$v" "$v" >node_modules/dep/index.js
printf 'export const v = "%s";' "$v" >"node_modules/dep/late-$v.js"
echo "added 1 package"
`;

// A node that stops once, when it is to put the link in place (the file "holdnode" is there), and is the real one otherwise.
const NODE = String.raw`#!/bin/sh
case "$2" in *renameSync*) if mv "$FAKE/holdnode" "$FAKE/holding" 2>/dev/null; then : >"$FAKE/atrename"; while [ ! -e "$FAKE/gonode" ]; do sleep 0.05; done; fi ;; esac
exec "$REALNODE" "$@"
`;

// Each stops once, when its file is there (holdps: where the sweep lists the processes; holdln: at the first try for the lock), and is the real one otherwise.
const PS = String.raw`#!/bin/sh
case "$*" in *-A*) if mv "$FAKE/holdps" "$FAKE/holdingps" 2>/dev/null; then : >"$FAKE/atps"; while [ ! -e "$FAKE/gops" ]; do sleep 0.05; done; fi ;; esac
exec "$REALPS" "$@"
`;
const LN = String.raw`#!/bin/sh
case "$*" in *" .packages/lock") if mv "$FAKE/holdln" "$FAKE/holdingln" 2>/dev/null; then : >"$FAKE/atln"; while [ ! -e "$FAKE/goln" ]; do sleep 0.05; done; fi ;; esac
exec "$REALLN" "$@"
`;
// The same time for every folder that this makes, when FIXED_DATE is set.
const DATE = String.raw`#!/bin/sh
[ -n "$FIXED_DATE" ] && { echo 20200101-000000; exit 0; }
exec "$REALDATE" "$@"
`;
// Each notes its calls and goes on to the real one; readlink also fails for `readlink node_modules` when NOLINKREAD is set.
const SLEEP = String.raw`#!/bin/sh
echo "$*" >>"$FAKE/sleeps"
exec "$REALSLEEP" "$@"
`;
const READLINK = String.raw`#!/bin/sh
[ -n "$NOLINKREAD" ] && [ "$*" = node_modules ] && exit 1
exec "$REALREADLINK" "$@"
`;
const real = (x) => execFileSync("sh", ["-c", "command -v " + x], { encoding: "utf8" }).trim();

const roots = [], kids = new Set();
after(async () => {
  for (const k of kids) try { process.kill(-k.pid, "SIGKILL"); } catch {}
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

// A bridge folder at lockfile version 1. `start` runs the script, in a process group of its own so that a test can kill all of it.
// With `deep`, the bridge folder is in a path of more than 200 characters.
async function setup({ deep = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "packages-"))), fake = join(root, "fake"), bridge = deep ? join(root, ...Array(4).fill("d".repeat(60)), "bridge") : join(root, "bridge");
  roots.push(root);
  await mkdir(fake);
  await mkdir(bridge, { recursive: true });
  await writeFile(join(fake, "npm"), NPM, { mode: 0o755 });
  await writeFile(join(fake, "node"), NODE, { mode: 0o755 });
  for (const [name, text] of [["ps", PS], ["ln", LN], ["date", DATE], ["sleep", SLEEP], ["readlink", READLINK]]) await writeFile(join(fake, name), text, { mode: 0o755 });
  await copyFile(SCRIPT, join(bridge, "packages.sh"));
  await writeFile(join(bridge, "package.json"), '{"type":"module"}');
  const t = {
    root, fake, bridge, env: { ...process.env, PATH: fake + delimiter + process.env.PATH, FAKE: fake, REALNODE: process.execPath, REALPS: real("ps"), REALLN: real("ln"), REALDATE: real("date"), REALSLEEP: real("sleep"), REALREADLINK: real("readlink") },
    lock: (v) => writeFile(join(bridge, "package-lock.json"), `{"packages":{"node_modules/dep":{"version": "${v}"}}}\n`),
    mode: (m) => writeFile(join(fake, "mode"), m),
    sleeps: async () => (await readFile(join(fake, "sleeps"), "utf8").catch(() => "")).split("\n").filter(Boolean),
    calls: async () => (await readFile(join(fake, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean).length,
    version: async () => JSON.parse(await readFile(join(bridge, "node_modules/dep/package.json"), "utf8").catch(() => "{}")).version ?? null,
    folders: async () => (await readdir(join(bridge, ".packages")).catch(() => [])).filter((n) => /^\d{8}-\d{6}(-\d+)?-\d+$/.test(n)),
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
const within = (promise, ms = 8000) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error("no end in " + ms + " ms")), ms).unref())]);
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
  const other = spawn("sleep", ["30"], { detached: true });
  kids.add(other);
  await mkdir(join(t.bridge, ".packages"));
  await symlink("pid-" + other.pid, join(t.bridge, ".packages/lock"));
  assert.deepEqual([(await t.run()).code, await t.calls()], [0, 1]);
  other.kill();
});

test("a bridge that runs keeps its packages through an update, and the folder goes after it ended", async (tc) => {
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
  const user = spawn(process.execPath, [join(t.bridge, "user.mjs"), t.fake, real], { detached: true });
  kids.add(user);
  tc.after(() => { try { process.kill(-user.pid, "SIGKILL"); } catch {} }); // when a check below fails, it doesn't wait for the end of the file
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

test("packages that npm left without the bridge's native part are not stamped or linked", async () => {
  const t = await setup();
  await t.mode("noresvg");
  const r = await t.run();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /@resvg\/resvg-js/);
  assert.deepEqual([await t.link(), await t.folders().then((f) => f.length)], [null, 0]);
  await t.mode("ok");
  assert.deepEqual([(await t.run()).code, await t.version()], [0, "1"]);
});

test("a start that takes over from one that was cut off doesn't take the link of a start that runs", async () => {
  const t = await setup();
  await writeFile(join(t.fake, "holdnode"), "");
  const first = t.start(); // stops where it puts its link in place
  await until(() => readFile(join(t.fake, "atrename")).catch(() => null));
  await rm(join(t.bridge, ".packages/lock"));
  await symlink("pid-" + deadPid(), join(t.bridge, ".packages/lock"));
  const second = await t.run();
  assert.equal(second.code, 0, second.stderr);
  await writeFile(join(t.fake, "gonode"), "");
  const a = await first.done;
  assert.deepEqual([a.code, a.stderr, await t.version()], [0, "", "1"]);
});

test("the error of an install is the one of its own npm, not of one that outlived a cut-off start", async () => {
  const t = await setup();
  await t.mode("orphan");
  const first = t.start();
  await until(() => readFile(join(t.fake, "started")).catch(() => null));
  process.kill(first.child.pid, "SIGKILL"); // the script only; its npm goes on
  await first.done;
  await t.mode("newer");
  const second = t.start();
  await until(() => readFile(join(t.fake, "started2")).catch(() => null));
  await writeFile(join(t.fake, "go"), ""); // the old npm says its error now
  await until(() => readFile(join(t.fake, "wrote")).catch(() => null));
  await writeFile(join(t.fake, "go2"), "");
  const r = await second.done;
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ENEW/);
  assert.doesNotMatch(r.stderr, /EOLD/);
});

test("with the right packages and a store that can't be written a start ends, without a wait", { skip: process.getuid?.() === 0 && "root writes everywhere" }, async () => {
  const t = await setup();
  await t.run();
  await mkdir(join(t.bridge, ".packages/20200101-000000-" + deadPid())); // a folder too many: a start would sweep
  const store = join(t.bridge, ".packages");
  await chmod(store, 0o555);
  try {
    const r = await within(t.run());
    assert.deepEqual([r.code, r.stderr, await t.calls()], [0, "", 1]);
  } finally { await chmod(store, 0o755); }
});

test("without the right packages and a store that can't be written a start fails at once, and says so", { skip: process.getuid?.() === 0 && "root writes everywhere" }, async () => {
  const t = await setup();
  await t.run();
  await t.lock(2);
  const store = join(t.bridge, ".packages");
  await chmod(store, 0o555);
  try {
    const r = await within(t.run());
    assert.equal(r.code, 1);
    assert.match(r.stderr, /can't write in .*\.packages/);
  } finally { await chmod(store, 0o755); }
});

test("a lockfile that changed while npm ran gets its packages before the start ends", async () => {
  const t = await setup();
  await t.mode("hang");
  const first = t.start();
  await until(() => readFile(join(t.fake, "started")).catch(() => null));
  await t.lock(2);
  await writeFile(join(t.fake, "go"), "");
  const r = await within(first.done);
  assert.deepEqual([r.code, await t.version(), await t.calls()], [0, "2", 2]);
  assert.deepEqual([(await t.run()).code, await t.calls()], [0, 2]);
});

async function updateWithoutNativePart(deep) {
  const t = await setup({ deep });
  if (deep) assert.ok(t.bridge.length > 200, t.bridge);
  await t.mode("native");
  assert.equal((await t.run()).code, 0); // the install before: node_modules/native-part, above the next folder
  const before = await t.link(), old = await realpath(join(t.bridge, "node_modules/native-part/index.js"));
  await t.lock(2);
  await t.mode("nonative");
  const r = await t.run();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /native-part/, "the name of what is missing is on the screen, whatever the length of the path");
  assert.ok((await readFile(join(t.bridge, ".packages/npm.log"), "utf8")).includes(old), "npm.log has the whole path");
  assert.deepEqual([await t.link(), await t.version(), await t.folders().then((f) => f.length)], [before, "1", 1]);
}
test("an update whose packages lack the native part is not published, though the packages of the install before have it", () => updateWithoutNativePart(false));
test("the same in a checkout whose path is longer than 200 characters: the error still names what is missing", () => updateWithoutNativePart(true));

test("a CommonJS preload of the user is not taken for a package that the install lacks", async () => {
  const t = await setup();
  const preload = join(t.root, "preload.cjs");
  await writeFile(preload, "globalThis.preloaded = true;");
  const r = await t.run({ ...t.env, NODE_OPTIONS: "--require " + JSON.stringify(preload) });
  assert.deepEqual([r.code, r.stderr, await t.version()], [0, "", "1"]);
});

test("a sweep that can't read where node_modules points removes nothing", async () => {
  const t = await setup();
  await t.run();
  await mkdir(join(t.bridge, ".packages/20200101-000000-" + deadPid())); // a folder too many: the start below sweeps
  const r = await t.run({ ...t.env, NOLINKREAD: "1" });
  assert.deepEqual([r.code, await t.version(), await t.calls(), await t.folders().then((f) => f.length)], [0, "1", 1, 2]);
});

test("a sweep that was slow doesn't remove the folder that an install linked meanwhile", async () => {
  const t = await setup();
  await t.run();
  await mkdir(join(t.bridge, ".packages/20200101-000000-" + deadPid())); // a folder too many: the start below sweeps
  await writeFile(join(t.fake, "holdps"), "");
  const sweeping = t.start();
  await until(() => readFile(join(t.fake, "atps")).catch(() => null)); // it has the lock and has read where node_modules points
  await rm(join(t.bridge, ".packages/lock")); // its lock goes (as in an interrupted take-over), another start installs
  await symlink("pid-" + deadPid(), join(t.bridge, ".packages/lock"));
  await t.lock(2);
  const other = await t.run();
  assert.equal(other.code, 0, other.stderr);
  await writeFile(join(t.fake, "gops"), "");
  const a = await within(sweeping.done);
  assert.deepEqual([a.code, a.stderr, await t.version()], [0, "", "2"]);
});

test("a retry of an install in the same second doesn't remove the folder that this start linked", async () => {
  const t = await setup();
  const env = { ...t.env, FIXED_DATE: "1" };
  await writeFile(join(t.fake, "holdnode"), "");
  const first = t.start(env); // stops where it puts its link in place
  await until(() => readFile(join(t.fake, "atrename")).catch(() => null));
  await t.lock(2); // changes after the check that the folder is the lockfile's
  await t.mode("fail"); // and the next npm fails
  await writeFile(join(t.fake, "gonode"), "");
  const r = await within(first.done);
  assert.equal(r.code, 1);
  assert.deepEqual([await t.version(), await t.folders().then((f) => f.length)], ["1", 1], "the packages that were linked are still there");
});

test("with the right packages, a lock of a start that ended is taken over at once, and the folder too many goes", async () => {
  const t = await setup();
  await t.run();
  await mkdir(join(t.bridge, ".packages/20200101-000000-" + deadPid()));
  await symlink("pid-" + deadPid(), join(t.bridge, ".packages/lock")); // a cut after the link, before the lock went
  const r = await within(t.run());
  assert.deepEqual([r.code, r.stderr, await t.calls(), await t.folders().then((f) => f.length), await readlink(join(t.bridge, ".packages/lock")).catch(() => null)], [0, "", 1, 1, null]);
});

test("a start that finds the lock busy and the lockfile changed since its check waits for the install, and ends with its packages", async () => {
  const t = await setup();
  await t.run();
  await mkdir(join(t.bridge, ".packages/20200101-000000-" + deadPid())); // a folder too many: the start below goes for the lock
  await writeFile(join(t.fake, "holdln"), "");
  const a = t.start(); // the packages are right; it stops before its try for the lock
  await until(() => readFile(join(t.fake, "atln")).catch(() => null));
  await t.lock(2);
  await t.mode("hang");
  const b = t.start(); // takes the lock and installs
  await until(() => readFile(join(t.fake, "started")).catch(() => null));
  await writeFile(join(t.fake, "goln"), "");
  // a waits (it sleeps 0.5 s between looks at the lock) or has ended: not a time that passed
  await until(async () => a.child.exitCode !== null || (await t.sleeps()).includes("0.5"));
  assert.equal(a.child.exitCode, null, "it waits for the install");
  await writeFile(join(t.fake, "go"), "");
  const [x, y] = await within(Promise.all([a.done, b.done]));
  assert.deepEqual([x.code, y.code, await t.version(), await t.calls()], [0, 0, "2", 2]);
});

test("a start that swept and finds the lockfile changed installs before it ends", async () => {
  const t = await setup();
  await t.run();
  await mkdir(join(t.bridge, ".packages/20200101-000000-" + deadPid()));
  await writeFile(join(t.fake, "holdps"), "");
  const a = t.start();
  await until(() => readFile(join(t.fake, "atps")).catch(() => null)); // in its sweep, with the lock
  await t.lock(2);
  await writeFile(join(t.fake, "gops"), "");
  const r = await within(a.done);
  assert.deepEqual([r.code, r.stderr, await t.version(), await t.calls()], [0, "", "2", 2]);
});

// A start of the script that goes on for a while: its pid is a live run of packages.sh, as alive() sees it.
const livePid = () => { const p = spawn("sh", ["-c", "sleep 30; true", "packages.sh"], { detached: true }); kids.add(p); return p.pid; };

test("with the right packages and one folder, the lock of a start that ended is taken over at once; the lock of a live start is left", async () => {
  const t = await setup();
  await t.run();
  const lock = join(t.bridge, ".packages/lock");
  await symlink("pid-" + deadPid(), lock); // a cut after the sweep, before the lock went
  const r = await within(t.run());
  assert.deepEqual([r.code, r.stderr, await t.calls(), await readlink(lock).catch(() => null)], [0, "", 1, null]);
  const owner = "pid-" + livePid();
  await symlink(owner, lock);
  const s = await within(t.run());
  assert.deepEqual([s.code, s.stderr, await t.calls(), await readlink(lock).catch(() => null)], [0, "", 1, owner]);
});

test("with the right packages, a take-over that a live start holds up is not waited for, and nothing is swept", async () => {
  const t = await setup();
  await t.run();
  await mkdir(join(t.bridge, ".packages/20200101-000000-" + deadPid())); // a folder too many: a start would sweep
  await symlink("pid-" + deadPid(), join(t.bridge, ".packages/lock"));
  await symlink("pid-" + livePid(), join(t.bridge, ".packages/lock.takeover")); // stalled
  const r = await within(t.run());
  assert.deepEqual([r.code, r.stderr, await t.calls(), await t.folders().then((f) => f.length)], [0, "", 1, 2]);
  assert.ok((await t.sleeps()).length <= 1, "no polling: " + (await t.sleeps()).length + " sleeps");
});

// The SDK agent's Claude has no path of the bridge in its command line: packages-hold.mjs names the folder instead.
test("a sweep keeps the folder that a running bridge holds, and removes it once the bridge let it go", async () => {
  const t = await setup();
  await t.run();
  await copyFile(fileURLToPath(new URL("../bridge/packages-hold.mjs", import.meta.url)), join(t.bridge, "packages-hold.mjs"));
  const { holdPackages } = await import(join(t.bridge, "packages-hold.mjs"));
  const held = (await t.folders())[0];
  const release = holdPackages({ log: (...parts) => assert.fail(parts.join(" ")) });
  try {
    await t.lock(2);
    const r = await t.run();
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual([await t.version(), (await t.folders()).length, (await t.folders()).includes(held)], ["2", 2, true]);
  } finally {
    release();
  }
  await until(async () => { await t.run(); return !(await t.folders()).includes(held); });
});

// The bridge loads the SDK from the folder the link names then, and another start can install in between.
test("an install while a bridge loads removes neither the folder from before the load nor the one after it", async () => {
  const t = await setup();
  await t.run();
  await copyFile(fileURLToPath(new URL("../bridge/packages-hold.mjs", import.meta.url)), join(t.bridge, "packages-hold.mjs"));
  const { loadHeld } = await import(join(t.bridge, "packages-hold.mjs"));
  const [first] = await t.folders();
  let second;
  const { loaded, release } = await loadHeld(async () => {
    await t.lock(2);
    assert.equal((await t.run()).code, 0);
    assert.ok((await t.folders()).includes(first), "held from before the load");
    second = (await t.folders()).find((f) => f !== first);
    return "module";
  }, { log: (...parts) => assert.fail(parts.join(" ")) });
  try {
    assert.equal(loaded, "module");
    await t.lock(3);
    assert.equal((await t.run()).code, 0);
    const left = await t.folders();
    assert.deepEqual([left.includes(first), left.includes(second)], [true, true]);
  } finally {
    release();
  }
  await until(async () => { await t.run(); return (await t.folders()).length === 1; });
});

test("nothing is started where node_modules is not a link of packages.sh", async () => {
  const t = await setup();
  await mkdir(join(t.bridge, "node_modules"));
  await copyFile(fileURLToPath(new URL("../bridge/packages-hold.mjs", import.meta.url)), join(t.bridge, "packages-hold.mjs"));
  const { holdPackages } = await import(join(t.bridge, "packages-hold.mjs"));
  holdPackages({ log() {} })();
  assert.ok(!execFileSync("ps", ["-A", "-ww", "-o", "args="], { encoding: "utf8" }).includes(t.bridge + "/node_modules/"));
});
