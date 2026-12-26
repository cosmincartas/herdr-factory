// The Factory screen: its side menu and its X.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { all, byId, called, click, fakeCx, host, resetHost, says } from "../../runs/test/fakes.mjs";

const { default: Factory } = await import("../main.js");

function open() {
  resetHost();
  const cx = fakeCx(), view = new Factory();
  view.init({}, cx);
  return { cx, draw: () => view.render(cx) };
}
const items = (el) => all(el).filter((x) => called(x, "id")?.[0].startsWith("nav-"));
const selected = (el) => items(el).filter((x) => called(x, "bg")).map(says);

test("factory: the menu has Dashboard and Issues, and starts on Dashboard", () => {
  const { draw } = open();
  assert.deepEqual(items(draw()).map(says), ["Dashboard", "Issues"]);
  assert.deepEqual(selected(draw()), ["Dashboard"]);
  assert.equal(says(byId(draw(), "page-dashboard")), "Dashboard");
});

test("factory: a click shows that page and marks its item", () => {
  const { cx, draw } = open();
  for (const [id, label] of [["issues", "Issues"], ["dashboard", "Dashboard"]]) {
    const before = cx.redraws;
    click(draw(), "nav-" + id, cx);
    assert.equal(cx.redraws, before + 1);
    assert.deepEqual(selected(draw()), [label]);
    assert.equal(says(byId(draw(), "page-" + id)), label);
  }
});

test("factory: the X closes the screen, on every page", () => {
  const { cx, draw } = open(), closed = [];
  host.props = () => ({ overlay: "o1" });
  host.closeOverlay = (id) => closed.push(id);
  for (const id of ["dashboard", "issues"]) {
    click(draw(), "nav-" + id, cx);
    click(draw(), "close", cx);
  }
  assert.deepEqual(closed, ["o1", "o1"]);
});

test("factory: its icons exist", () => {
  for (const el of all(open().draw()).filter((x) => x.fake.tag === "svg")) assert.ok(existsSync(new URL("../../../" + el.fake.args[0], import.meta.url)), el.fake.args[0]);
});
