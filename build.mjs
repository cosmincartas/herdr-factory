#!/usr/bin/env node
// Builds mods/<name>/ into dist/mods/<name>/: main and link (.js or .ts) bundled by Rolldown into main.js and link.js,
// each bridge/*.ts and helper/*.ts written as .mjs without its types, everything else a mod needs copied.
//   node build.mjs [name…]   every mod, or the named ones. Prints "built <name>" for each mod whose files changed.
// Everything is planned in memory first, so an error in one mod changes nothing. Then each changed file is written
// beside its place and renamed over it, so what runs never sees half a file. dist/manifest.json lists what the last
// build wrote: only that is ever removed, whatever else lives in dist (the bridge's node_modules, Herdr's types).
// Callers take the lock (install.sh, watch.sh, npm run build): two builds at once would race on the same files.
import { transformSync } from "amaro";
import { rolldown } from "rolldown";
import { parseSync } from "rolldown/utils";
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync }
  from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const root = import.meta.dirname, SRC = join(root, "mods"), OUT = join(root, "dist/mods");
const MANIFEST = join(root, "dist/manifest.json");
// What Herdr provides; any other bare import fails the build.
const EXTERNAL = ["herdr", "gpui-kit", "gpui-base", "websocket"];
// Not copied: tests, notes, and what Herdr writes into a mod's folder. node_modules is never entered (see walk).
const SKIP = /^test\/|(^|\/)(\.[^/]*|README\.md|jsconfig\.json|gpui-kit\.d\.ts|[^/]*\.error)$/;
const STAGED = /^\..*\.tmp$/;
// A .ts file is only copied from these folders, which other programs run. Anywhere else it is source of the bundle.
const RUNS_AS_IS = /^(bin|bridge|helper|hooks)\//;
const TYPED_HELPER = /^(bridge|helper)\/.+\.ts$/;

// Only a missing folder or file is nothing: any other error (no right, I/O) must not look like "the source is gone".
const missing = (e) => e.code === "ENOENT" || e.code === "ENOTDIR";
const present = (path) => { try { statSync(path); return true; } catch (e) { if (missing(e)) return false; throw e; } };
// Reading the sources is strict; looking for what a killed build left in dist (lenient) must not stop the next one.
const readdirOr = (dir, lenient) => { try { return readdirSync(dir, { withFileTypes: true }); } catch (e) { if (lenient || missing(e)) return []; throw e; } };

/** The files below dir, as paths from it; never inside node_modules, nor a hidden folder. */
function* walk(dir, at = "", lenient = false) {
  for (const e of readdirOr(join(dir, at), lenient)) {
    const rel = at ? at + "/" + e.name : e.name;
    if (e.name === "node_modules") continue; // a folder, or the link to one that acp-view/bridge/packages.sh makes
    if (!e.isDirectory()) yield rel;
    else if (!e.name.startsWith(".")) yield* walk(dir, rel, lenient);
  }
}

// Bare imports are refused before Rolldown looks for them in node_modules: only Herdr's four are allowed.
const herdrOnly = { name: "herdr-only", resolveId(source, importer) {
  if (/^[./\0]/.test(source)) return null; // a path, an entry (absolute) or Rolldown's own
  if (!EXTERNAL.includes(source)) {
    throw new Error((importer ? relative(root, importer) : "an entry") + " imports " + source + ": a mod may import only "
      + EXTERNAL.join(", ") + " and its own files");
  }
  return { id: source, external: true };
} };

/**
 * A helper (or a file of bridge/) as any Node runs it: without its types, its imports of the .ts files of its folder by their
 * .mjs names. One file stays one file, never bundled: each runs its main when it is the file that was started.
 * amaro is what Node strips types with, which Node 22.12 can't yet: each type becomes blanks, so comments and lines
 * stay as they are. (Rolldown's transform writes the code anew and loses comments.)
 */
function stripped(dir, path, helpers) {
  const folder = relative(dir, path).split("/")[0]; // helper or bridge
  const refused = (what) => new Error(shown + " imports " + what + ": at runtime a " + folder + " file may import only the .ts files of its own " + folder + "/ folder, by a relative path (import type is fine)");
  const shown = relative(root, path);
  let code;
  // It throws plain objects, without the file's name.
  try { ({ code } = transformSync(readFileSync(path, "utf8"), { mode: "strip-only" })); }
  catch (e) { throw new Error(shown + (e.startLine ? ":" + e.startLine : "") + ": " + e.message); }
  const { module } = parseSync(path.slice(0, -3) + ".mjs", code);
  const requests = [...module.staticImports, ...module.staticExports.flatMap((x) => x.entries), ...module.dynamicImports]
    .flatMap((x) => x.moduleRequest ?? []);
  // Each place once, from the last one, so that the places before it stay.
  const places = [...new Map(requests.map((r) => [r.start, r])).values()].sort((a, b) => b.start - a.start);
  let out = code;
  for (const { start, end } of places) {
    const spec = code.slice(start, end);
    const [, quote, from] = /^(["'`])([./].*\.ts)\1$/.exec(spec) ?? [];
    if (!from) continue;
    // From the file's own folder, so the path means the same in dist/. An absolute one wouldn't.
    const to = /^\.\.?\//.test(from) && join(dirname(path), from);
    // Put together at runtime, by a quote inside (strings added together) or an interpolation, it can lead anywhere.
    if (!to || from.includes(quote) || (quote === "`" && from.includes("${")) || !helpers.has(to) || !to.startsWith(join(dir, folder) + "/")) throw refused(from);
    out = out.slice(0, start + 1) + from.slice(0, -3) + ".mjs" + out.slice(end - 1);
  }
  return Buffer.from(out);
}

/** What dist/mods/<name>/ must hold: a Map of path → { data, mode }. */
async function plan(name) {
  const dir = join(SRC, name), files = new Map(), input = {};
  for (const entry of ["main", "link"]) {
    const found = [entry + ".js", entry + ".ts"].filter((file) => present(join(dir, file)));
    if (found.length > 1) throw new Error(name + " has both " + found.join(" and ") + ": keep one");
    if (found.length) input[entry] = join(dir, found[0]);
  }
  let bundled = new Set();
  if (Object.keys(input).length) { // a mod of assets only has nothing to bundle
    const entries = new Set(Object.values(input)), warnings = [];
    // Neutral platform: "fs" and "node:fs" warn like any other unknown import, and nothing from npm comes in by accident.
    const bundle = await rolldown({ input, cwd: root, external: EXTERNAL, platform: "neutral", tsconfig: false, plugins: [herdrOnly],
      onLog: (level, log) => { if (level === "warn") warnings.push(log.message); } });
    try {
      const { output } = await bundle.generate({ format: "es", minify: false, minifyInternalExports: false,
        entryFileNames: "[name].js", chunkFileNames: "[name].js", // a name that doesn't change with the content
        // What main and link both import is one file named as its source: a router keeps state, two copies split it.
        codeSplitting: { groups: [{ debugName: "shared", minShareCount: 2, name: (id) => entries.has(id) ? null
          : relative(id.startsWith(dir + "/") ? dir : root, id).replace(/\.[jt]s$/, "") }] } });
      // An unknown bare import is only a warning to Rolldown, and Herdr would refuse the mod at load.
      if (warnings.length) throw new Error(warnings.join("\n"));
      for (const o of output) {
        if (/^(\.\.|\/)/.test(o.fileName)) throw new Error(name + ": " + o.fileName + " is outside its folder");
        files.set(o.fileName, { data: Buffer.from(o.code), mode: 0o644 });
      }
      bundled = new Set(await bundle.watchFiles);
    } finally { await bundle.close(); }
  }
  const found = [...walk(dir)];
  // The .ts files that are written without their types: a helper or a file of bridge/ may import these, and no other.
  const helpers = new Set(found.filter((rel) => TYPED_HELPER.test(rel) && !SKIP.test(rel)).map((rel) => join(dir, rel)).filter((path) => !bundled.has(path)));
  for (const rel of found) {
    const path = join(dir, rel);
    if (SKIP.test(rel) || bundled.has(path)) continue;
    if (rel.endsWith(".ts") && !RUNS_AS_IS.test(rel)) continue; // also one that is only imported for its types
    const typed = TYPED_HELPER.test(rel), to = typed ? rel.slice(0, -3) + ".mjs" : rel;
    if (files.has(to)) throw new Error(name + ": " + to + " is both built and copied");
    files.set(to, { data: typed ? stripped(dir, path, helpers) : readFileSync(path), mode: statSync(path).mode & 0o777 });
  }
  return files;
}

const same = (to, f) => {
  try {
    const s = statSync(to);
    return (s.mode & 0o777) === f.mode && s.size === f.data.length && readFileSync(to).equals(f.data);
  } catch { return false; }
};
const NAME = /^[\w-][\w.-]*$/;

/** What the last build wrote: { mod: [paths] }, or nothing when the file is missing or not exactly that (so nothing is removed). */
function lastBuild() {
  let found;
  try { found = JSON.parse(readFileSync(MANIFEST, "utf8")); } catch { return Object.create(null); }
  const plain = (p) => typeof p === "string" && p !== "" && !p.startsWith("/") && !/[\x00-\x1f\x7f]/.test(p) && !p.split("/").some((s) => s === "" || s === "." || s === "..");
  const ok = found && typeof found === "object" && !Array.isArray(found)
    && Object.entries(found).every(([k, v]) => NAME.test(k) && Array.isArray(v) && v.every(plain));
  return Object.assign(Object.create(null), ok ? found : {}); // no inherited names: a mod may be called "constructor"
}

/** Writes the manifest beside its place and renames it, unless it is as it should be. */
function publish(data) {
  const text = Buffer.from(JSON.stringify(data, null, 1) + "\n");
  if (same(MANIFEST, { data: text, mode: 0o644 })) return;
  mkdirSync(dirname(MANIFEST), { recursive: true });
  try {
    writeFileSync(MANIFEST + ".tmp", text);
    chmodSync(MANIFEST + ".tmp", 0o644);
    renameSync(MANIFEST + ".tmp", MANIFEST);
  } catch (e) { rmSync(MANIFEST + ".tmp", { force: true }); throw e; }
}

const staged = [];
let applying = false;
try {
  const manifest = lastBuild();
  // Without names: the mods there are, and those only the last build knew (their built files go).
  const names = process.argv.length > 2 ? process.argv.slice(2)
    : [...new Set([...readdirOr(SRC).filter((e) => e.isDirectory()).map((e) => e.name), ...Object.keys(manifest)])].sort();
  const bad = names.find((n) => !NAME.test(n));
  if (bad) throw new Error(bad + " is not a mod name");
  const plans = new Map();
  for (const name of names) plans.set(name, present(join(SRC, name)) ? await plan(name) : new Map());

  const gone = [], changed = new Set();
  for (const [name, files] of plans) {
    for (const rel of walk(join(OUT, name), "", true)) { // what a killed build left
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
  // Before the first rename, a manifest of the old and the new paths: a build killed from here on still knows every file
  // that may be in dist, even if its source is gone when the next build runs.
  const both = Object.assign(Object.create(null), manifest);
  for (const [name, files] of plans) {
    const all = [...new Set([...(manifest[name] ?? []), ...files.keys()])].sort();
    if (all.length) both[name] = all; // a name with no files adds nothing: a build that changes nothing writes nothing
  }
  publish(both);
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
  publish(manifest);
  for (const name of changed) console.log("built " + name);
} catch (e) {
  for (const w of staged) rmSync(w.tmp, { force: true });
  console.error("build failed: " + (e?.message ?? e));
  console.error(applying ? "dist/ holds files of two builds: run the build again." : "dist/ is as it was.");
  process.exit(1);
}
