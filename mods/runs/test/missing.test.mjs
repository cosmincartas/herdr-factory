// A mod that a pull brought and install.sh hasn't linked: the buttons that open it ask to run install.sh.
// The real install.sh runs, in a copy of the checkout and a throwaway HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkout } from "../../../tests/checkout.mjs";
import { click, fakeCx, host, resetHost, settle } from "../../../shared/testing/fakes.mjs";

const { default: Tabs } = await import("../../factory-tabs/main.js");
const { command, note } = await import("../../factory-tabs/install.js");
const { newSpace } = await import("../../factory-side/spaces.js");
const { default: NewMenu } = await import("../../factory-new-menu/main.js");

/** A Herdr home where only factory-tabs is linked, to a copy of the checkout: where it leads, "dist/mods" (as built) or "mods" (as pulled). */
async function world(t, { to = "dist/mods", exec = null, env = null } = {}) {
  const c = await checkout(t), repo = c.repo;
  const home = await realpath(await mkdtemp(join(tmpdir(), "missing-"))), app = join(home, "app"), memory = {};
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(app, "mods"), { recursive: true });
  await mkdir(join(repo, to, "factory-tabs"), { recursive: true }); // an empty folder is enough to find the repository by
  await symlink(join(repo, to, "factory-tabs"), join(app, "mods/factory-tabs"));
  const w = { repo, home, app, bin: c.bin, env: c.env, npm: c.npm, ran: [], overlays: [], notes: [], cx: fakeCx() };
  // What a login shell says: Node in a folder that has a fake npm and no other, never the real one (it would empty the checkout's node_modules).
  const shells = new Set(["/bin/sh", "/bin/zsh", "/bin/bash"]);
  resetHost({
    appHome: () => app, shared: (k) => memory[k], setShared: (k, v) => { memory[k] = v; }, knownAgents: async () => [], keys: () => [],
    readTextFile: (path) => readFile(path, "utf8").catch(() => null),
    run: (name, args) => { w.ran.push(args ? [name, args] : [name]); }, openOverlay: (spec) => { w.overlays.push(spec); }, notify: (n) => { w.notes.push(n); },
    exec: exec?.(w) ?? ((cmd, args) => shells.has(cmd) ? Promise.resolve({ code: 0, stdout: join(c.bin, "node") + "\n", stderr: "" })
      : new Promise((done) => execFile(cmd, args, { env: { ...(env ?? c.env), HOME: home } },
        (e, stdout, stderr) => done({ code: e ? e.code ?? 1 : 0, stdout, stderr })))),
  });
  return w;
}
const until = async (check) => { for (const end = Date.now() + 10e3; !check(); await settle()) assert.ok(Date.now() < end, "timed out"); };

// The first two come first: nodePath remembers its first good answer for the whole process.
test("missing: with no Node.js on PATH or in a login shell, the button says what to run", async (t) => {
  const calls = [];
  const w = await world(t, { exec: () => (cmd, args) => { calls.push([cmd, args[0]]); return Promise.resolve({ code: 1, stdout: "", stderr: "" }); } });
  await command("install:factory");
  assert.deepEqual(calls, [["/bin/sh", "-c"], ["/bin/zsh", "-lic"], ["/bin/bash", "-lic"]], "install.sh is never started");
  assert.equal(w.notes[0].level, "error");
  assert.match(w.notes[0].body, /Run \.\/install\.sh in the herdr-factory repository\.\nnode not found on PATH or in your login shell/);
});

test("missing: with a PATH that has no Node.js it finds it through the login shell and hands install.sh its folder", async (t) => {
  const started = [];
  const w = await world(t, { exec: (w) => (cmd, args) => {
    if (cmd === "/bin/sh") return Promise.resolve({ code: 1, stdout: "", stderr: "" });
    if (cmd === "/bin/zsh") return Promise.reject(new Error("no zsh"));
    if (cmd === "/bin/bash") return Promise.resolve({ code: 0, stdout: "motd\n" + join(w.bin, "node") + "\n", stderr: "" });
    started.push(args);
    return new Promise((done) => execFile(cmd, args, { env: { ...w.env, PATH: tools, HOME: w.home } }, (e, stdout, stderr) => done({ code: e ? e.code ?? 1 : 0, stdout, stderr })));
  } });
  // A PATH with what install.sh uses, and no node.
  const tools = join(w.home, "tools");
  await mkdir(tools);
  for (const tool of ["sh", "bash", "env", "dirname", "basename", "date", "mkdir", "readlink", "rm", "ln", "mv", "flock"]) {
    await symlink(spawnSync("sh", ["-c", "command -v " + tool], { encoding: "utf8" }).stdout.trim(), join(tools, tool));
  }
  await command("install:factory");
  assert.equal(started.length, 1);
  assert.deepEqual(started[0].slice(3), [w.app, "", w.bin]);
  assert.deepEqual(w.npm(), [], "the packages were there: the fake npm was not needed, and no other npm can be reached");
  assert.equal(w.notes[0].level, "success", w.notes[0].body);
  assert.equal(await readlink(join(w.app, "mods/factory")), join(w.repo, "dist/mods/factory"));
  assert.ok(existsSync(join(w.repo, "dist/mods/factory/mod.json")), "it was built");
});

test("missing: Factory with only factory-tabs linked asks, and runs install.sh only after a yes", async (t) => {
  const w = await world(t);
  const row = new Tabs(); row.init(null, w.cx);
  click(row.render(w.cx), "factory", w.cx);
  await until(() => w.overlays.length);
  const [{ mod, props }] = w.overlays;
  assert.deepEqual([mod, props.command], ["confirm", { name: "factory-tabs.install:factory" }]);
  assert.match(props.detail, /mods\/factory\).*It replaces nothing\./s);
  assert.ok(!existsSync(join(w.app, "mods/factory")) && !existsSync(join(w.home, ".agents")));
  assert.ok(!w.ran.some(([name]) => name === "mod.open"));

  await command("install:factory");
  assert.equal(await readlink(join(w.app, "mods/factory")), join(w.repo, "dist/mods/factory"));
  assert.equal(w.notes[0].level, "success");
  click(row.render(w.cx), "factory", w.cx);
  await until(() => w.ran.some(([name]) => name === "mod.open"));
  assert.equal(w.overlays.length, 1);
});

test("missing: the question names what install.sh would replace", async (t) => {
  const w = await world(t);
  await mkdir(join(w.app, "themes"));
  await writeFile(join(w.app, "themes/saffron-nightfall.json"), "mine");
  await symlink("/elsewhere", join(w.app, "mods/runs"));
  await command("missing:factory");
  assert.match(w.overlays[0].props.detail, /It replaces:\nthemes\/saffron-nightfall\.json \(moved.*\nmods\/runs \(a link/);
  assert.equal(await readFile(join(w.app, "themes/saffron-nightfall.json"), "utf8"), "mine");
  assert.equal(await readlink(join(w.app, "mods/runs")), "/elsewhere");
});

test("missing: New space in the sidebar and the + menu asks too, and opens once it is linked", async (t) => {
  const w = await world(t);
  assert.deepEqual(await note(), ["factory", "issues"]);
  newSpace();
  const menu = new NewMenu(); host.props = () => ({ overlay: "o" }); menu.init(null, w.cx);
  click(menu.render(), "space", w.cx);
  assert.deepEqual(w.ran, [["factory-tabs.missing:issues"], ["factory-tabs.missing:issues"]]);
  assert.deepEqual(w.overlays, []);
  await command("missing:issues");
  assert.equal(w.overlays[0].mod, "confirm");
  await command("install:issues");
  newSpace(null);
  assert.deepEqual([w.overlays[1].mod, w.overlays[1].props], ["issues", { machine: null }]);
});

test("missing: a factory-tabs that isn't a link into the repository says what to run", async (t) => {
  const w = await world(t);
  await rm(join(w.app, "mods/factory-tabs"));
  await mkdir(join(w.app, "mods/factory-tabs"));
  await command("missing:factory");
  assert.deepEqual([w.overlays.length, w.notes[0].level], [0, "error"]);
  assert.match(w.notes[0].body, /install\.sh in the herdr-factory repository/);
});

test("missing: a link into mods/, on a machine that has only pulled, finds install.sh and moves to dist/", async (t) => {
  const w = await world(t, { to: "mods" });
  await command("missing:factory");
  assert.match(w.overlays[0].props.detail, /It replaces:\n.*mods\/factory-tabs \(a link to somewhere else\)/s);
  assert.deepEqual(w.notes, []);
  await command("install:factory");
  assert.equal(w.notes[0].level, "success", w.notes[0].body);
  assert.equal(await readlink(join(w.app, "mods/factory-tabs")), join(w.repo, "dist/mods/factory-tabs"));
  assert.equal(await readlink(join(w.app, "mods/factory")), join(w.repo, "dist/mods/factory"));
});

test("missing: a link into some other folder that has an install.sh is not run", async (t) => {
  const w = await world(t), other = join(w.home, "other");
  await mkdir(join(other, "dist/mods/factory-tabs"), { recursive: true }); // the shape, and an install.sh, but no mods/factory-tabs/mod.json
  await writeFile(join(other, "install.sh"), "touch " + join(w.home, "ran") + "\n");
  await rm(join(w.app, "mods/factory-tabs"));
  await symlink(join(other, "dist/mods/factory-tabs"), join(w.app, "mods/factory-tabs"));
  await command("missing:factory");
  await command("install:factory");
  assert.deepEqual([existsSync(join(w.home, "ran")), w.overlays.length, w.notes.every((n) => n.level === "error")], [false, 0, true]);
});
