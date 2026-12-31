// A mod can't import another mod's files, so some files are copied. Edit them in the first mod, then:
//   for m in factory-side factory-tabs; do cp mods/runs/run-{machine,state,store}.js mods/$m/; done
//   cp mods/runs/run-{machine,state,store,ui,detail}.js mods/factory/
//   cp mods/runs/run-machine.js mods/acp-view/
//   cp mods/issues/acp-space.js mods/factory-worktree/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const FILES = { "acp-view": ["machine"], "factory-side": ["machine", "state", "store"], "factory-tabs": ["machine", "state", "store"], factory: ["machine", "state", "store", "ui", "detail"] };
const COPIES = Object.entries(FILES).flatMap(([mod, names]) => names.map((name) => ["runs", mod, `run-${name}.js`]));
for (const [from, mod, file] of [...COPIES, ["issues", "factory-worktree", "acp-space.js"]])
  test(`${mod}/${file} is the same as ${from}/${file}`, async () => {
    const read = (m) => readFile(new URL(`../../${m}/${file}`, import.meta.url), "utf8");
    assert.ok((await read(mod)) === (await read(from)), `copy mods/${from}/${file} to mods/${mod}/`);
  });
