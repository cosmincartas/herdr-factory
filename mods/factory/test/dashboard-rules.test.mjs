// The Dashboard's rules that the screen's tests don't pin down.
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../runs/test/fakes.mjs";

const { OTHER, blockOf, blocks, emptyText, entries, grouped, matching, projectOf, stateOf } = await import("../dashboard.js");
const { condition, word } = await import("../run-state.js");

const run = (id, more) => ({ id, created: 1, status: "running", stages: [{ id: "fix", state: "working" }, { id: "deliver", state: "waiting" }], repo: "/r", goal: "Do " + id, ...more });
const lead = { address: "t", state: "live", status: "working", labels: { "factory.run": "w" } };

test("a state's word is the sidebar's", () => {
  for (const r of [run("w"), run("d", { status: "done" }), run("i", { status: "done", stages: [] }), run("f", { status: "failed", text: "Why" }), run("s", { status: "stopped" }), run("x")]) {
    const c = condition(r, [lead], 1e9);
    assert.equal(stateOf({ run: r, c }).split(" · ")[0], word(r, [lead], 1e9), r.id);
  }
});

test("a project by the same path, else the same repository; an unknown one matches no other", () => {
  const projects = [{ id: "a", root: "/a" }, { id: "b", root: "/b" }];
  const keys = { "/a": "/a/.git", "/a-wt": "/a/.git" };
  const of = (repo) => projectOf({ repo }, projects, (f) => keys[f] ?? null)?.id ?? null;
  assert.deepEqual(["/a-wt", "/b", "/c", undefined].map(of), ["a", "b", null, null]);
});

test("a bare repository's runs name it, and git says nothing inside it: a worktree of it still matches", () => {
  const projects = [{ id: "p", root: "/code/proj/main" }, { id: "g", root: "/code/gone" }];
  const keyOf = (f) => ({ "/code/proj/main": "/code/proj/.bare" })[f] ?? null;
  assert.equal(projectOf({ repo: "/code/proj/.bare" }, projects, keyOf)?.id, "p");
  assert.equal(projectOf({ repo: "/code/other/.bare" }, projects, keyOf), null);
});

test("runs of no project are chosen as other folders, and searched by their folder", () => {
  const list = entries([run("g", { repo: "/code/tool/.bare" })], { terminals: [], now: 1e9, projects: [], keyOf: () => null });
  assert.equal(list[0].place, "tool");
  assert.equal(matching(list, { project: OTHER, words: "goal TOOL do" }).length, 1);
});

test("cards go two to a block when there is room, and a run is found in its block", () => {
  const list = ["a", "b", "c"].map((id, i) => ({ run: run(id, { created: i }), group: "needs" }));
  const two = blocks(grouped(list), 2);
  assert.deepEqual(two.slice(1).map((b) => b.cards.map((e) => e.run.id)), [["c", "b"], ["a"]]);
  assert.deepEqual([blockOf(two, "b"), blockOf(two, "a"), blockOf(blocks(grouped(list), 1), "a"), blockOf(two, "z")], [1, 2, 3, -1]);
});

test("why the list is empty", () => {
  assert.equal(emptyText({ total: null, error: "" }), "Loading…");
  assert.equal(emptyText({ total: null, error: "no node" }), "");
  assert.equal(emptyText({ total: 3, state: "needs", project: "app", words: " x " }), "No run in app matching “x” needs you.");
});
