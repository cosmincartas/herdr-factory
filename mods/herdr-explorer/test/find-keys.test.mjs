// The keys of Find files, and the late file lists it drops, on views/find.ts alone: no explorer and no other list.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { calls, host, onExec, settle } from "../../../shared/testing/fakes.ts";
import { clockCx } from "../../../shared/testing/clock.ts";
import { scriptedHost } from "../../../shared/testing/scripted.ts";

const { FindFiles } = await import("../views/find.ts");

beforeEach(() => {
  scriptedHost();
});

/** A Find files of its own, on a panel that shows /repo. */
function make() {
  const cx = host.inputCx = clockCx(), said = [];
  const place = { root: "/repo", on: null, gen: 1 }, keyboard = { typing: null, pending: null, jump: null };
  const part = new FindFiles({ place, keyboard, focus: cx.focus_handle(), open: (rel, focus) => said.push(["open", rel, focus]),
    preview: rel => said.push(["preview", rel]), git: () => ({ marks: {}, dirty: new Set() }) });
  const scrolled = () => part.list.scroll.calls.filter(([n]) => n === "scroll_to_item").map(([, i]) => i);
  return { part, cx, place, keyboard, said, scrolled };
}

const PATHS = ["a/b/x.md", "a/x.js", "x.js"];
/** The rows those paths show as: folders first. */
const ROWS = ["a", "a/b", "a/b/x.md", "a/x.js", "x.js"];

/** Find files showing `paths` as the matches of "x", with row `at` selected. */
function find({ paths = PATHS, at = 0 } = {}) {
  const f = make();
  f.part.findQuery = f.part.fqFor = "x";
  f.part.found = paths.map(path => ({ path, hits: [], score: 1 }));
  f.part.buildFiltered();
  f.part.fsel = at;
  return f;
}
const shown = part => part.frows.map(r => r.path);
const many = Array.from({ length: 40 }, (_, i) => `f${String(i).padStart(2, "0")}.js`);

test("find keys: j, k, the arrows, home, end and the pages move the selection and scroll to it", () => {
  for (const [k, at, to] of [["j", 3, 4], ["down", 3, 4], ["k", 3, 2], ["up", 3, 2], ["k", 0, 0], ["j", 39, 39],
    ["home", 20, 0], ["end", 20, 39], ["shift-g", 20, 39], ["ctrl-d", 3, 18], ["pagedown", 3, 18], ["ctrl-u", 20, 5],
    ["pageup", 20, 5]]) {
    const f = find({ paths: many, at });
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.deepEqual([f.part.fsel, f.scrolled()], [to, [to]], `${k} from ${at}`);
  }
});

test("find keys: g then g or e goes to an end; another key only ends the wait", () => {
  for (const [k, to] of [["g", 0], ["e", 39], ["x", 7]]) {
    const f = find({ paths: many, at: 7 });
    assert.equal(f.part.key("g", f.cx), true);
    assert.equal(f.keyboard.pending, "g");
    assert.equal(f.part.list.gotoKey(k), true, k);
    assert.deepEqual([f.part.fsel, f.keyboard.pending, f.keyboard.jump], [to, null, null], k);
  }
});

test("find keys: gw labels the rows, and a label selects its row", () => {
  const f = find({ paths: many });
  f.part.key("g", f.cx);
  f.part.list.gotoKey("w");
  assert.equal(f.part.list.labelFor(2), "c");
  assert.equal(f.part.list.jumpKey("c"), true);
  assert.deepEqual([f.part.fsel, f.scrolled(), f.keyboard.jump], [2, [2], null]);
});

test("find keys: enter, l, right and o on a folder fold and unfold it, and keep it selected", () => {
  for (const k of ["enter", "l", "right", "o"]) {
    const f = find({ at: 1 });
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.deepEqual([shown(f.part), f.part.fsel, f.said], [["a", "a/b", "a/x.js", "x.js"], 1, []], k);
    f.part.key(k, f.cx);
    assert.deepEqual(shown(f.part), ROWS, k);
  }
});

test("find keys: enter, l and right on a file open it with the keyboard, o without", () => {
  for (const [k, focus] of [["enter", true], ["l", true], ["right", true], ["o", false]]) {
    const f = find({ at: 3 });
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.deepEqual(f.said, [["open", "a/x.js", focus]], k);
  }
});

test("find keys: p previews a Markdown file, and is left alone on another file or a folder", () => {
  const md = find({ at: 2 });
  assert.equal(md.part.key("p", md.cx), true);
  assert.deepEqual(md.said, [["preview", "a/b/x.md"]]);
  for (const at of [1, 3]) {
    const f = find({ at });
    assert.equal(f.part.key("p", f.cx), false, ROWS[at]);
    assert.deepEqual(f.said, [], ROWS[at]);
  }
});

test("find keys: h and left fold an open folder, else select the folder above without scrolling", () => {
  for (const k of ["h", "left"]) {
    const open = find({ at: 1 });
    assert.equal(open.part.key(k, open.cx), true, k);
    assert.deepEqual([shown(open.part), open.part.fsel], [["a", "a/b", "a/x.js", "x.js"], 1], k);

    assert.equal(open.part.key(k, open.cx), true, `${k} on the closed folder`);
    assert.deepEqual([open.part.fsel, shown(open.part).length, open.scrolled()], [0, 4, []], k);

    const file = find({ at: 3 });
    assert.equal(file.part.key(k, file.cx), true, k);
    assert.deepEqual([file.part.fsel, shown(file.part), file.scrolled()], [0, ROWS, []], k);

    const top = find({ at: 4 });
    assert.equal(top.part.key(k, top.cx), false, `${k} at the top`);
    assert.equal(top.part.fsel, 4, k);
  }
});

test("find keys: the tree's and the panel's keys are left alone", () => {
  for (const k of [".", "shift-r", "a", "r", "d", "/", "?", "shift-/", "escape", "q", "x", "alt-c"]) {
    const f = find({ at: 3 });
    assert.equal(f.part.key(k, f.cx), false, k);
    assert.deepEqual([f.part.fsel, shown(f.part), f.said, f.scrolled()], [3, ROWS, [], []], k);
  }
});

test("find keys: with no matches the keys that move and open are taken and nothing happens", () => {
  for (const k of ["j", "end", "enter", "l", "o"]) {
    const f = find({ paths: [] });
    assert.equal(f.part.key(k, f.cx), true, k);
    assert.deepEqual([f.part.fsel, f.said], [0, []], k);
  }
  for (const k of ["p", "h"]) {
    const f = find({ paths: [] });
    assert.equal(f.part.key(k, f.cx), false, k);
  }
});

test("find keys: while typing the arrows, ctrl-n, ctrl-p and the pages move; letters and enter type", () => {
  for (const [k, at, to] of [["down", 3, 4], ["ctrl-n", 3, 4], ["up", 3, 2], ["ctrl-p", 3, 2], ["pagedown", 3, 18],
    ["pageup", 20, 5]]) {
    const f = find({ paths: many, at });
    assert.equal(f.part.typingKey(k), true, k);
    assert.deepEqual([f.part.fsel, f.scrolled()], [to, [to]], k);
  }
  for (const k of ["j", "k", "l", "o", "h", "p", "g", "home", "end", "ctrl-d", "ctrl-u", "enter", "escape", "alt-c"]) {
    const f = find({ paths: many, at: 3 });
    assert.equal(f.part.typingKey(k), false, k);
    assert.deepEqual([f.part.fsel, f.keyboard.pending, f.said], [3, null, []], k);
  }
});

test("find keys: enter in the input opens the selected file, shift-enter without the keyboard", () => {
  for (const shift of [false, true]) {
    const f = find({ at: 3 });
    f.part.findInput.tell("submit", { shift });
    assert.deepEqual(f.said, [["open", "a/x.js", !shift]], `shift ${shift}`);
  }
});

// ---- late file lists ----

/** Every file list waits until the test answers it. */
function listings() {
  const runs = [];
  onExec((command, args) => String(args[1]).includes("rg --files"), (command, args, options) =>
    new Promise(done => { runs.push({ cwd: options.cwd, answer: paths => done({ code: 0, stdout: paths.map(p => `${p}\0`).join(""), stderr: "" }) }); }));
  return runs;
}

/** Find files with `query` typed, its first file list still to come. */
async function typed(query) {
  const f = make(), runs = listings();
  host.quietSet = false;
  f.part.findInput.set_value(query);
  await settle();
  return { ...f, runs };
}

test("find: a typed query lists the checkout's files once, and later queries filter that list", async () => {
  const f = await typed("alp");
  f.runs[0].answer(["alpha.js", "beta.js"]);
  await settle();
  assert.deepEqual([shown(f.part), f.runs.map(r => r.cwd), calls.exec.length], [["alpha.js"], ["/repo"], 1]);

  f.part.findInput.set_value("bet");
  await settle();
  assert.deepEqual([shown(f.part), calls.exec.length], [["beta.js"], 1]);
});

test("find: a file list that arrives after the query changed is filtered by the new query", async () => {
  const f = await typed("alpha");
  f.part.findInput.set_value("beta");
  f.runs[0].answer(["alpha.js", "beta.js"]);
  await settle();
  assert.deepEqual([shown(f.part), f.runs.length], [["beta.js"], 1]);
});

test("find: a file list that arrives after the folder changed is dropped", async () => {
  for (const order of [[0, 1], [1, 0]]) {
    scriptedHost();
    const f = await typed("js");
    // What main.ts does on a folder change with a query that shows.
    f.place.root = "/other"; f.place.gen++;
    f.part.reset();
    f.part.ensureFiles(f.cx);
    await settle();
    assert.deepEqual(f.runs.map(r => r.cwd), ["/repo", "/other"]);
    const answers = [["old.js"], ["new.js"]];
    for (const i of order) {
      f.runs[i].answer(answers[i]);
      await settle();
      assert.ok(!shown(f.part).includes("old.js"), `after answer ${i}`);
    }
    // A further query reads the list that is kept.
    f.part.findInput.set_value("j");
    await settle();
    assert.deepEqual([shown(f.part), f.runs.length], [["new.js"], 2], `answered in order ${order}`);
  }
});
