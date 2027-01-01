// views/list.ts alone: how a list of rows moves, jumps and takes a click, over an owner that only counts and selects.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { called, lists } from "../../../shared/testing/fakes.ts";
import { scriptedHost } from "../../../shared/testing/scripted.ts";

const { RowList } = await import("../views/list.ts");
const { h_flex } = await import("gpui-base");

beforeEach(() => {
  scriptedHost();
});

/** A list over `count` rows. `clamped`: its owner selects the nearest row, even row 0 of none, as Find files and Search
 *  do; else, as the tree, nothing when there is no such row. */
function list({ count = 40, name = "find", clamped = name !== "tree" } = {}) {
  const keyboard = { typing: null, pending: null, jump: null }, asked = [];
  const select = i => {
    asked.push(i);
    if (clamped) return Math.max(0, Math.min(count - 1, i));
    return i >= 0 && i < count ? i : -1;
  };
  const part = new RowList(name, keyboard, { count: () => count, select });
  const scrolled = () => part.scroll.calls.filter(([n]) => n === "scroll_to_item").map(([, i]) => i);
  return { part, keyboard, asked, scrolled };
}

/** Where key `k` takes a list from row `at`. */
function moved(method, k, at, options) {
  const l = list(options);
  assert.equal(l.part[method](k, at), true, `${k} is taken`);
  assert.deepEqual(l.scrolled(), l.asked.slice(-1), "the list scrolls to what was selected");
  return l.asked.at(-1);
}

test("list: the keys that move, from a selected row, stopping at both ends", () => {
  for (const [k, at, to] of [["j", 3, 4], ["down", 3, 4], ["k", 3, 2], ["up", 3, 2], ["k", 0, 0], ["j", 39, 39],
    ["home", 20, 0], ["end", 20, 39], ["shift-g", 20, 39], ["ctrl-d", 3, 18], ["pagedown", 3, 18], ["ctrl-d", 30, 39],
    ["ctrl-u", 20, 5], ["pageup", 20, 5], ["ctrl-u", 5, 0]]) {
    assert.equal(moved("moveKey", k, at), to, `${k} from ${at}`);
  }
});

test("list: with no row selected the keys that step land on the top row, end on the last", () => {
  for (const k of ["j", "down", "k", "up", "ctrl-d", "pagedown", "ctrl-u", "pageup", "home"]) {
    assert.equal(moved("moveKey", k, -1, { name: "tree" }), 0, k);
  }
  assert.equal(moved("moveKey", "end", -1, { name: "tree" }), 39);
});

test("list: with no rows nothing is scrolled to, unless the owner still selects row 0", () => {
  const tree = list({ count: 0, name: "tree" });
  for (const k of ["j", "end", "home"]) tree.part.moveKey(k, -1);
  assert.deepEqual(tree.scrolled(), []);

  const find = list({ count: 0 });
  find.part.moveKey("j", 0);
  assert.deepEqual(find.scrolled(), [0]);
});

test("list: g waits for the next key; other keys are left alone", () => {
  const { part, keyboard, asked } = list();
  assert.equal(part.moveKey("g", 3), true);
  assert.equal(keyboard.pending, "g");
  for (const k of ["x", "enter", "/", "escape", "ctrl-n"]) assert.equal(part.moveKey(k, 3), false, k);
  assert.deepEqual(asked, []);
});

test("list: while its input has the keyboard only the arrows, ctrl-n, ctrl-p and the pages move", () => {
  for (const [k, at, to] of [["down", 3, 4], ["ctrl-n", 3, 4], ["up", 3, 2], ["ctrl-p", 3, 2], ["pagedown", 3, 18],
    ["pageup", 20, 5]]) {
    assert.equal(moved("typingKey", k, at), to, k);
  }
  const { part, asked } = list();
  for (const k of ["j", "k", "g", "home", "end", "ctrl-d", "enter"]) assert.equal(part.typingKey(k, 3), false, k);
  assert.deepEqual(asked, []);
});

test("list: after g, g is the top, e the end, and any other key only ends the wait", () => {
  for (const [k, want] of [["g", [0]], ["e", [39]], ["x", []], ["escape", []]]) {
    const { part, keyboard, asked } = list();
    keyboard.pending = "g";
    assert.equal(part.gotoKey(k), true, k);
    assert.equal(keyboard.pending, null, k);
    assert.deepEqual(asked, want, k);
    assert.equal(keyboard.jump, null, k);
  }
});

test("list: gw labels the rows on screen, one letter each, and a label selects its row", () => {
  const { part, keyboard, asked, scrolled } = list();
  part.scroll.set_viewport(240).set_offset(120);  // rows 5 to 14
  part.gotoKey("w");
  assert.equal(part.jumping(), true);
  assert.deepEqual([4, 5, 14, 15].map(i => part.labelFor(i)), [null, "a", "j", null]);

  assert.equal(part.jumpKey("c"), true);
  assert.equal(keyboard.jump, null);
  assert.deepEqual([asked, scrolled()], [[7], [7]]);
});

test("list: more rows than letters take two, and the first leaves the second to type", () => {
  const { part, keyboard, asked } = list({ count: 100 });
  part.scroll.set_viewport(30 * 24).set_offset(0);
  part.gotoKey("w");
  assert.deepEqual([part.labelFor(0), part.labelFor(26)], ["aa", "ba"]);

  assert.equal(part.jumpKey("b"), true);
  assert.deepEqual([part.labelFor(0), part.labelFor(26), asked], [null, "a", []]);
  part.jumpKey("b");
  assert.deepEqual([keyboard.jump, asked], [null, [27]]);
});

test("list: a key that is no label takes the labels away and selects nothing", () => {
  for (const k of ["z", "escape", "1"]) {
    const { part, keyboard, asked } = list();
    part.scroll.set_viewport(240).set_offset(0);
    part.gotoKey("w");
    assert.equal(part.jumpKey(k), true, k);
    assert.deepEqual([keyboard.jump, asked], [null, []], k);
  }
});

test("list: a label whose row has gone selects nothing in a list that has no nearest row", () => {
  const keyboard = { typing: null, pending: null, jump: null };
  let count = 3;
  const part = new RowList("tree", keyboard, { count: () => count, select: i => (i < count ? i : -1) });
  part.gotoKey("w");
  count = 1;
  part.jumpKey("c");
  assert.equal(part.scroll.calls.filter(([n]) => n === "scroll_to_item").length, 0);
});

test("list: search results and an empty list get no labels", () => {
  for (const options of [{ name: "search" }, { count: 0 }]) {
    const { part, keyboard } = list(options);
    part.gotoKey("w");
    assert.equal(keyboard.jump, null, JSON.stringify(options));
  }
});

test("list: the labels are drawn only on the list they are for", () => {
  const { part, keyboard } = list();
  part.gotoKey("w");
  const other = new RowList("tree", keyboard, { count: () => 3, select: i => i });
  assert.deepEqual([other.jumping(), other.labelFor(0)], [false, null]);
});

/** The list drawn with `rows`, and a press `fromRight` px inside its right edge. */
function drawn(rows, options) {
  const l = list(options), clicked = [];
  const el = l.part.draw(h_flex(), { rows, sizes: 24, onClick: key => clicked.push(key), build: () => [] });
  const press = fromRight => called(el, "on_mouse_down")[1]({ bounds: { width: 300 }, local_position: { x: 300 - fromRight } });
  return { ...l, el, clicked, press };
}

test("list: a press by the right edge is on a Markdown row's eye, once", () => {
  const md = { path: "a.md", name: "a.md", depth: 0, dir: false };
  const { part, press } = drawn([md]);
  assert.equal(part.onEye(md), false, "no press yet");
  press(30);
  assert.equal(part.onEye(md), true);
  assert.equal(part.onEye(md), false, "the press is used up");
  press(31);
  assert.equal(part.onEye(md), false);
  press(10);
  assert.equal(part.onEye({ ...md, name: "a.js" }), false);
  press(10);
  assert.equal(part.onEye({ ...md, dir: true }), false);
});

test("list: one virtual list, keyed by key or path, tracking the list's scroll handle", () => {
  const { part, el, clicked } = drawn([{ path: "a" }, { path: "b", key: "k:b" }], { name: "tree" });
  const [vlist] = lists(el);
  const [id, count, sizes, keyOf] = vlist.fake.args;
  assert.deepEqual([id, count, sizes, keyOf(0), keyOf(1)], ["herdr-explorer-tree-rows", 2, 24, "a", "k:b"]);
  assert.equal(called(vlist, "track_scroll")[0], part.scroll);
  called(vlist, "on_item_click")[0]("k:b", {});
  assert.deepEqual(clicked, ["k:b"]);
});
