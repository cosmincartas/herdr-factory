// node --test tests/shared/duplicates.test.mjs   A file two mods use lives in shared/: no two code files of mods/ and shared/ may be the same.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "../..");
const CODE = /\.(js|mjs|cjs|ts)$/;
// What git tracks and what it doesn't ignore: node_modules, .packages and dist are left out as .gitignore says.
const listed = () => execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "mods", "shared"], { cwd: root, encoding: "utf8" })
  .split("\0").filter((f) => CODE.test(f) && !/(^|\/)(node_modules|\.packages)\//.test(f));

/** → the groups of files with the same content, each a list of paths. */
export function duplicates(files, read = (f) => readFileSync(join(root, f), "utf8")) {
  const seen = new Map();
  for (const f of files) { const text = read(f); seen.set(text, [...(seen.get(text) ?? []), f]); }
  return [...seen.values()].filter((group) => group.length > 1);
}

test("no two code files of mods/ and shared/ have the same content", () => {
  const files = listed();
  assert.ok(files.some((f) => f.startsWith("shared/")) && files.length > 100, "found the code files (" + files.length + ")");
  assert.deepEqual(duplicates(files), [], "move a file that two mods use to shared/, and import it from there");
});

test("the check finds a file that is there twice", () => {
  const text = { "mods/a/x.js": "export {};\n", "mods/b/x.js": "export {};\n", "shared/y.js": "export const y = 1;\n" };
  assert.deepEqual(duplicates(Object.keys(text), (f) => text[f]), [["mods/a/x.js", "mods/b/x.js"]]);
});
