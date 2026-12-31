#!/usr/bin/env node
// Refreshes types/ from the Herdr that is installed here: node types/refresh.mjs
//   herdr.d.ts     as Herdr wrote it into its folder (~/.config/herdr-app, or HERDR_APP_HOME)
//   gpui-kit.d.ts  as "herdr-app types" writes it now, with the modules in KEPT: all others, and the globals made
//                  of them, are left out. build.mjs refuses gpui-shell too, but it stays.
//   VERSION        what "herdr-app --version" says
//   LICENSE        Herdr's licence (Apache-2.0), from beside its program
// Herdr's folder is only read. "herdr-app types" runs with a throwaway home.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

// What build.mjs lets a mod import (EXTERNAL there) without "herdr", which is in herdr.d.ts (the type check maps the
// name to it), and gpui-shell: gpui-kit's types name it, so it stays, though a mod that imports it doesn't build.
const KEPT = ["gpui-kit", "gpui-base", "websocket", "gpui-shell"];
const here = import.meta.dirname, home = process.env.HERDR_APP_HOME || join(homedir(), ".config/herdr-app");
const bin = execFileSync("sh", ["-c", "command -v herdr-app"], { encoding: "utf8" }).trim();
const version = execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();

const tmp = mkdtempSync(join(tmpdir(), "herdr-types-"));
let whole;
try {
  execFileSync(bin, ["types", tmp], { env: { ...process.env, HOME: tmp, HERDR_APP_HOME: join(tmp, "home") }, stdio: ["ignore", "inherit", "inherit"] });
  whole = readFileSync(join(tmp, "gpui-kit.d.ts"), "utf8");
} finally { rmSync(tmp, { recursive: true, force: true }); }

// The file is a list of 'declare module "name" {' … '}' blocks, each closed by a '}' in the first column, and global declarations.
const lines = whole.split("\n"), out = [], left = [], blocks = new Map();
for (let i = 0; i < lines.length; i++) {
  const name = /^declare module "([^"]+)" \{$/.exec(lines[i])?.[1];
  if (name === undefined) { out.push(lines[i]); continue; }
  const end = lines.indexOf("}", i);
  if (end < 0 || blocks.has(name)) throw new Error("gpui-kit.d.ts: the module " + name + " isn't one closed block: the format changed");
  blocks.set(name, lines.slice(i + 1, end));
  if (KEPT.includes(name)) out.push(...lines.slice(i, end + 1)); else left.push(name);
  i = end;
}
for (const name of [...KEPT, "herdr"]) if (!blocks.has(name)) throw new Error("gpui-kit.d.ts declares no module " + name);
// A global that is made of a module left out goes with it (process); anything else that names one is a format this doesn't know.
const names = (line) => [...line.matchAll(/import\("([^"]+)"\)|from "([^"]+)"/g)].map((m) => m[1] ?? m[2]);
const kept = out.filter((line) => {
  const gone = names(line).filter((n) => !KEPT.includes(n));
  if (!gone.length) return true;
  if (!/^declare (const|var|function) \w+.*;$/.test(line)) throw new Error("gpui-kit.d.ts: a kept declaration needs " + gone + ": " + line.trim());
  left.push("the global " + /^declare \w+ (\w+)/.exec(line)[1]);
  return false;
});

// Herdr's own herdr.d.ts must be the module that this Herdr declares: an older one means Herdr hasn't run since its update.
const herdr = readFileSync(join(home, "herdr.d.ts"), "utf8");
const same = (text) => text.split("\n").map((l) => l.trim()).join("\n").trim();
if (same(herdr) !== same(blocks.get("herdr").join("\n"))) throw new Error(join(home, "herdr.d.ts") + " isn't the herdr module of " + version + ": start Herdr once, then run this again");

const notice = "// From " + version + ", changed by types/refresh.mjs of herdr-factory: without the modules " + left.filter((n) => !n.startsWith("the ")).join(", ")
  + " and " + left.filter((n) => n.startsWith("the ")).join(", ") + ".\n// A mod of this repository may not import them (build.mjs), but herdr, which is in herdr.d.ts. gpui-shell stays, as other types name it,\n// though a mod may not import it either. The rest is as Herdr wrote it. Licence: LICENSE (Apache-2.0).\n";
writeFileSync(join(here, "gpui-kit.d.ts"), notice + kept.join("\n"));
writeFileSync(join(here, "herdr.d.ts"), herdr);
writeFileSync(join(here, "VERSION"), version + "\n");
copyFileSync(join(dirname(realpathSync(bin)), "LICENSE"), join(here, "LICENSE"));
console.log("types/ is of " + version + "; left out of gpui-kit.d.ts: " + left.join(", "));
