// Run folders of before the helper was TypeScript. fixtures/old-runs/ was made once with the helper of 2437559, not with
// this one: going/ and stopped/ are one run of the feature runbook with every kind of event (stop only in stopped/),
// first/ has the run.json and the events of the first version, and list.json is what that helper's `list` printed for them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instructions, listRuns, paths, report, runReviews, runStages, runTexts } from "../helper/state.ts";
import { stop } from "../helper/lifecycle.ts";

const FIXTURE = join(import.meta.dirname, "fixtures/old-runs"), RUNS = ["going", "stopped", "first"];
const KINDS = ["answer", "check", "finish", "gate", "launched", "note", "review", "stage", "stop"];

async function old(t) {
  const state = await mkdtemp(join(tmpdir(), "old-runs-"));
  t.after(() => rm(state, { recursive: true, force: true }));
  const at = paths(state);
  await mkdir(at.runs);
  for (const name of RUNS) {
    await cp(join(FIXTURE, name), join(at.runs, name), { recursive: true });
    // The time of the report is its file's.
    if (name !== "first") await utimes(join(at.runs, name, "report.md"), new Date(Date.UTC(2026, 11, 26, 8)), new Date(Date.UTC(2026, 11, 26, 8)));
  }
  const events = async (name) => (await readFile(join(at.runs, name, "events.jsonl"), "utf8")).trimEnd().split("\n");
  const listed = async (name) => (await listRuns(at)).find((r) => r.id === name);
  const printed = () => execFileSync(process.execPath, [join(import.meta.dirname, "../helper/runs.ts"), "list"],
    { env: { ...process.env, HERDR_FACTORY_STATE: state }, encoding: "utf8" });
  return { at, events, listed, printed };
}

test("old runs: list prints them byte for byte as before", async (t) => {
  const w = await old(t);
  assert.equal(w.printed().replaceAll(w.at.runs, "$RUNS"), await readFile(join(FIXTURE, "list.json"), "utf8"));
  const kinds = new Set([...await w.events("going"), ...await w.events("stopped")].map((l) => JSON.parse(l).type));
  assert.deepEqual([...kinds].sort(), KINDS, "the fixture has every kind");
});

test("old runs: a run is shown and goes on", async (t) => {
  const w = await old(t);
  assert.deepEqual((await runReviews("going", w.at)).map((r) => [r.id, r.answer.answer, r.answer.text]), [["specs-1", "comment", "Shorter."], ["specs-2", "approved", null]]);
  assert.equal((await runTexts("going", w.at)).texts.build, "done build");
  assert.ok((await runStages("going", w.at)).review);
  assert.match(await instructions("going", w.at), /^## review\n/);

  const moves = [["going", { type: "stage", stage: "review", state: "working" }], ["first", { type: "stage", stage: "fix", state: "working" }],
    ["stopped", { type: "note", text: "One more." }]];
  for (const [name, move] of moves) {
    const before = await w.events(name);
    await report(name, move, w.at);
    const after = await w.events(name), { at, ...written } = JSON.parse(after.at(-1));
    assert.deepEqual([after.slice(0, -1), written], [before, move], name);
    assert.ok(at > 0);
  }
  assert.equal((await w.listed("going")).stages.find((s) => s.id === "review").state, "working");
  assert.equal((await w.listed("first")).status, "running", "work after a question: the run goes on");
  assert.equal((await w.listed("stopped")).status, "stopped");
});

test("old runs: what another version wrote passes through, and only a line that is no object is left out", async (t) => {
  const w = await old(t);
  const lines = ['{"type":"later","at":1,"more":{"x":1}}', '{"type":"note","at":2,"text":"n","extra":true}', "{}"];
  await appendFile(join(w.at.runs, "first", "events.jsonl"), [...lines, "null", "5", '"text"', "[1]", '{"type":"note"', ""].join("\n"));
  const run = await w.listed("first");
  assert.equal(run.status, "needs-you", "an unknown kind changes nothing");
  assert.deepEqual(run.events.slice(-3), lines.map((l) => JSON.parse(l)));
  assert.equal(run.events.length, 4 + lines.length, "launched isn't listed; nothing else of the added lines is");
});

test("old runs: a judged move doesn't decide on a line that is no object", async (t) => {
  const w = await old(t);
  await appendFile(join(w.at.runs, "going", "events.jsonl"), "null\n");
  const before = await w.events("going");
  await assert.rejects(report("going", { type: "stage", stage: "review", state: "working" }, w.at), new RegExp(`line that can't be read \\(line ${before.length}\\): finish needs-you`));
  assert.deepEqual(await w.events("going"), before);
});

test("old runs: a run.json without stages isn't listed, but can still be noted and stopped", async (t) => {
  const w = await old(t), path = join(w.at.runs, "first", "run.json");
  const { stages, ...partial } = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify(partial));
  assert.equal(await w.listed("first"), undefined);
  await report("first", { type: "note", text: "One more." }, w.at);
  await stop("first", w.at, async () => ({ ok: true, out: '{"terminals":[]}' }));
  assert.deepEqual((await w.events("first")).slice(-2).map((l) => JSON.parse(l).type), ["note", "stop"]);
  await assert.rejects(report("first", { type: "stage", stage: stages[0], state: "working" }, w.at), TypeError);
});
