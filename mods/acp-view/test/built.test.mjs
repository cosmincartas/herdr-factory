// node --test mods/acp-view/test/built.test.mjs
// The build is the one step between the sources the other tests run and what Herdr runs: flows of the wire recording,
// on the built bridge (wire.test.mjs with ACP_VIEW_BRIDGE, see world.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { checkout } from "../../../tests/checkout.mjs";

const FLOWS = ["main", "tools", "render", "permission", "question", "clear", "pty-status"];

test("the built bridge takes and sends what the recording has", async (t) => {
  const c = await checkout(t);
  const built = spawnSync(process.execPath, [join(c.repo, "build.mjs"), "acp-view"], { cwd: c.repo, env: c.env, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const env = { ...process.env, ACP_VIEW_BRIDGE: join(c.repo, "dist/mods/acp-view/bridge") };
  delete env.NODE_TEST_CONTEXT; // with it, the run below would report to this one and not run as its own
  delete env.REWRITE_WIRE_GOLDEN_FROM_THIS_BRIDGE;
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=^(" + FLOWS.join("|") + ")$", join(import.meta.dirname, "wire.test.mjs")],
    { env, encoding: "utf8", timeout: 120_000, maxBuffer: 16 << 20 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, new RegExp("^# pass " + FLOWS.length + "$", "m"), run.stdout);
});
