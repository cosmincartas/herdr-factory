// node --test mods/runs/test/logic.test.mjs   The rules of logic/ that no view test reaches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canStart } from "../logic/handover.ts";
import { showing } from "../logic/layout.ts";
import { finishedStages } from "../logic/run.ts";

test("showing: a block with an active child has only that one in front, also when it isn't a stack", () => {
  const node = { id: "root", active: "b", children: [{ id: "a" }, { id: "b" }] };
  assert.deepEqual([showing(node, "a"), showing(node, "b")], [false, true]);
});

test("finishedStages: newest first, the later stage first of two that ended together; one without an end ended with the run", () => {
  const stage = (id, ended, state = "done") => ({ id, state, ended });
  const ids = (stages, over) => finishedStages(stages, over, 100).map((s) => s.id);
  assert.deepEqual(ids([stage("a", 10), stage("b", 10), stage("c", 5), stage("d", null, "working")], null), ["b", "a", "c"]);
  assert.deepEqual(ids([stage("open", null), stage("late", 30)], 20), ["late", "open"], "the run ended at 20");
  assert.deepEqual(ids([stage("open", null), stage("late", 30)], null), ["open", "late"], "the run is going: now");
});

test("canStart: not while the folder is looked at", () => {
  const info = { tree: { changed: 0, isDefault: false }, missing: [] };
  const form = { goal: "Do it", chosen: "bug", book: undefined, onDefault: false };
  assert.deepEqual([canStart(info, { ...form, looking: false }), canStart(info, { ...form, looking: true })], [true, false]);
});
