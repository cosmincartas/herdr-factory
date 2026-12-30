// A mod that a pull brought and install.sh hasn't linked: the buttons that open it ask to run install.sh.
// The real install.sh runs, in a throwaway HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { click, fakeCx, host, resetHost, settle } from "./fakes.mjs";

const { default: Tabs } = await import("../../factory-tabs/main.js");
const { command, note } = await import("../../factory-tabs/install.js");
const { newSpace } = await import("../../factory-side/spaces.js");
const { default: NewMenu } = await import("../../factory-new-menu/main.js");
const repo = await realpath(join(import.meta.dirname, "../../.."));

/** A Herdr home where only factory-tabs is linked. */
async function world(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "missing-"))), app = join(home, "app"), memory = {};
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(app, "mods"), { recursive: true });
  await symlink(join(repo, "mods/factory-tabs"), join(app, "mods/factory-tabs"));
  const w = { home, app, ran: [], overlays: [], notes: [], cx: fakeCx() };
  resetHost({
    appHome: () => app, shared: (k) => memory[k], setShared: (k, v) => { memory[k] = v; }, knownAgents: async () => [], keys: () => [],
    readTextFile: (path) => readFile(path, "utf8").catch(() => null),
    run: (name, args) => { w.ran.push(args ? [name, args] : [name]); }, openOverlay: (spec) => { w.overlays.push(spec); }, notify: (n) => { w.notes.push(n); },
    exec: (cmd, args) => new Promise((done) => execFile(cmd, args, { env: { ...process.env, HOME: home } },
      (e, stdout, stderr) => done({ code: e ? e.code ?? 1 : 0, stdout, stderr }))),
  });
  return w;
}
const until = async (check) => { for (const end = Date.now() + 10e3; !check(); await settle()) assert.ok(Date.now() < end, "timed out"); };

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
  assert.equal(await readlink(join(w.app, "mods/factory")), join(repo, "mods/factory"));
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
