// The engine of the runs knows git and hc, and not Herdr: it can work without the Factory.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { start } from "../helper/engine.ts";
import { world } from "./flowing.mjs";

const HELPER = join(import.meta.dirname, "../helper");
const HERDRS = ["herdr.ts", "lifecycle.ts", "runs.ts"]; // Herdr's side, and the command line that puts both together

test("no file of the engine imports Herdr's side or names Herdr's program or settings", async () => {
  const files = (await readdir(HELPER)).filter((f) => f.endsWith(".ts") && !HERDRS.includes(f));
  assert.ok(files.includes("engine.ts") && files.includes("state.ts"));
  for (const file of files) {
    const text = await readFile(join(HELPER, file), "utf8");
    assert.doesNotMatch(text, /from "\.\/(herdr|lifecycle|runs)\.ts"|herdr-app|HERDR_APP_HOME|settings\.json/, file);
  }
});

test("a run starts with another host than Herdr", async (t) => {
  const { dir, repo, at, deps } = await world(t), { open, trees, ...rest } = deps, asked = [];
  const issue = { key: "T-1", ref: "T-1", title: "From elsewhere", labels: [], body: "text" };
  const host = { issue: async (key) => { asked.push(key); return issue; }, trees: async () => join(dir, "elsewhere"), open: async () => null };
  const run = await start({ key: "T-1", runbook: "feature", root: repo }, { ...rest, host, open: async () => ({ terminal: "t1", space: null }) });
  assert.ok(run.worktree.startsWith(join(dir, "elsewhere") + "/"));
  assert.equal(run.branch, "feat/t-1-from-elsewhere");
  assert.match(await readFile(join(at.runs, run.id, "issue.md"), "utf8"), /# T-1: From elsewhere/);
  assert.ok(asked.every((key) => key === "T-1") && asked.length);
});
