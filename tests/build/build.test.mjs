// node --test tests/build/build.test.mjs   build.mjs: mods/<name>/ into dist/mods/<name>/, in a copy of the checkout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { checkout } from "../checkout.mjs";

const HERDR = ["herdr", "gpui-kit", "gpui-base", "websocket"];

const build = (c, ...names) => spawnSync(process.execPath, [join(c.repo, "build.mjs"), ...names], { cwd: c.repo, env: c.env, encoding: "utf8" });
const built = async (t) => { const c = await checkout(t); assert.equal(build(c).status, 0); return c; };
const read = (c, path) => readFile(join(c.repo, path), "utf8");
const edit = async (c, path, f) => writeFile(join(c.repo, path), f(await read(c, path)));
const mods = async (c) => (await readdir(join(c.repo, "mods"), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);

/** What a build must leave alone, per path: kind, inode, mtime, mode, size. */
async function tree(dir) {
  const rows = await Promise.all((await readdir(dir, { recursive: true })).sort().map(async (name) => {
    const s = await lstat(join(dir, name));
    return [name, s.isDirectory() ? "dir" : "file", s.ino, s.mtimeMs, s.mode, s.size];
  }));
  return rows;
}
const exists = (path) => stat(path).then(() => true, () => false);

/** The modules a built file imports: "from" and bare import statements, and import("…"). */
const imports = (code) => [...code.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']|^import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/gm)]
  .map((m) => m[1] ?? m[2] ?? m[3]);

test("build: a mod's built files import only its own folder and Herdr's modules; what main.js and link.js share is one file", async (t) => {
  const c = await built(t), manifest = JSON.parse(await read(c, "dist/manifest.json"));
  assert.deepEqual(Object.keys(manifest), (await mods(c)).sort(), "every folder of mods/ is built (assets included)");
  let checked = 0;
  for (const name of Object.keys(manifest)) {
    const folder = join(c.repo, "dist/mods", name);
    for (const rel of manifest[name].filter((f) => f.endsWith(".js"))) {
      for (const spec of imports(await readFile(join(folder, rel), "utf8"))) {
        checked++;
        if (!spec.startsWith(".")) { assert.ok(HERDR.includes(spec), name + "/" + rel + " imports " + spec); continue; }
        const to = resolve(dirname(join(folder, rel)), spec);
        assert.ok(to.startsWith(folder + sep) && await exists(to), name + "/" + rel + " imports " + spec);
      }
    }
  }
  assert.ok(checked > 40, "found the imports (" + checked + ")");
  for (const [name, shared] of [["acp-view", "shared/runs/machine.js"], ["herdr-explorer", "data/router.js"], ["port-forward", "forward.js"]]) {
    assert.equal(manifest[name].filter((f) => f.split("/").pop() === shared.split("/").pop()).length, 1, name + " has " + shared + " once");
    for (const entry of ["main.js", "link.js"]) assert.ok(imports(await read(c, "dist/mods/" + name + "/" + entry)).includes("./" + shared), name + "/" + entry);
  }
});

test("build: main.ts and link.ts are entries, built as main.js and link.js without their types; no .ts file reaches dist/", async (t) => {
  const c = await checkout(t), at = (path) => join(c.repo, "mods/typed", path);
  await mkdir(at("data"), { recursive: true });
  await writeFile(at("mod.json"), "{}\n");
  await writeFile(at("data/say.ts"), "export const say = (what: string): string => what;\n");
  for (const entry of ["main", "link"]) await writeFile(at(entry + ".ts"), 'import { say } from "./data/say.ts";\nexport const ' + entry + ": string = say(\"" + entry + '");\n');
  const r = build(c);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual((await readdir(join(c.repo, "dist/mods/typed"), { recursive: true })).sort(), ["data", "data/say.js", "link.js", "main.js", "mod.json"]);
  assert.doesNotMatch(await read(c, "dist/mods/typed/main.js"), /: string/);
  for (const name of ["typed", "herdr-explorer"]) {
    assert.deepEqual((await readdir(join(c.repo, "dist/mods", name), { recursive: true })).filter((f) => f.endsWith(".ts")), [], name);
  }
  const before = await tree(join(c.repo, "dist"));
  for (const entry of ["main", "link"]) {
    await writeFile(at(entry + ".js"), "export {};\n");
    const both = build(c);
    assert.notEqual(both.status, 0, entry);
    assert.match(both.stderr, new RegExp("typed has both " + entry + "\\.js and " + entry + "\\.ts"));
    assert.deepEqual(await tree(join(c.repo, "dist")), before, "dist is as before");
    await rm(at(entry + ".js"));
  }
});

test("build: an unknown import, a syntax error or a missing file fails it, names the file, and changes nothing in dist", async (t) => {
  const c = await built(t), before = await tree(join(c.repo, "dist"));
  // A change that would build, in a mod that sorts before the broken one: a failed build writes none of it.
  await edit(c, "mods/acp-view/main.ts", (s) => s + "\nglobalThis.other = 1;\n");
  const breaks = [
    ["an unknown bare import", "mods/issues/main.ts", 'import pad from "left-pad";\nglobalThis.pad = pad;\n', /left-pad/],
    ["a Node module", "mods/issues/main.ts", 'import fs from "node:fs";\nglobalThis.fs = fs;\n', /node:fs/],
    ["a syntax error", "mods/issues/views/plain.ts", "\nconst = ;\n", /mods\/issues\/views\/plain\.ts:\d+/],
    ["a missing file", "mods/issues/main.ts", 'import "./nope.js";\n', /nope\.js/],
    // Rolldown would find it in node_modules and bundle it, with no warning.
    ["a package that resolves", "mods/issues/main.ts", 'import { exactRegex } from "@rolldown/pluginutils";\nglobalThis.re = exactRegex;\n', /@rolldown\/pluginutils/],
  ];
  for (const [what, file, add, said] of breaks) {
    const was = await read(c, file);
    await writeFile(join(c.repo, file), file.endsWith("plain.ts") ? was + add : add + was);
    const r = build(c);
    assert.notEqual(r.status, 0, what);
    assert.match(r.stderr, said, what);
    assert.match(r.stderr, /mods\/issues\/(main|views\/plain)\.ts/, what + " names the file");
    assert.deepEqual(await tree(join(c.repo, "dist")), before, what + ": dist is as before");
    await writeFile(join(c.repo, file), was);
  }
});

test("build: a second build changes nothing; a rebuild replaces only what changed and keeps what others put in dist", async (t) => {
  const c = await built(t), dist = join(c.repo, "dist"), at = (path) => join(dist, "mods", path);
  const before = await tree(dist), again = build(c);
  assert.deepEqual([again.status, again.stdout, await tree(dist)], [0, "", before]);

  for (const path of ["acp-view/bridge/node_modules/x/i.js", "runs/gpui-kit.d.ts", "runs/main.js.error", "runs/helper/.runs.mjs.tmp"]) {
    await mkdir(dirname(at(path)), { recursive: true });
    await writeFile(at(path), "planted");
  }
  const old = Object.fromEntries(await Promise.all(["md-preview/main.js", "md-preview/mod.json", "runs/main.js", "factory/main.js"].map(async (p) => [p, (await stat(at(p))).ino])));
  await rm(join(c.repo, "mods/factory/jira.svg"));
  await edit(c, "mods/md-preview/main.ts", (s) => s + "\nglobalThis.other = 1;\n");
  await chmod(join(c.repo, "mods/herdr-explorer/bin/herdr-explorer"), 0o644); // a mode alone is a change
  const r = build(c);
  assert.deepEqual([r.status, r.stdout.split("\n").sort()], [0, ["", "built factory", "built herdr-explorer", "built md-preview"]]);
  assert.ok(!await exists(at("factory/jira.svg")) && !await exists(at("runs/helper/.runs.mjs.tmp")), "a file whose source is gone, and a leftover, are removed");
  for (const path of ["acp-view/bridge/node_modules/x/i.js", "runs/gpui-kit.d.ts", "runs/main.js.error"]) assert.equal(await readFile(at(path), "utf8"), "planted");
  assert.notEqual((await stat(at("md-preview/main.js"))).ino, old["md-preview/main.js"], "a changed file is a new one, written beside and renamed");
  for (const p of ["md-preview/mod.json", "runs/main.js", "factory/main.js"]) assert.equal((await stat(at(p))).ino, old[p], p + " is left alone");
  assert.equal((await stat(at("herdr-explorer/bin/herdr-explorer"))).mode & 0o777, 0o644);
  await chmod(join(c.repo, "mods/herdr-explorer/bin/herdr-explorer"), 0o755);
  assert.equal(build(c).status, 0);
  for (const exec of ["herdr-explorer/bin/herdr-explorer", "acp-view/hooks/session-start.sh", "acp-view/clipboard-image.sh", "agent-observatory/hooks/obs_register.py"]) {
    assert.equal((await stat(at(exec))).mode & 0o111, 0o111, exec + " is executable");
  }
  const files = (await readdir(dist, { recursive: true })).filter((f) => !f.includes("node_modules"));
  assert.deepEqual(files.filter((f) => /(^|\/)(test|README\.md|jsconfig\.json)(\/|$)/.test(f)), [], "no tests, notes or editor settings");
  assert.ok(await exists(at("acp-view/fonts/LICENSE-Geist.txt")) && await exists(at("factory/github.svg")), "everything else is copied");
});

test("build: a mod gone from mods/ loses its built files; one of assets only builds", async (t) => {
  const c = await built(t), dist = (path) => join(c.repo, "dist/mods", path);
  await writeFile(dist("subagents/gpui-kit.d.ts"), "types");
  await rm(join(c.repo, "mods/subagents"), { recursive: true });
  await mkdir(join(c.repo, "mods/pictures"));
  await writeFile(join(c.repo, "mods/pictures/mod.json"), "{}\n");
  await writeFile(join(c.repo, "mods/pictures/a.svg"), "<svg/>");
  await writeFile(join(c.repo, "mods/pictures/README.md"), "notes");
  const r = build(c);
  assert.deepEqual([r.status, r.stdout.split("\n").sort()], [0, ["", "built pictures", "built subagents"]]);
  assert.deepEqual((await readdir(dist("subagents"))), ["gpui-kit.d.ts"], "what Herdr wrote stays, the rest goes");
  assert.deepEqual((await readdir(dist("pictures"))).sort(), ["a.svg", "mod.json"]);
  const manifest = JSON.parse(await read(c, "dist/manifest.json"));
  assert.ok(!("subagents" in manifest) && manifest.pictures.length === 2);
  await rm(join(c.repo, "dist/manifest.json")); // lost: nothing is removed, and it is written again
  await rm(join(c.repo, "mods/pictures"), { recursive: true });
  assert.equal(build(c).status, 0);
  assert.ok(await exists(dist("pictures/a.svg")) && !("pictures" in JSON.parse(await read(c, "dist/manifest.json"))));
});

test("build: a failure while writing removes the staged files and changes no file", async (t) => {
  const c = await built(t), dist = join(c.repo, "dist"), before = await tree(dist), locked = join(dist, "mods/runs/helper");
  await edit(c, "mods/acp-view/main.ts", (s) => s + "\nglobalThis.other = 1;\n"); // staged before the one that fails
  await edit(c, "mods/runs/helper/log.ts", (s) => s + "\n// changed\n");
  await chmod(locked, 0o555);
  try {
    const r = build(c);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /EACCES/);
    assert.ok(!(await readdir(dist, { recursive: true })).some((f) => /\.tmp$/.test(f)), "no staged file is left");
  } finally { await chmod(locked, 0o755); }
  const files = (rows) => rows.filter((r) => r[1] === "file"); // a folder's time changes when a staged file comes and goes
  assert.deepEqual(files(await tree(dist)), files(before));
});

const files = (rows) => rows.filter((r) => r[1] === "file");

test("build: a source folder it can't read fails the build, and nothing of dist/ goes with it", async (t) => {
  const c = await built(t), before = files(await tree(join(c.repo, "dist")));
  for (const path of ["mods/acp-view/fonts", "mods"]) {
    await chmod(join(c.repo, path), 0);
    try {
      const r = build(c);
      assert.notEqual(r.status, 0, path);
      assert.match(r.stderr, /EACCES/, path);
    } finally { await chmod(join(c.repo, path), 0o755); }
    assert.deepEqual(files(await tree(join(c.repo, "dist"))), before, path + ": every file is still there");
  }
});

test("build: a manifest that isn't mods with lists of plain paths counts as none, and nothing is removed for it", async (t) => {
  const c = await built(t), victim = join(c.repo, "dist/victim.txt"), manifest = join(c.repo, "dist/manifest.json");
  await writeFile(victim, "mine");
  await mkdir(join(c.repo, "mods/constructor"));
  await writeFile(join(c.repo, "mods/constructor/mod.json"), "{}\n");
  for (const bad of ["null", "[]", '"runs"', '{"runs":"main.js"}', '{"runs":["../../victim.txt"]}', '{"runs":["/etc/passwd"]}',
    '{"runs":["a//b"]}', JSON.stringify({ runs: ["a\x00b"] }), JSON.stringify({ runs: ["a\nb"] }), '{"../x":["a"]}', '{"runs":["main.js"],"issues":["../../victim.txt"]}', '{"constructor":["../../victim.txt"]}']) {
    await writeFile(manifest, bad);
    const r = build(c);
    assert.equal(r.status, 0, bad + "\n" + r.stderr);
    assert.equal(await readFile(victim, "utf8"), "mine", bad);
    const now = JSON.parse(await readFile(manifest, "utf8"));
    assert.ok(Array.isArray(now.runs) && Array.isArray(now.constructor) && Object.hasOwn(now, "constructor"), bad + ": written again");
  }
});

test("build: files killed in the middle of the renames are still removed by the next build once their source is gone", async (t) => {
  const c = await built(t), dist = (path) => join(c.repo, "dist/mods", path);
  await writeFile(join(c.repo, "mods/acp-view/new.svg"), "<svg/>"); // renamed first: acp-view comes before runs
  await rm(dist("runs/mod.json"));
  await mkdir(dist("runs/mod.json/in"), { recursive: true }); // a rename onto it fails
  const r = build(c);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /two builds/);
  assert.ok(await exists(dist("acp-view/new.svg")), "it was published");
  await rm(join(c.repo, "mods/acp-view/new.svg")); // the branch is switched back
  await rm(dist("runs/mod.json"), { recursive: true });
  assert.equal(build(c).status, 0);
  assert.ok(!await exists(dist("acp-view/new.svg")), "it is removed, though neither the sources nor the last complete build knew it");
  assert.ok(await exists(dist("runs/mod.json")));
});

test("build: with any umask, a build that changes nothing changes nothing", async (t) => {
  const c = await checkout(t), dist = join(c.repo, "dist"), run = () => spawnSync("sh", ["-c", 'umask 002; exec "$0" "$@"', process.execPath, join(c.repo, "build.mjs")],
    { cwd: c.repo, env: c.env, encoding: "utf8" });
  assert.equal(run().status, 0);
  const before = await tree(dist), again = run();
  assert.deepEqual([again.status, again.stdout, await tree(dist)], [0, "", before]);
});

test("build: main.ts is built to main.js, and no .ts file of a mod is copied, apart from what other programs run", async (t) => {
  const c = await checkout(t), at = (path) => join(c.repo, path);
  for (const dir of ["mods/typed/logic", "mods/typed/hooks"]) await mkdir(at(dir), { recursive: true });
  await writeFile(at("mods/typed/main.ts"), 'import type { Name } from "./logic/types.ts";\nimport { greet } from "./logic/greet.ts";\nconst name: Name = "typed";\nglobalThis.greeting = greet(name);\n');
  await writeFile(at("mods/typed/logic/greet.ts"), "export const greet = (name: string): string => `hello ${name}`;\n");
  await writeFile(at("mods/typed/logic/types.ts"), "export type Name = string;\n");
  await writeFile(at("mods/typed/hooks/register.ts"), "export const hook: number = 1;\n");
  const r = build(c, "typed");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual((await readdir(at("dist/mods/typed"), { recursive: true })).sort(), ["hooks", "hooks/register.ts", "main.js"]);
  delete globalThis.greeting;
  await import(pathToFileURL(at("dist/mods/typed/main.js")));
  assert.equal(globalThis.greeting, "hello typed");
});

test("build: a mod with a .js and a .ts of one entry fails and changes nothing", async (t) => {
  const c = await built(t), dist = join(c.repo, "dist");
  for (const [mod, entry] of [["runs", "main"], ["acp-view", "link"]]) {
    const other = join(c.repo, "mods", mod, entry + ".js");
    await writeFile(other, "export {};\n");
    const before = await tree(dist), r = build(c);
    assert.notEqual(r.status, 0, entry);
    assert.ok(r.stderr.includes(`${mod} has both ${entry}.js and ${entry}.ts: keep one`), r.stderr);
    assert.deepEqual(await tree(dist), before, entry);
    await rm(other);
  }
});

test("build: nothing is copied from a hidden folder", async (t) => {
  const c = await checkout(t);
  for (const path of ["mods/issues/.cache/state.json", "mods/issues/helper/.git/config"]) {
    await mkdir(dirname(join(c.repo, path)), { recursive: true });
    await writeFile(join(c.repo, path), "x");
  }
  assert.equal(build(c).status, 0);
  assert.deepEqual((await readdir(join(c.repo, "dist/mods/issues"), { recursive: true })).filter((f) => /(^|\/)\./.test(f)), []);
});

test("build: the bridge's packages, node_modules as a link into .packages, are not copied from mods/ and stay in dist/", async (t) => {
  const c = await checkout(t), bridge = (root) => join(c.repo, root, "acp-view/bridge");
  const install = async (root) => { // as mods/acp-view/bridge/packages.sh leaves them
    await mkdir(join(bridge(root), ".packages/1/node_modules/dep"), { recursive: true });
    await symlink(".packages/1/node_modules", join(bridge(root), "node_modules"));
  };
  await install("mods");
  let r = build(c);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual((await readdir(bridge("dist/mods"))).filter((f) => /^(node_modules|\.packages)$/.test(f)), []);
  await install("dist/mods");
  await edit(c, "mods/acp-view/bridge/package-lock.json", (s) => s + "\n");
  r = build(c);
  assert.deepEqual([r.status, r.stdout], [0, "built acp-view\n"], r.stderr);
  assert.ok(await exists(join(bridge("dist/mods"), "node_modules/dep")));
});

test("build: a name with no files changes nothing, not even the manifest", async (t) => {
  const c = await built(t), dist = join(c.repo, "dist");
  await mkdir(join(c.repo, "mods/notes"));
  await writeFile(join(c.repo, "mods/notes/README.md"), "only notes");
  const before = await tree(dist);
  for (const names of [[], ["nothing"], ["notes"]]) {
    const r = build(c, ...names);
    assert.deepEqual([r.status, r.stdout, await tree(dist)], [0, "", before], names.join());
  }
});

test("build: a folder in dist that it can't read doesn't stop a build", async (t) => {
  const c = await built(t), private_ = join(c.repo, "dist/mods/runs/private");
  await mkdir(private_);
  await edit(c, "mods/runs/helper/log.ts", (s) => s + "\n// changed\n");
  await chmod(private_, 0);
  try {
    const r = build(c);
    assert.deepEqual([r.status, r.stdout], [0, "built runs\n"], r.stderr);
    assert.match(await readFile(join(c.repo, "dist/mods/runs/helper/log.mjs"), "utf8"), /changed/);
  } finally { await chmod(private_, 0o755); }
});

const BRIDGE = ["acp-agent", "agent", "agent-choice", "assets", "bridge", "claude-cli", "command-kinds", "commands", "packages-hold", "relay", "sdk-agent", "sdk-failures",
  "sdk-history", "sdk-messages", "sdk-model-match", "sdk-options", "sdk-permissions", "sdk-questions", "sdk-session", "sdk-tools", "sdk-turns", "sessions", "terminal"];
const BRIDGE_PACKAGES = ["ws", "diff", "beautiful-mermaid", "@resvg/resvg-js", "@anthropic-ai/claude-agent-sdk"];

test("build: each .ts of acp-view's bridge is one .mjs without its types", async (t) => {
  const c = await built(t), dist = join(c.repo, "dist/mods/acp-view"), home = join(c.repo, "..", "home");
  const copied = ["package-lock.json", "package.json", "packages.sh"];
  assert.deepEqual((await readdir(join(dist, "bridge"))).sort(), [...BRIDGE.map((name) => name + ".mjs"), ...copied].sort());
  assert.deepEqual((await readdir(dist, { recursive: true })).filter((f) => f.endsWith(".ts")), []);
  assert.deepEqual((await readdir(dist, { recursive: true })).filter((f) => f.endsWith(".js")).sort(), ["link.js", "main.js", "shared/runs/machine.js"]);
  const mode = async (path) => (await stat(path)).mode & 0o777;
  for (const name of copied) assert.equal(await mode(join(dist, "bridge", name)), await mode(join(c.repo, "mods/acp-view/bridge", name)), name);
  assert.equal((await mode(join(dist, "bridge/packages.sh"))) & 0o111, 0o111);
  const comments = (text) => text.match(/^[ \t]*(\/\/|\/\*|\*).*/gm);
  for (const name of BRIDGE) {
    const from = join(c.repo, "mods/acp-view/bridge", name + ".ts"), to = join(dist, "bridge", name + ".mjs");
    const source = await readFile(from, "utf8"), code = await readFile(to, "utf8");
    assert.equal(await mode(to), await mode(from), name);
    assert.equal(code.split("\n").length, source.split("\n").length, name);
    // agent.ts is types only, and the comments inside a type go with it.
    if (name !== "agent") assert.deepEqual(comments(code), comments(source), name);
    const bare = code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(bare, /["'`]\.\.?\/[^"'`\n]*\.ts["'`]/, name);
    for (const spec of imports(bare)) { // not what a JSDoc comment names
      if (!spec.startsWith(".")) assert.ok(spec.startsWith("node:") || BRIDGE_PACKAGES.includes(spec), name + " imports " + spec);
      else assert.ok(/^\.\/[a-z-]+\.mjs$/.test(spec) && await exists(join(dist, "bridge", spec)), name + " imports " + spec);
    }
  }
  assert.deepEqual(imports(await readFile(join(dist, "bridge/bridge.mjs"), "utf8")).filter((spec) => spec.endsWith("-agent.mjs")).sort(), ["./acp-agent.mjs", "./sdk-agent.mjs"]);
  const r = spawnSync(process.execPath, [join(dist, "bridge/sessions.mjs"), join(c.repo, "..", "none"), "1"], { env: { ...c.env, HOME: home }, encoding: "utf8" });
  assert.deepEqual([r.status, r.stdout.trim()], [0, "[]"], r.stderr);
});

test("build: a file of the bridge may not import a .ts file of another folder, also not a helper's", async (t) => {
  const c = await checkout(t), at = (path) => join(c.repo, "mods/deep", path);
  for (const dir of ["helper", "bridge"]) await mkdir(at(dir), { recursive: true });
  await writeFile(at("mod.json"), "{}\n");
  await writeFile(at("helper/value.ts"), "export const value = 1;\n");
  await writeFile(at("bridge/run.ts"), 'export { value } from "../helper/value.ts";\n');
  const failed = build(c, "deep");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /run\.ts imports \.\.\/helper\/value\.ts: .*its own bridge\/ folder/);
});

const HELPERS = ["answers", "check", "claims", "engine", "facts", "flow", "gates", "herdr", "lifecycle", "log", "repos", "reviews", "runbooks", "runs", "state", "terminals"];

test("build: a .ts helper is written as .mjs without its types, its comments and lines kept, and importing one starts nothing", async (t) => {
  const c = await built(t), dist = join(c.repo, "dist/mods/runs/helper");
  assert.deepEqual((await readdir(dist)).sort(), HELPERS.map((name) => name + ".mjs"));
  for (const name of HELPERS) {
    const source = await read(c, "mods/runs/helper/" + name + ".ts"), code = await readFile(join(dist, name + ".mjs"), "utf8");
    assert.equal(code.split("\n").length, source.split("\n").length, name);
    const comments = (text) => text.match(/^[ \t]*(\/\/|\/\*|\*).*/gm);
    assert.deepEqual(comments(code), comments(source), name);
    assert.deepEqual(imports(code).filter((spec) => spec.startsWith(".") && !/^\.\/[a-z]+\.mjs$/.test(spec)), [], name);
    assert.doesNotMatch(code, /contract/, name);
  }
  // check.mjs runs its main when imported, as it did: it is an entry that nothing imports.
  const all = HELPERS.filter((name) => name !== "check").map((name) => `await import(${JSON.stringify(pathToFileURL(join(dist, name + ".mjs")).href)});`).join("");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", all], { env: c.env, encoding: "utf8" });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
});

test("build: a run started from the build or from the source has scripts that work, with that helper", async (t) => {
  const c = await built(t), root = join(c.repo, "..");
  const git = (cwd, ...args) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd }).status, 0);
  for (const [folder, ext] of [["dist/mods/runs/helper", ".mjs"], ["mods/runs/helper", ".ts"]]) {
    const repo = join(root, "repo" + ext), state = join(root, "state" + ext);
    await mkdir(repo);
    git(repo, "init", "-q", "-b", "trunk");
    git(repo, "commit", "-q", "--allow-empty", "-m", "one");
    const [{ paths }, { start }] = await Promise.all(["state", "lifecycle"].map((name) => import(pathToFileURL(join(c.repo, folder, name + ext)))));
    const run = await start({ goal: "Try", runbook: "feature", worktree: repo, space: "sp", existing: "keep", onDefault: true },
      { at: paths(state), config: join(root, "no.json"), gates: join(root, "no-gates.json"), check: async () => [], alive: async () => true, open: async () => ({ terminal: "t1", space: "sp", detached: true }) });
    const dir = join(state, "runs", run.id);
    for (const [script, helper] of [["progress", "runs"], ["check", "check"]]) assert.ok((await readFile(join(dir, script), "utf8")).includes(join(c.repo, folder, helper + ext) + "'"), script + ext);
    const sh = (script, ...args) => { const r = spawnSync(join(dir, script), args, { env: c.env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
    assert.match(sh("progress", "stage", "prepare", "done", "ok"), /^prepare done/);
    assert.match(sh("check", "git", "--version"), /check passed: git --version/);
    assert.deepEqual((await readFile(join(dir, "events.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l).type), ["launched", "stage", "check"]);
  }
});

test("build: a .ts helper that can't be built fails the build and changes nothing in dist", async (t) => {
  const c = await built(t), before = await tree(join(c.repo, "dist"));
  const file = "mods/runs/helper/log.ts", was = await read(c, file);
  const breaks = [
    ["a syntax error", was + "\nconst = ;\n", /mods\/runs\/helper\/log\.ts:\d+/],
    ["a .ts file outside its folder", 'import { record } from "../../../shared/runs/contract.ts";\n' + was, /log\.ts imports \.\.\/\.\.\/\.\.\/shared\/runs\/contract\.ts: .*its own helper\/ folder/],
    ["a type import that stays at runtime", 'import { type Run } from "../../../shared/runs/contract.ts";\n' + was, /its own helper\/ folder/],
  ];
  for (const [what, code, said] of breaks) {
    await writeFile(join(c.repo, file), code);
    const r = build(c);
    assert.notEqual(r.status, 0, what);
    assert.match(r.stderr, said, what);
    assert.deepEqual(await tree(join(c.repo, "dist")), before, what + ": dist is as before");
  }
  await writeFile(join(c.repo, file), was);
  await writeFile(join(c.repo, "mods/runs/helper/log.mjs"), "");
  const r = build(c);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /runs: helper\/log\.mjs is both built and copied/);
  assert.deepEqual(await tree(join(c.repo, "dist")), before);
});

test("build: a helper's import() with a template literal is renamed like any other, or fails the build", async (t) => {
  const c = await built(t), file = "mods/runs/helper/log.ts", was = await read(c, file);
  await writeFile(join(c.repo, file), was + "export const later = () => import(`./gates.ts`);\n");
  const r = build(c);
  assert.equal(r.status, 0, r.stderr);
  assert.ok((await read(c, "dist/mods/runs/helper/log.mjs")).endsWith("import(`./gates.mjs`);\n"));
  const before = await tree(join(c.repo, "dist"));
  for (const spec of ["`../../../shared/runs/contract.ts`", "`./${name}.ts`"]) {
    await writeFile(join(c.repo, file), was + `export const later = (name: string) => import(${spec});\n`);
    const failed = build(c);
    assert.notEqual(failed.status, 0, spec);
    assert.match(failed.stderr, /log\.ts imports .*its own helper\/ folder/, spec);
    assert.deepEqual(await tree(join(c.repo, "dist")), before, spec);
  }
});

test("build: a helper in a subfolder of helper/ is written as .mjs too, its imports resolved from its own folder; no .ts reaches dist/", async (t) => {
  const c = await checkout(t), at = (path) => join(c.repo, "mods/deep/helper", path);
  await mkdir(at("a/b"), { recursive: true });
  await writeFile(join(c.repo, "mods/deep/mod.json"), "{}\n");
  await writeFile(at("top.ts"), 'import { low } from "./a/b/low.ts";\nexport const top: string = low + "top";\n');
  await writeFile(at("a/mid.ts"), 'import { top } from "../top.ts";\nexport const mid: string = top;\nexport const later = () => import("./b/low.ts");\n');
  await writeFile(at("a/b/low.ts"), 'export * from "../../a/b/base.ts";\n');
  await writeFile(at("a/b/base.ts"), 'export const low: string = "low ";\n');
  const r = build(c, "deep");
  assert.equal(r.status, 0, r.stderr);
  const dist = join(c.repo, "dist/mods/deep");
  assert.deepEqual((await readdir(dist, { recursive: true })).filter((f) => f.includes(".")).sort(),
    ["helper/a/b/base.mjs", "helper/a/b/low.mjs", "helper/a/mid.mjs", "helper/top.mjs", "mod.json"]);
  assert.ok((await read(c, "dist/mods/deep/helper/a/b/low.mjs")).includes('from "../../a/b/base.mjs"'));
  assert.equal((await import(pathToFileURL(join(dist, "helper/a/mid.mjs")))).mid, "low top");

  const before = await tree(join(c.repo, "dist")), was = await read(c, "mods/deep/helper/a/mid.ts");
  // Outside helper/: a folder of the mod, the repository's shared/, another mod's helper, an absolute path, and no such file.
  await mkdir(join(c.repo, "mods/deep/logic"));
  await writeFile(join(c.repo, "mods/deep/logic/x.ts"), "export const x = 1;\n");
  for (const spec of ["../../logic/x.ts", "../../../../shared/issues/contract.ts", "../../../runs/helper/log.ts", at("top.ts"), "./nope.ts", "../nope/top.ts"]) {
    await writeFile(at("a/mid.ts"), was + `import ${JSON.stringify(spec)};\n`);
    const failed = build(c, "deep");
    assert.notEqual(failed.status, 0, spec);
    assert.ok(failed.stderr.includes("mods/deep/helper/a/mid.ts imports " + spec + ":"), failed.stderr);
    assert.match(failed.stderr, /its own helper\/ folder/, spec);
    assert.deepEqual(await tree(join(c.repo, "dist")), before, spec + ": dist is as before");
  }
});

test("build: a helper's import put together at runtime, or of a .ts file that is not written as a helper, fails the build", async (t) => {
  const c = await built(t), file = "mods/runs/helper/log.ts", was = await read(c, file), at = (path) => join(c.repo, "mods/runs/helper", path);
  await mkdir(at(".private"));
  await writeFile(at(".private/x.ts"), "export const x = 1;\n");
  const before = await tree(join(c.repo, "dist"));
  // The first two lead out of helper/ when `dir` is "..", though their text, read as a path, names gates.ts.
  for (const spec of ["`./${dir}/../gates.ts`", '"./" + dir + "/../gates.ts"', '"./.private/x.ts"']) {
    await writeFile(join(c.repo, file), was + `export const later = (dir: string) => import(${spec});\n`);
    const failed = build(c);
    assert.notEqual(failed.status, 0, spec);
    assert.match(failed.stderr, /log\.ts imports .*its own helper\/ folder/, spec);
    assert.deepEqual(await tree(join(c.repo, "dist")), before, spec);
  }
});

test("build: a helper may not import a .ts file that an entry bundles, as that one is not written", async (t) => {
  const c = await checkout(t), at = (path) => join(c.repo, "mods/deep", path);
  await mkdir(at("helper"), { recursive: true });
  await writeFile(at("mod.json"), "{}\n");
  await writeFile(at("helper/value.ts"), "export const value = 1;\n");
  await writeFile(at("main.ts"), 'export { value } from "./helper/value.ts";\n');
  await writeFile(at("helper/run.ts"), 'export { value } from "./value.ts";\n');
  const failed = build(c, "deep");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /run\.ts imports \.\/value\.ts: .*its own helper\/ folder/);
});

test("build: a helper's import() that can't be a .ts path is left as it is, also with an interpolation", async (t) => {
  const c = await built(t), file = "mods/runs/helper/log.ts", was = await read(c, file);
  const line = "export const later = (name: string) => import(`node:${name}`);\n";
  await writeFile(join(c.repo, file), was + line);
  const r = build(c);
  assert.equal(r.status, 0, r.stderr);
  assert.ok((await read(c, "dist/mods/runs/helper/log.mjs")).endsWith("import(`node:${name}`);\n"));
});

test("build: the issues helpers are one .mjs each; importing them runs no main, started through a link each runs its own", async (t) => {
  const c = await built(t), dist = join(c.repo, "dist/mods/issues"), home = join(c.repo, "..", "home");
  const files = (await readdir(dist, { recursive: true })).filter((f) => f.startsWith("helper/") && f.includes("."));
  assert.deepEqual(files.sort(), ["auth.mjs", "auth/oauth.mjs", "auth/store.mjs", "connections.mjs", "connectors/adf.mjs", "connectors/github.mjs",
    "connectors/gitlab.mjs", "connectors/jira.mjs", "connectors/shared.mjs", "issues.mjs", "projects.mjs"].map((f) => "helper/" + f));
  assert.deepEqual((await readdir(dist, { recursive: true })).filter((f) => f.endsWith(".ts")), []);
  const env = { HOME: home, PATH: home }; // no gh and no keyring of whoever runs the tests
  // connections.mjs imports auth.mjs and issues.mjs: a main that ran would print here.
  const imported = spawnSync(process.execPath, ["--input-type=module", "-e",
    `await import(${JSON.stringify(String(pathToFileURL(join(dist, "helper/connections.mjs"))))});`], { env, encoding: "utf8" });
  assert.deepEqual([imported.status, imported.stdout, imported.stderr], [0, "", ""]);
  await symlink(dist, join(c.repo, "..", "linked"));
  const started = (name, ...args) => {
    const r = spawnSync(process.execPath, [join(c.repo, "..", "linked/helper", name + ".mjs"), ...args], { env, encoding: "utf8" });
    return [r.status, r.stdout, r.stderr];
  };
  assert.deepEqual(started("issues"), [1, "", "--projects needs the path of projects.json\n"]);
  assert.deepEqual(started("auth"), [1, "", "\nError: usage: auth.mjs login <github|gitlab|jira> [--host <address>] | status | logout <source id>\n"]);
  assert.deepEqual(started("connections", "remove", "nothing"), [1, '{"ok":false,"error":"input","message":"That isn\'t a connection."}\n', ""]);
});

test("build: helpers are copied unbundled, and runs.mjs lists the runbooks from dist/ and from mods/", async (t) => {
  const c = await built(t), skills = join(c.repo, "skills/runbooks"), home = join(c.repo, "..", "home");
  for (const file of (await readdir(join(c.repo, "mods"), { recursive: true })).filter((f) => /(^|\/)helper\/.*\.mjs$/.test(f))) {
    assert.deepEqual(await readFile(join(c.repo, "dist/mods", file)), await readFile(join(c.repo, "mods", file)), file);
  }
  const { FOLDER } = await import(pathToFileURL(join(c.repo, "dist/mods/runs/helper/runbooks.mjs")));
  assert.equal(FOLDER, skills + "/");
  assert.equal((await import(pathToFileURL(join(c.repo, "mods/runs/helper/runbooks.ts")))).FOLDER, skills + "/");
  const gates = (helper) => { // the helper, run as a program: it starts only its own main
    const r = spawnSync(process.execPath, [join(c.repo, helper, helper.startsWith("dist/") ? "runs.mjs" : "runs.ts"), "gates"], { cwd: c.repo, encoding: "utf8", env: { ...c.env, HOME: home } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const { loadRunbooks } = await import(pathToFileURL(join(c.repo, "dist/mods/runs/helper/runbooks.mjs")));
  assert.deepEqual((await loadRunbooks()).map((r) => r.name).sort(), ["bug", "docs", "feature", "hunt", "investigate"]);
  const listed = gates("dist/mods/runs/helper").runbooks.map((r) => r.name);
  assert.ok(listed.includes("bug") && listed.includes("feature"));
  assert.deepEqual(gates("dist/mods/runs/helper").runbooks, gates("mods/runs/helper").runbooks);
});
