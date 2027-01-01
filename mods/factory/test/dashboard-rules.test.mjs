// The Dashboard's rules that the screen's tests don't pin down.
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../../shared/testing/fakes.ts";

const { OTHER, columns, emptyText, entries, matching, projectOf, runbooksOf, stateOf } = await import("../logic/dashboard.ts");
const { condition, word } = await import("../../../shared/runs/state.ts");

const run = (id, more) => ({ id, created: 1, status: "running", stages: [{ id: "fix", state: "working" }, { id: "deliver", state: "waiting" }], repo: "/r", goal: "Do " + id, ...more });
const lead = { address: "t", state: "live", status: "working", labels: { "factory.run": "w" } };

test("a state's word is the sidebar's", () => {
  for (const r of [run("w"), run("d", { status: "done" }), run("i", { status: "done", stages: [] }), run("f", { status: "failed", text: "Why" }), run("s", { status: "stopped" }), run("x")]) {
    const [e] = entries([r], { terminals: [lead], now: 1e9, projects: [], keyOf: () => null });
    const sidebar = condition(r, [lead], 1e9).kind === "needs" ? "fix" : word(r, [lead], 1e9); // a card has the question itself
    assert.equal(stateOf(e).split(" · ")[0], sidebar, r.id);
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

test("a repository of no project is named by what follows the last slash, a backslash with it", () => {
  const repos = ["/code/client\\api/.bare", "/code/client\\api", "/code/tool/.git/", "/code/tool//", "/", "/.git", undefined];
  assert.deepEqual(of(repos.map((repo, i) => run("r" + i, { repo }))).map((e) => e.place), ["client\\api", "client\\api", "tool", "tool", "", "", ""]);
});

const of = (runs) => entries(runs, { terminals: [lead], now: 1e9, projects: [], keyOf: () => null });

test("a column per state: Ready to push is done with a deliver stage and a worktree, else Ended", () => {
  const list = of([
    run("w"), run("x"), // x has no terminal
    run("p", { status: "done" }), run("g", { status: "done", gone: true }), run("i", { status: "done", stages: [] }),
    run("f", { status: "failed" }), run("s", { status: "stopped" }),
  ]);
  const board = Object.fromEntries(columns(list).map((c) => [c.id, c.entries.map((e) => e.run.id).sort()]));
  assert.deepEqual(board, { needs: [], working: ["w"], ready: ["p"], ended: ["f", "g", "i", "s", "x"] });
});

test("Ended holds back all but 10 cards", () => {
  const list = of(Array.from({ length: 12 }, (_, i) => run("e" + i, { status: "stopped", ended: i })));
  const last = (all) => columns(list, all).at(-1);
  assert.deepEqual([last().entries.length, last().cards.length, last(true).cards.length], [12, 10, 12]);
  assert.deepEqual(last().cards.slice(0, 2).map((e) => e.run.id), ["e11", "e10"]);
});

test("runbooks: one each, by the newest run's title; a filter by one", () => {
  const list = of([run("a", { runbook: "bug", runbookTitle: "Old", created: 1 }), run("b", { runbook: "bug", runbookTitle: "Fix a bug", created: 2 }), run("c", { runbook: "docs" }), run("d")]);
  assert.deepEqual(runbooksOf(list), [["docs", "docs"], ["bug", "Fix a bug"]]);
  assert.deepEqual(matching(list, { runbook: "bug" }).map((e) => e.run.id), ["a", "b"]);
});

test("why the board is empty", () => {
  assert.equal(emptyText({ total: null, error: "" }), "Loading…");
  assert.equal(emptyText({ total: null, error: "no node" }), "");
  assert.equal(emptyText({ total: 3, project: "app", runbook: "Fix a bug", words: " x " }), "No runs in app with the runbook “Fix a bug” matching “x”.");
});
