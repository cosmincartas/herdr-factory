#!/usr/bin/env node
// Builds mods/<name>/ into dist/mods/<name>/: main.js and link.js bundled by Rolldown, everything else a mod needs copied.
//   node build.mjs [name…]   every mod, or the named ones. Prints "built <name>" for each mod whose files changed.
// Everything is planned in memory first, so an error in one mod changes nothing. Then each changed file is written
// beside its place and renamed over it, so what runs never sees half a file. dist/manifest.json lists what the last
// build wrote: only that is ever removed, whatever else lives in dist (the bridge's node_modules, Herdr's types).
// Callers take the lock (install.sh, watch.sh, npm run build): two builds at once would race on the same files.
import { rolldown } from "rolldown";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync }
  from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const root = import.meta.dirname, SRC = join(root, "mods"), OUT = join(root, "dist/mods");
const MANIFEST = join(root, "dist/manifest.json");
// What Herdr provides; any other bare import fails the build.
const EXTERNAL = ["herdr", "gpui-kit", "gpui-base", "websocket"];
// Not copied: tests, notes, and what Herdr writes into a mod's folder. node_modules is never entered (see walk).
const SKIP = /^test\/|(^|\/)(\.[^/]*|README\.md|jsconfig\.json|gpui-kit\.d\.ts|[^/]*\.error)$/;
const STAGED = /^\..*\.tmp$/;

/** The files below dir, as paths from it; never inside node_modules. */
function* walk(dir, at = "") {
  let found;
  try { found = readdirSync(join(dir, at), { withFileTypes: true }); } catch { return; }
  for (const e of found) {
    const rel = at ? at + "/" + e.name : e.name;
    if (!e.isDirectory()) yield rel;
    else if (e.name !== "node_modules") yield* walk(dir, rel);
  }
}

/** What dist/mods/<name>/ must hold: a Map of path → { data, mode }. */
async function plan(name) {
  const dir = join(SRC, name), files = new Map(), input = {};
  for (const entry of ["main", "link"]) if (existsSync(join(dir, entry + ".js"))) input[entry] = join(dir, entry + ".js");
  let bundled = new Set();
  if (Object.keys(input).length) { // a mod of assets only has nothing to bundle
    const entries = new Set(Object.values(input)), warnings = [];
    // Neutral platform: "fs" and "node:fs" warn like any other unknown import, and nothing from npm comes in by accident.
    const bundle = await rolldown({ input, cwd: root, external: EXTERNAL, platform: "neutral", tsconfig: false,
      onLog: (level, log) => { if (level === "warn") warnings.push(log.message); } });
    try {
      const { output } = await bundle.generate({ format: "es", minify: false, minifyInternalExports: false,
        entryFileNames: "[name].js", chunkFileNames: "[name].js", // a name that doesn't change with the content
        // What main.js and link.js both import is one file named as its source: a router keeps state, two copies split it.
        codeSplitting: { groups: [{ debugName: "shared", minShareCount: 2, name: (id) => entries.has(id) ? null
          : relative(id.startsWith(dir + "/") ? dir : root, id).replace(/\.js$/, "") }] } });
      // An unknown bare import is only a warning to Rolldown, and Herdr would refuse the mod at load.
      if (warnings.length) throw new Error(warnings.join("\n"));
      for (const o of output) {
        if (/^(\.\.|\/)/.test(o.fileName)) throw new Error(name + ": " + o.fileName + " is outside its folder");
        files.set(o.fileName, { data: Buffer.from(o.code), mode: 0o644 });
      }
      bundled = new Set(await bundle.watchFiles);
    } finally { await bundle.close(); }
  }
  for (const rel of walk(dir)) {
    const path = join(dir, rel);
    if (SKIP.test(rel) || bundled.has(path)) continue;
    if (files.has(rel)) throw new Error(name + ": " + rel + " is both built and copied");
    files.set(rel, { data: readFileSync(path), mode: statSync(path).mode & 0o777 });
  }
  return files;
}

const same = (to, f) => {
  try {
    const s = statSync(to);
    return (s.mode & 0o777) === f.mode && s.size === f.data.length && readFileSync(to).equals(f.data);
  } catch { return false; }
};
const folders = (dir) => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
};

let manifest = {};
try { manifest = JSON.parse(readFileSync(MANIFEST, "utf8")); } catch { /* none or broken: nothing is removed; this build writes it */ }
// Without names: the mods there are, and those only the last build knew (their built files go).
const names = process.argv.length > 2 ? process.argv.slice(2) : [...new Set([...folders(SRC), ...Object.keys(manifest)])].sort();
const staged = [];
let applying = false;
try {
  const bad = names.find((n) => !/^[\w-][\w.-]*$/.test(n));
  if (bad) throw new Error(bad + " is not a mod name");
  const plans = new Map();
  for (const name of names) plans.set(name, existsSync(join(SRC, name)) ? await plan(name) : new Map());

  const gone = [], changed = new Set();
  for (const [name, files] of plans) {
    for (const rel of walk(join(OUT, name))) { // what a killed build left
      if (STAGED.test(basename(rel))) rmSync(join(OUT, name, rel), { force: true });
    }
    for (const [rel, f] of files) {
      const to = join(OUT, name, rel);
      if (!same(to, f)) staged.push({ name, to, tmp: join(dirname(to), "." + basename(to) + ".tmp"), ...f });
    }
    for (const rel of manifest[name] ?? []) if (!files.has(rel)) gone.push({ name, rel });
  }
  for (const w of staged) { // a failure here (disk full, no right) leaves dist as it was
    mkdirSync(dirname(w.to), { recursive: true });
    writeFileSync(w.tmp, w.data);
    chmodSync(w.tmp, w.mode); // the mode of writeFileSync is cut by the umask
  }
  applying = true;
  for (const w of staged) { renameSync(w.tmp, w.to); changed.add(w.name); }
  for (const { name, rel } of gone) {
    rmSync(join(OUT, name, rel), { force: true });
    changed.add(name);
    for (let d = dirname(join(name, rel)); d !== "."; d = dirname(d)) { // folders left empty, up to the mod's own
      try { rmdirSync(join(OUT, d)); } catch { break; }
    }
  }
  for (const [name, files] of plans) { if (files.size) manifest[name] = [...files.keys()].sort(); else delete manifest[name]; }
  const text = Buffer.from(JSON.stringify(manifest, null, 1) + "\n");
  if (!same(MANIFEST, { data: text, mode: 0o644 })) {
    mkdirSync(dirname(MANIFEST), { recursive: true });
    writeFileSync(MANIFEST + ".tmp", text);
    renameSync(MANIFEST + ".tmp", MANIFEST);
  }
  for (const name of changed) console.log("built " + name);
} catch (e) {
  for (const w of staged) rmSync(w.tmp, { force: true });
  console.error("build failed: " + (e?.message ?? e));
  console.error(applying ? "dist/ holds files of two builds: run the build again." : "dist/ is as it was.");
  process.exit(1);
}
