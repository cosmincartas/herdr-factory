// A mod can't import another mod's files, so some files are copied. Edit them in the first mod, then:
//   for m in factory-side factory-tabs issues; do cp mods/runs/run-{state,store}.js mods/$m/; done
//   cp mods/runs/run-{state,store,ui,detail}.js mods/factory/
//   cp mods/issues/acp-space.js mods/factory-worktree/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const COPIES = ["factory-side", "factory-tabs", "issues"].flatMap((mod) => ["run-state.js", "run-store.js"].map((file) => ["runs", mod, file]));
for (const [from, mod, file] of [...COPIES, ["runs", "factory", "run-state.js"], ["runs", "factory", "run-store.js"], ["runs", "factory", "run-ui.js"], ["runs", "factory", "run-detail.js"], ["issues", "factory-worktree", "acp-space.js"]])
  test(`${mod}/${file} is the same as ${from}/${file}`, async () => {
    const read = (m) => readFile(new URL(`../../${m}/${file}`, import.meta.url), "utf8");
    assert.ok((await read(mod)) === (await read(from)), `copy mods/${from}/${file} to mods/${mod}/`);
  });
