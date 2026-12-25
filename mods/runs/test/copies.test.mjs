// A mod can't import another mod's files, so two files are copied. Edit them in mods/runs, then:
//   for m in factory-side factory-tabs; do cp mods/runs/run-{state,store}.js mods/$m/; done
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

for (const mod of ["factory-side", "factory-tabs"]) for (const file of ["run-state.js", "run-store.js"])
  test(`${mod}/${file} is the same as runs/${file}`, async () => {
    const read = (m) => readFile(new URL(`../../${m}/${file}`, import.meta.url), "utf8");
    assert.ok((await read(mod)) === (await read("runs")), `copy mods/runs/${file} to mods/${mod}/`);
  });
