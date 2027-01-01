// The question form without the rest of the pane: picking, moving between the questions, sending, the text boxes, and
// that its keys do nothing while the form itself doesn't have the keyboard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, host, resetHost, says } from "../../../shared/testing/fakes.ts";

const { QuestionForm } = await import("../views/question.ts");
const { Transcript } = await import("../logic/transcript.ts");

const choice = (value) => ({ const: value, title: value.toUpperCase() });
const schema = {
  properties: {
    color: { type: "string", title: "Color", oneOf: ["red", "green", "blue"].map(choice) },
    parts: { type: "array", title: "Parts", items: { anyOf: ["a", "b", "c"].map(choice) } },
    parts_custom: { type: "string", title: "Other" },
    name: { type: "string", title: "Name" },
  },
  required: ["name"],
};

/** A form with this question open, and what it sends. */
function world() {
  resetHost({ quietSet: true });
  const cx = fakeCx(), t = host.theme(), transcript = new Transcript();
  transcript.apply({ t: "question", id: "q1", message: "Tell me", schema });
  const w = { cx, t, transcript, sent: [], done: 0, size: null, focus: cx.focus_handle() };
  const form = new QuestionForm({ transcript, focus: w.focus, send: (msg) => { w.sent.push(msg); return true; }, size: () => w.size, done: () => { w.done++; } });
  const draw = () => form.draw(t);
  return Object.assign(w, {
    form, draw,
    open: () => { form.syncAsk(transcript.pendingQuestion); return w; },
    key: (keystroke) => called(byId(draw(), "ask-q1"), "on_key_down")[0]({ keystroke }, cx),
    press: (id) => click(byId(draw(), id), id, cx),
    type: (key, text) => form.ask.inputs.get(key).set_value(text),
    enter: (key, e = {}) => form.ask.inputs.get(key).tell("submit", e, cx),
  });
}

test("the open question takes the keyboard once", () => {
  const w = world();
  assert.equal(w.draw(), null);
  assert.equal(w.form.open, false);
  w.open();
  assert.equal(w.form.open, true);
  // Herdr gives on_key_down the keys only of an element that tracks the focused handle.
  const keyed = all(w.draw()).filter((el) => called(el, "on_key_down"));
  assert.deepEqual(keyed.map((el) => called(el, "id")[0]), ["ask-q1"]);
  assert.equal(called(keyed[0], "track_focus")?.[0], w.focus);
  assert.equal(w.focus.focusCalls, 1);
  const ask = w.form.ask;
  w.open();
  assert.equal(w.form.ask, ask);
  assert.equal(w.focus.focusCalls, 1);
});

test("a number picks: one choice goes on to the next question, several stay and toggle", () => {
  const w = world().open();
  w.key("2");
  assert.deepEqual([w.form.ask.picks.color, w.form.ask.active], ["green", 1]);
  w.key("1");
  w.key("3");
  assert.deepEqual([w.form.ask.picks.parts, w.form.ask.active], [["a", "c"], 1]);
  w.key("1");
  assert.deepEqual(w.form.ask.picks.parts, ["c"]);
  const redraws = w.cx.redraws;
  w.key("7");
  assert.deepEqual([w.form.ask.picks.parts, w.form.ask.active, w.cx.redraws], [["c"], 1, redraws]);
});

test("a click picks and gives the form the keyboard", () => {
  const w = world().open();
  w.focus.focused = false;
  w.press("asko-0-1");
  assert.deepEqual([w.form.ask.picks.color, w.form.ask.active, w.focus.focused], ["green", 0, true]);
});

test("the keys, the tabs, Back and Next move between the questions and stop at both ends", () => {
  const w = world().open();
  const at = (act) => { act(); return w.form.ask.active; };
  assert.equal(at(() => w.key("left")), 0);
  assert.equal(at(() => w.key("right")), 1);
  assert.equal(at(() => w.key("l")), 2);
  assert.equal(at(() => w.key("right")), 2);
  assert.equal(at(() => w.key("left")), 1);
  assert.equal(at(() => w.key("h")), 0);
  assert.equal(at(() => w.press("askt-2")), 2);
  assert.equal(at(() => w.press("btn-ask-back")), 1);
  assert.equal(at(() => w.press("btn-ask-next")), 2);
  w.press("askt-0");
  assert.equal(at(() => w.key("enter")), 1);
});

test("Enter on the last question sends the picks and the typed text, once the required one has an answer", () => {
  const w = world().open();
  w.key("2");
  w.key("1");
  w.type("parts_custom", " mine ");
  w.press("askt-2");
  w.key("enter");
  assert.deepEqual(w.sent, []);
  assert.match(says(w.draw()), /Still needs an answer: Name/);
  w.press("askt-0");
  w.form.answerAsk("accept", w.cx);
  assert.equal(w.form.ask.active, 2, "the missing one's tab shows");
  w.type("name", "Jo");
  w.key("enter");
  assert.deepEqual(w.sent, [{ t: "answer", id: "q1", action: "accept", content: { color: "green", parts: ["a"], parts_custom: "mine", name: "Jo" } }]);
});

test("Escape and Skip decline", () => {
  const w = world().open();
  w.key("escape");
  w.press("btn-ask-skip");
  const declined = { t: "answer", id: "q1", action: "decline" };
  assert.deepEqual(w.sent, [declined, declined]);
});

test("its keys do nothing while the form doesn't have the keyboard", () => {
  const w = world().open();
  w.focus.focused = false;
  const redraws = w.cx.redraws;
  for (const k of ["1", "right", "enter", "escape"]) w.key(k);
  assert.deepEqual([w.form.ask.picks.color, w.form.ask.active, w.sent, w.cx.redraws], [undefined, 0, [], redraws]);
});

test("Enter in a text box goes on or sends; with shift it doesn't", () => {
  const w = world().open();
  w.press("askt-1");
  w.enter("parts_custom", { shift: true });
  assert.equal(w.form.ask.active, 1);
  w.enter("parts_custom");
  assert.equal(w.form.ask.active, 2);
  w.type("name", "Jo");
  w.enter("name", { shift: true });
  assert.deepEqual(w.sent, []);
  w.enter("name");
  assert.deepEqual(w.sent.map((m) => m.action), ["accept"]);
});

test("a closed question lets its text boxes go and gives the keyboard back once", () => {
  const w = world();
  w.form.syncAsk(null);
  assert.equal(w.done, 0);
  w.open();
  const released = [];
  for (const [key, box] of w.form.ask.inputs) box.release = () => released.push(key);
  w.form.syncAsk(null);
  w.form.syncAsk(null);
  assert.deepEqual([released, w.done, w.form.open, w.draw()], [["parts_custom", "name"], 1, false, null]);
});

test("an answered tab has a ✓, and the form takes at most 60% of the pane as it is at the draw", () => {
  const w = world().open();
  const tab = () => says(byId(w.draw(), "askt-0"));
  const height = () => called(byId(w.draw(), "ask-q1"), "max_h")[0];
  assert.doesNotMatch(tab(), /✓/);
  w.key("1");
  assert.match(tab(), /✓/);
  assert.equal(height(), 384);
  w.size = { width: 800, height: 1000 };
  assert.equal(height(), 600);
});

test("a press on the form's buttons goes on to the pane", () => {
  const w = world().open();
  for (const id of ["btn-ask-skip", "btn-ask-next"]) assert.equal(called(byId(w.draw(), id), "on_mouse_down"), undefined, id);
});
