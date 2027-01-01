// The keys of the tree, and the late listings and git marks it drops, on views/tree.ts alone: no explorer and no
// other list.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { calls, host, onExec, settle } from "../../../shared/testing/fakes.ts";
import { clockCx } from "../../../shared/testing/clock.ts";
import { scriptedHost } from "../../../shared/testing/scripted.ts";

const { Tree } = await import("../views/tree.ts");

beforeEach(() => {
  scriptedHost();
});

/** A tree of its own, on a panel that shows /repo. */
function make() {
  const cx = host.inputCx = clockCx(), said = [];
  const place = { root: "/repo", on: null, gen: 1 }, keyboard = { typing: null, pending: null, jump: null };
  const part = new Tree({ place, keyboard, focus: cx.focus_handle(), open: (rel, focus) => said.push(["open", rel, focus]),
    preview: rel => said.push(["preview", rel]), stale: () => said.push(["stale"]),
    edit: { at: () => null, draw: () => null, create: row => said.push(["a", row?.path ?? null]),
      rename: row => said.push(["r", row?.path]), remove: row => said.push(["d", row?.path]) } });
  const scrolled = () => part.list.scroll.calls.filter(([n]) => n === "scroll_to_item").map(([, i]) => i);
  return { part, cx, place, keyboard, said, scrolled };
}

const dir = name => ({ name, dir: true }), file = name => ({ name, dir: false });
const ENTRIES = [["", [dir("a"), file(".env"), file("x.js")]], ["a", [dir("b"), file("y.js")]], ["a/b", [file("x.md")]]];
const ROWS = ["a", "a/b", "a/b/x.md", "a/y.js", ".env", "x.js"];
const MANY = [["", Array.from({ length: 40 }, (_, i) => file(`f${String(i).padStart(2, "0")}.js`))]];

/** The tree with those folders open and the cursor on row `at` (null: no cursor). */
function tree({ entries = ENTRIES, open = ["a", "a/b"], at = 0 } = {}) {
  const f = make();
  f.part.entries = new Map(entries);
  f.part.open = new Set(open);
  f.part.cursor = at === null ? null : f.part.rows()[at]?.path ?? null;
  return f;
}
const many = at => tree({ entries: MANY, open: [], at });
const paths = part => part.rows().map(r => r.path);
const at = part => paths(part).indexOf(part.cursor);

test("tree keys: j, k, the arrows, home, end and the pages move the cursor and scroll to it", () => {
  for (const [k, from, to] of [["j", 3, 4], ["down", 3, 4], ["k", 3, 2], ["up", 3, 2], ["k", 0, 0], ["j", 39, 39],
    ["home", 20, 0], ["end", 20, 39], ["shift-g", 20, 39], ["ctrl-d", 3, 18], ["pagedown", 3, 18], ["ctrl-u", 20, 5],
    ["pageup", 20, 5]]) {
    const f = many(from);
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.deepEqual([at(f.part), f.scrolled()], [to, [to]], `${k} from ${from}`);
  }
});

test("tree keys: with no cursor a key that moves lands on the top row, and the others act on it", () => {
  for (const k of ["j", "k", "ctrl-d"]) {
    const f = many(null);
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.equal(at(f.part), 0, k);
  }
  const f = tree({ at: null });
  assert.equal(f.part.key("enter", f.cx), true);
  assert.deepEqual(paths(f.part), ["a", ".env", "x.js"]);
});

test("tree keys: g then g or e goes to an end; another key only ends the wait", () => {
  for (const [k, to] of [["g", 0], ["e", 39], ["x", 7]]) {
    const f = many(7);
    assert.equal(f.part.key("g", f.cx), true);
    assert.equal(f.keyboard.pending, "g");
    assert.equal(f.part.list.gotoKey(k), true, k);
    assert.deepEqual([at(f.part), f.keyboard.pending, f.keyboard.jump], [to, null, null], k);
  }
});

test("tree keys: gw labels the rows, and a label moves the cursor to its row", () => {
  const f = many(0);
  f.part.key("g", f.cx);
  f.part.list.gotoKey("w");
  assert.equal(f.part.list.labelFor(2), "c");
  assert.equal(f.part.list.jumpKey("c"), true);
  assert.deepEqual([at(f.part), f.scrolled(), f.keyboard.jump], [2, [2], null]);
});

test("tree keys: l and right open a closed folder, then step into it; a file opens with the keyboard", async () => {
  for (const k of ["l", "right"]) {
    onExec("sh", () => ({ code: 0, stdout: "f\0y.js\0", stderr: "" }));
    const f = tree({ entries: [["", [dir("a"), file("x.js")]]], open: [] });
    assert.equal(f.part.key(k, f.cx), true, k);
    await settle();
    assert.deepEqual([paths(f.part), at(f.part), f.said], [["a", "a/y.js", "x.js"], 0, []], k);
    f.part.key(k, f.cx);
    assert.equal(at(f.part), 1, `${k} on the open folder`);
    f.part.key(k, f.cx);
    assert.deepEqual(f.said, [["open", "a/y.js", true]], k);
  }
});

test("tree keys: enter folds a folder and opens a file; o opens a file without the keyboard", () => {
  const folder = tree({ at: 1 });
  assert.equal(folder.part.key("enter", folder.cx), true);
  assert.deepEqual([paths(folder.part), at(folder.part), folder.said], [["a", "a/b", "a/y.js", ".env", "x.js"], 1, []]);
  assert.equal(folder.part.key("o", folder.cx), true, "o on a folder");
  assert.deepEqual([paths(folder.part).length, folder.said], [5, []]);

  for (const [k, focus] of [["enter", true], ["o", false]]) {
    const f = tree({ at: 3 });
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.deepEqual(f.said, [["open", "a/y.js", focus]], k);
  }
});

test("tree keys: p previews a Markdown file and nothing else", () => {
  for (const [from, said] of [[2, [["preview", "a/b/x.md"]]], [3, []], [0, []]]) {
    const f = tree({ at: from });
    assert.equal(f.part.key("p", f.cx), true, ROWS[from]);
    assert.deepEqual(f.said, said, ROWS[from]);
  }
});

test("tree keys: h and left fold an open folder, else go to the folder above", () => {
  for (const k of ["h", "left"]) {
    const open = tree({ at: 1 });
    assert.equal(open.part.key(k, open.cx), true, k);
    assert.deepEqual([paths(open.part), at(open.part)], [["a", "a/b", "a/y.js", ".env", "x.js"], 1], k);
    open.part.key(k, open.cx);
    assert.deepEqual([at(open.part), open.scrolled()], [0, [0]], `${k} on the closed folder`);

    const top = tree({ at: 5 });
    assert.equal(top.part.key(k, top.cx), true, `${k} at the top`);
    assert.deepEqual([at(top.part), paths(top.part), top.scrolled()], [5, ROWS, []], k);
  }
});

test("tree keys: . hides the dotfiles and shows them again", () => {
  const f = tree();
  assert.equal(f.part.key(".", f.cx), true);
  assert.deepEqual(paths(f.part), ["a", "a/b", "a/b/x.md", "a/y.js", "x.js"]);
  f.part.key(".", f.cx);
  assert.deepEqual(paths(f.part), ROWS);
});

test("tree keys: shift-r lists the open folders again", async () => {
  onExec("sh", () => ({ code: 0, stdout: "", stderr: "" }));
  const f = tree();
  assert.equal(f.part.key("shift-r", f.cx), true);
  await settle();
  assert.deepEqual(calls.exec.filter(c => c.command === "sh").map(c => c.args[3]), ["/repo", "/repo/a", "/repo/a/b"]);
});

test("tree keys: a, r and d ask for a file operation on the cursor's row", () => {
  for (const k of ["a", "r", "d"]) {
    const f = tree({ at: 3 });
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.deepEqual(f.said, [[k, "a/y.js"]], k);
  }
  // With no cursor, a makes the entry at the top of the checkout; r and d take the top row.
  for (const [k, on] of [["a", null], ["r", "a"], ["d", "a"]]) {
    const f = tree({ at: null });
    f.part.key(k, f.cx);
    assert.deepEqual(f.said, [[k, on]], k);
  }
});

test("tree keys: the panel's keys are left alone", () => {
  for (const k of ["/", "?", "shift-/", "escape", "q", "x", "alt-c", "ctrl-n"]) {
    const f = tree({ at: 3 });
    assert.equal(f.part.key(k, f.cx), false, k);
    assert.deepEqual([at(f.part), paths(f.part), f.said, f.scrolled()], [3, ROWS, [], []], k);
  }
});

// ---- late listings and git marks ----

const ok = stdout => ({ code: 0, stdout, stderr: "" });
const listing = names => ok(names.map(n => `f\0${n}\0`).join(""));

/** Folder listings and, unless `status` answers it, git status wait until the test answers them; rev-parse answers at
 *  once. */
function waiting(status) {
  const lists = [], statuses = [];
  const later = (into, cwd) => new Promise(answer => { into.push({ cwd, answer }); });
  onExec("sh", (_command, args) => later(lists, args[3]));
  onExec(/rev-parse/, (_command, _args, options) => ok(`${options.cwd}\n`));
  onExec(/status/, status ?? ((_command, _args, options) => later(statuses, options.cwd)));
  return { lists, statuses };
}

/** What main.ts does when the panel goes to another folder. */
function goTo(f, root) {
  f.place.root = root; f.place.gen++;
  f.part.reset("/repo");
  f.part.refresh(f.cx);
}

const ORDERS = [[0, 1], [1, 0]];

test("tree: a listing that arrives after the folder changed is dropped", async () => {
  for (const order of ORDERS) {
    scriptedHost();
    const run = waiting(() => ok("")), f = make();
    f.part.refresh(f.cx);
    await settle();
    goTo(f, "/other");
    await settle();
    assert.deepEqual(run.lists.map(l => l.cwd), ["/repo", "/other"]);
    const answers = [listing(["old.js"]), listing(["new.js"])];
    for (const i of order) {
      run.lists[i].answer(answers[i]);
      await settle();
      assert.ok(!paths(f.part).includes("old.js"), `after answer ${i}`);
      // The old refresh does not end the new one.
      if (i === 0 && order[0] === 0) assert.equal(f.part.loading, true);
    }
    assert.deepEqual([paths(f.part), f.part.loading], [["new.js"], false], `answered in order ${order}`);
  }
});

test("tree: git marks that arrive after the folder changed are dropped", async () => {
  for (const order of ORDERS) {
    scriptedHost();
    const run = waiting(), f = make();
    f.part.refresh(f.cx);
    await settle();
    run.lists[0].answer(listing(["old.js"]));
    await settle();
    goTo(f, "/other");
    await settle();
    run.lists[1].answer(listing(["new.js"]));
    await settle();
    assert.deepEqual(run.statuses.map(s => s.cwd), ["/repo", "/other"]);
    const answers = [ok(" M sub/old.js\0"), ok(" M sub/new.js\0")];
    for (const i of order) {
      run.statuses[i].answer(answers[i]);
      await settle();
      assert.ok(!f.part.marks["/repo/sub/old.js"] && !f.part.dirty.has("/repo/sub"), `after answer ${i}`);
    }
    assert.deepEqual([f.part.marks, [...f.part.dirty]], [{ "/other/sub/new.js": "M" }, ["/other/sub"]], `answered in order ${order}`);
  }
});

test("tree: a folder opened before the folder changed adds no listing and no error afterwards", async () => {
  for (const answer of [listing(["old.js"]), { code: 1, stdout: "", stderr: "gone" }]) {
    scriptedHost();
    const run = waiting(), f = tree({ entries: [["", [dir("a")]]], open: [] });
    f.part.key("l", f.cx);
    await settle();
    goTo(f, "/other");
    // The folder of the same name opens here too, before the old listing answers.
    f.part.toggle("a", f.cx);
    await settle();
    run.lists[0].answer(answer);
    await settle();
    assert.deepEqual([f.part.entries.size, f.part.error], [0, null]);
  }
});

test("tree: a root that fails to list after the folder changed shows no error in the new one", async () => {
  const run = waiting(() => ok("")), f = make();
  f.part.refresh(f.cx);
  await settle();
  goTo(f, "/other");
  await settle();
  run.lists[1].answer(listing(["new.js"]));
  await settle();
  run.lists[0].answer({ code: 1, stdout: "", stderr: "gone" });
  await settle();
  assert.deepEqual([paths(f.part), f.part.error, f.part.listNote()], [["new.js"], null, null]);
});

test("tree: a folder that fails to list after the folder changed does not close the one of the same name", async () => {
  for (const start of [f => f.part.refresh(f.cx), f => f.part.showChanged({ list: ["a"] }, f.cx)]) {
    scriptedHost();
    const run = waiting(() => ok("")), f = tree({ entries: [["", [dir("a")]]], open: ["a"] });
    start(f);
    await settle();
    const old = run.lists.find(l => l.cwd === "/repo/a");
    goTo(f, "/other");
    f.part.toggle("a", f.cx);
    await settle();
    for (const l of run.lists) {
      if (l.cwd === "/other") l.answer(ok("d\0a\0"));
      if (l.cwd === "/other/a") l.answer(listing(["new.js"]));
    }
    await settle();
    old.answer({ code: 1, stdout: "", stderr: "gone" });
    await settle();
    assert.deepEqual(paths(f.part), ["a", "a/new.js"]);
  }
});

test("tree: a reveal that ends after the folder changed shows nothing of the old folder", async () => {
  const run = waiting(() => ok("")), f = make();
  f.part.reveal("a/old.js", f.cx);
  await settle();
  goTo(f, "/other");
  await settle();
  run.lists.find(l => l.cwd === "/other").answer(listing(["new.js"]));
  await settle();
  run.lists.find(l => l.cwd === "/repo").answer(ok("d\0a\0"));
  run.lists.find(l => l.cwd === "/repo/a").answer(listing(["old.js"]));
  await settle();
  assert.deepEqual([paths(f.part), f.part.cursor, f.scrolled()], [["new.js"], null, []]);
});
