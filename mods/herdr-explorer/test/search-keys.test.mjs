// The keys of Search, on views/search.ts alone: no explorer and no other list.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { calls, host, settle } from "../../../shared/testing/fakes.ts";
import { clockCx } from "../../../shared/testing/clock.ts";
import { scriptedHost } from "../../../shared/testing/scripted.ts";

const { Search } = await import("../views/search.ts");

beforeEach(() => {
  scriptedHost();
});

/** `files` files of one match each: a file row, then its match row. */
const results = files => ({
  total: files, truncated: false,
  files: Array.from({ length: files }, (_, i) => ({ path: `src/f${i}.js`, matches: [{ line: i + 1, col: 1, text: "needle", ranges: [[0, 6]] }] })),
});

/** A Search of its own, over `files` results with row `at` selected. */
function search({ files = 20, at = 0 } = {}) {
  const cx = host.inputCx = clockCx(), opened = [];
  const place = { root: "/repo", on: null, gen: 1 }, keyboard = { typing: null, pending: null, jump: null };
  const part = new Search({ place, keyboard, open: (rel, focus, _cx, match) => opened.push([rel, focus, match?.line]) });
  part.results = files === null ? null : results(files);
  part.ssel = at;
  const scrolled = () => part.list.scroll.calls.filter(([n]) => n === "scroll_to_item").map(([, i]) => i);
  return { part, cx, keyboard, opened, scrolled };
}

/** The queries, with their flags, that ran rg. */
const searches = () => calls.exec.filter(c => c.args[1]?.startsWith('rg "$@"')).map(c => c.args.slice(3));

const MOVES = [["j", 3, 4], ["down", 3, 4], ["k", 3, 2], ["up", 3, 2], ["k", 0, 0], ["j", 39, 39], ["home", 20, 0],
  ["end", 20, 39], ["shift-g", 20, 39], ["ctrl-d", 3, 18], ["pagedown", 3, 18], ["ctrl-u", 20, 5], ["pageup", 20, 5]];

test("search keys: j, k, the arrows, home, end and the pages move the selection and scroll to it", () => {
  for (const [k, at, to] of MOVES) {
    const s = search({ at });
    assert.equal(s.part.key(k, s.cx), true, k);
    assert.deepEqual([s.part.ssel, s.scrolled()], [to, [to]], `${k} from ${at}`);
  }
});

test("search keys: g then g or e goes to an end; w labels nothing; another key only ends the wait", () => {
  for (const [k, to] of [["g", 0], ["e", 39], ["w", 7], ["x", 7]]) {
    const s = search({ at: 7 });
    assert.equal(s.part.key("g", s.cx), true);
    assert.equal(s.keyboard.pending, "g");
    assert.equal(s.part.list.gotoKey(k), true, k);
    assert.deepEqual([s.part.ssel, s.keyboard.pending, s.keyboard.jump], [to, null, null], k);
  }
});

test("search keys: enter, l and right on a file row fold and unfold its matches, and keep it selected", () => {
  for (const k of ["enter", "l", "right", "o"]) {
    const s = search({ at: 2 });
    assert.equal(s.part.key(k, s.cx), true, k);
    assert.deepEqual([s.part.resultRows().length, s.part.ssel, s.opened], [39, 2, []], k);
    s.part.key(k, s.cx);
    assert.equal(s.part.resultRows().length, 40, k);
  }
});

test("search keys: enter, l and right on a match open it with the keyboard, o without", () => {
  for (const [k, focus] of [["enter", true], ["l", true], ["right", true], ["o", false]]) {
    const s = search({ at: 5 });
    assert.equal(s.part.key(k, s.cx), true, k);
    assert.deepEqual(s.opened, [["src/f2.js", focus, 3]], k);
  }
});

test("search keys: with no results the keys are taken and nothing happens", () => {
  for (const k of ["enter", "l", "o", "j", "end"]) {
    const s = search({ files: null });
    assert.equal(s.part.key(k, s.cx), true, k);
    assert.deepEqual([s.part.ssel, s.opened], [0, []], k);
  }
});

test("search keys: h, p and the panel's keys are left alone", () => {
  for (const k of ["h", "left", "p", ".", "a", "r", "d", "/", "?", "shift-/", "escape", "q", "x", "alt-c"]) {
    const s = search({ at: 1 });
    assert.equal(s.part.key(k, s.cx), false, k);
    assert.deepEqual([s.part.ssel, s.part.resultRows().length, s.opened, s.scrolled()], [1, 40, [], []], k);
  }
});

test("search keys: while typing the arrows, ctrl-n, ctrl-p and the pages move; letters and enter type", () => {
  for (const [k, at, to] of [["down", 3, 4], ["ctrl-n", 3, 4], ["up", 3, 2], ["ctrl-p", 3, 2], ["pagedown", 3, 18],
    ["pageup", 20, 5]]) {
    const s = search({ at });
    assert.equal(s.part.typingKey(k, s.cx), true, k);
    assert.deepEqual([s.part.ssel, s.scrolled()], [to, [to]], k);
  }
  for (const k of ["j", "k", "l", "o", "h", "g", "home", "end", "ctrl-d", "ctrl-u", "enter", "escape"]) {
    const s = search({ at: 3 });
    assert.equal(s.part.typingKey(k, s.cx), false, k);
    assert.deepEqual([s.part.ssel, s.keyboard.pending, s.opened], [3, null, []], k);
  }
});

test("search keys: alt-c, alt-w and alt-r switch match case, whole word and regex, and search again", async () => {
  for (const [k, flag, added] of [["alt-c", "--ignore-case", false], ["alt-w", "--word-regexp", true], ["alt-r", "--fixed-strings", false]]) {
    scriptedHost();
    const s = search();
    s.part.searchInput.set_value("needle");
    for (const on of [true, false]) {
      assert.equal(s.part.typingKey(k, s.cx), true, k);
      s.cx.advance(200);
      await settle();
      assert.equal(searches().at(-1).includes(flag), on === added, `${k} ${on ? "on" : "off"}: ${flag}`);
    }
    assert.equal(searches().length, 2, k);
  }
});

test("search keys: enter in an input opens the selected match, shift-enter without the keyboard", () => {
  for (const input of ["searchInput", "includeInput", "excludeInput"]) {
    for (const shift of [false, true]) {
      const s = search({ at: 1 });
      s.part[input].tell("submit", { shift });
      assert.deepEqual(s.opened, [["src/f0.js", !shift, 1]], `${input}, shift ${shift}`);
    }
  }
});
