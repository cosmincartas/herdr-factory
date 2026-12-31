// node --test tests/build/shared.test.mjs   Two built mods that use the run store, loaded in one process with the fakes: each has
// its own module copy of shared/runs/store.js, and they still share the runs, through globalThis.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeCx, resetHost, says, settle } from "../../shared/testing/fakes.mjs";
import { checkout } from "../checkout.mjs";

const KEY = 'Symbol.for("herdr-factory.runs.v1")';

test("built mods: two mods with their own copy of the run store share the runs through globalThis", async (t) => {
  const c = await checkout(t);
  assert.equal(spawnSync(process.execPath, [join(c.repo, "build.mjs"), "factory-tabs", "runs"], { cwd: c.repo, env: c.env, encoding: "utf8" }).status, 0);
  const entry = (name) => join(c.repo, "dist/mods", name, "main.js");

  // Each built entry holds the store itself: it is no module that the two import in common.
  const [tabsCode, runsCode] = await Promise.all([readFile(entry("factory-tabs"), "utf8"), readFile(entry("runs"), "utf8")]);
  for (const code of [tabsCode, runsCode]) {
    assert.ok(code.includes(KEY), "the store is bundled into the entry");
    assert.doesNotMatch(code, /from\s*["']\.\.\//, "and it imports nothing outside the mod's folder");
  }

  const run = {
    id: "a", dir: "/runs/a", created: Date.now() - 60e3, status: "running", text: null, space: "s1", worktree: "/w/a", terminal: "t1", runbookTitle: "Fix a bug", reportAt: null, events: [],
    issue: { ref: "Acme/Shop#7", title: "Shared between two mods", url: "https://example.com/7" },
    stages: [{ id: "prepare", state: "done", started: 1, ended: 2, text: "Ready to go" }, { id: "fix", state: "working", started: 2, ended: null, text: "Fixing it" }],
  };
  const lists = [];
  resetHost({
    exec: async (cmd, args) => {
      if (args.at(-1) === "list") { lists.push(cmd); return { code: 0, stdout: JSON.stringify({ runs: [run] }), stderr: "" }; }
      return { code: 0, stdout: "/bin/node", stderr: "" };
    },
  });
  const [{ default: Tabs }, { default: Runs }] = await Promise.all([import(pathToFileURL(entry("factory-tabs"))), import(pathToFileURL(entry("runs")))]);
  assert.notEqual(Tabs, Runs);

  const tabs = new Tabs(), tabsCx = fakeCx();
  tabs.init(null, tabsCx);
  await settle();
  const state = globalThis[Symbol.for("herdr-factory.runs.v1")];
  assert.equal(state?.runs?.[0]?.id, "a", "the runs that the first mod listed are in the shared object");
  assert.equal(lists.length, 1);

  // The second mod draws the runs that it never listed.
  const past = new Runs(), pastCx = fakeCx();
  past.init(null, pastCx);
  await settle();
  assert.match(says(past.render(pastCx)), /Shared between two mods/);
  assert.equal(lists.length, 1, "only the leader lists them");
  assert.equal(globalThis[Symbol.for("herdr-factory.runs.v1")], state, "one object");
});
