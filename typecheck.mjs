#!/usr/bin/env node
// The type check: node typecheck.mjs (npm run typecheck). Four programs, because where a file runs decides what it may use:
//   tsconfig.pure.json   logic/ and contract.ts: neither Herdr nor Node
//   tsconfig.json        shared/ and the rest of a mod: Herdr's types, strict null checks
//   tsconfig.views.json  main.ts and views/: Herdr's types, no strict null checks
//   tsconfig.node.json   helper/, bridge/ and shared/testing/: Node's types
// The types of the packages a bridge imports are read from its own node_modules, which its packages.sh installs.
// Only TypeScript is checked. tsrs runs without --fast: that keeps TypeScript's own checker behaviour.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dirname, tsrs = join(root, "node_modules/.bin/tsrs");
if (!existsSync(join(root, "mods/acp-view/bridge/node_modules"))) {
  console.log("type check failed: the bridge's packages are missing: run sh mods/acp-view/bridge/packages.sh");
  process.exit(1);
}
// Without strict null checks a strict file gets errors it doesn't have (TS7018, an unused @ts-expect-error): of the
// views' program only the errors in its own files count, and those without a file. tsconfig.json checks the others.
const OWN = { "tsconfig.views.json": /^mods\/[^/]+\/(main\.ts|views\/)/ };

const run = (config) => new Promise((done) => {
  execFile(tsrs, ["-p", config, "--pretty", "false"], { cwd: root, maxBuffer: 64 << 20 }, (error, stdout, stderr) => {
    // An error is one line "file(line,col): error TS…" and the indented lines after it.
    const errors = stdout.split(/\n(?=\S)/).map((e) => e.trimEnd()).filter(Boolean)
      .filter((e) => { const file = /^(.+?)\(\d+,\d+\): /.exec(e)?.[1]; return !OWN[config] || !file || OWN[config].test(file); });
    // tsrs failed without an error that counts here: only then is a failure of its own (not found, a crash) not hidden.
    const broke = error && !stdout.trim() ? [config + ": " + (stderr.trim() || error.message)] : [];
    done([...errors, ...broke]);
  });
});
const errors = (await Promise.all(["tsconfig.pure.json", "tsconfig.json", "tsconfig.views.json", "tsconfig.node.json"].map(run))).flat();
for (const e of new Set(errors)) console.log(e); // two programs can report the same error of a file both read
console.log(errors.length ? "type check failed" : "type check passed");
process.exit(errors.length ? 1 : 0);
