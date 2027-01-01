// The composer without the rest of the pane: Enter sends, the `/` list's keys, Tab for the suggested message, the attached
// pictures, and Send or Stop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, called, click, fakeCx, host, resetHost, settle } from "../../../shared/testing/fakes.ts";
import { press } from "./keys.mjs";

const { Composer } = await import("../views/composer.ts");
const { Transcript } = await import("../logic/transcript.ts");

const commands = [{ name: "clear" }, { name: "compact", input: { hint: "what to keep" } }];

/** A composer in a session with two commands, and what it sends. */
function world(more) {
  resetHost({ quietSet: true, ...more });
  const cx = fakeCx(), t = host.theme(), transcript = new Transcript(), bound = [];
  cx.bind_keys = (list) => { bound.push(...list); return list.length; };
  const update = (u) => transcript.apply({ t: "update", update: u });
  update({ sessionUpdate: "available_commands_update", availableCommands: commands });
  const w = { cx, t, transcript, update, bound, sent: [], connected: true, live: true, working: 0, asking: false, stops: 0, followed: 0 };
  const composer = new Composer({
    transcript, send: (msg) => { w.sent.push(msg); return w.connected; }, live: () => w.live, working: () => w.working,
    asking: () => w.asking, stop: () => { w.stops++; }, sent: () => { w.followed++; },
  });
  composer.bindKeys(cx);
  const draw = () => composer.draw(t, null, null);
  const box = () => byId(draw(), "composer-box");
  return Object.assign(w, {
    composer, draw, box,
    type: (text) => { composer.input.set_value(text); composer.input.tell("change", {}, cx); },
    enter: (e = {}) => composer.input.tell("submit", e, cx),
    press: (key) => press(box(), bound, key, cx),
    click: (id) => click(draw(), id, cx),
    text: () => composer.input.value(),
    slash: () => byId(draw(), "slash"),
    contexts: () => box().fake.calls.filter(([k]) => k === "key_context").map(([, c]) => c),
  });
}
const prompt = (text, images = []) => ({ t: "prompt", text, images });

test("Enter sends the text without the spaces at the end and empties the field", () => {
  const w = world();
  w.type("  hello  \n");
  w.enter();
  assert.deepEqual(w.sent, [prompt("  hello")]);
  assert.deepEqual([w.text(), w.followed], ["", 1]);
});

test("Shift+Enter and an empty field send nothing; without a connection the text stays", () => {
  const w = world();
  w.enter();
  w.type("hello");
  w.enter({ shift: true });
  assert.deepEqual(w.sent, []);
  w.connected = false;
  w.composer.attach(["/a/one.png"]);
  w.enter();
  assert.deepEqual([w.text(), w.composer.attachments, w.followed], ["hello", ["/a/one.png"], 0]);
});

test("attached pictures go with the message and are gone after it", () => {
  const w = world();
  w.composer.attach(["/a/one.png", "/a/two.JPG", "/a/one.png", "/a/notes.txt"]);
  assert.deepEqual(w.composer.attachments, ["/a/one.png", "/a/two.JPG"]);
  w.click("attx-0");
  w.type("look");
  w.enter();
  assert.deepEqual(w.sent, [prompt("look", ["/a/two.JPG"])]);
  assert.deepEqual(w.composer.attachments, []);
  assert.equal(byId(w.draw(), "att-0"), null);
});

test("the / list is there, and its keys bound, only while a command is being typed", () => {
  const w = world();
  w.type("/c");
  assert.ok(w.slash());
  assert.ok(byId(w.draw(), "slash-clear"));
  assert.deepEqual(w.contexts(), ["AcpSlash"]);
  w.type("hello");
  assert.equal(w.slash(), null);
  assert.deepEqual(w.contexts(), []);
  assert.equal(w.press("down"), false);
});

// Three commands that fit "/c": with two, up and down would land on the same one.
const three = [...commands, { name: "context" }];
function listed() {
  const w = world();
  w.update({ sessionUpdate: "available_commands_update", availableCommands: three });
  w.type("/c");
  return w;
}

test("up, down, ctrl-n and ctrl-p move the highlight, wrap and scroll to it", () => {
  const w = listed();
  const selected = () => three.filter(({ name }) => called(byId(w.draw(), `slash-${name}`), "bg")?.[0] === w.t.selected).map((x) => x.name);
  const at = (key) => {
    assert.equal(w.press(key), true);
    assert.deepEqual(selected(), [three[w.composer.slashScroll.at].name]);
    return w.composer.slashScroll.at;
  };
  assert.deepEqual(selected(), ["clear"]);
  for (const [down, up] of [["down", "up"], ["ctrl-n", "ctrl-p"]]) {
    assert.deepEqual([down, down, down].map(at), [1, 2, 0]);
    assert.deepEqual([up, up, up].map(at), [2, 1, 0]);
  }
});

test("Enter and Tab take the highlighted command, not the first", () => {
  const entered = listed();
  entered.press("down");
  entered.press("down");
  entered.enter();
  assert.deepEqual(entered.sent, [prompt("/context")]);
  const tabbed = listed();
  tabbed.press("down");
  tabbed.press("tab");
  assert.deepEqual([tabbed.text(), tabbed.sent], ["/compact ", []]);
});

test("Enter on a command without input sends it, on one with input it completes it first", () => {
  const w = world();
  w.type("/cl");
  w.enter();
  assert.deepEqual(w.sent, [prompt("/clear")]);
  w.type("/comp");
  w.enter();
  assert.deepEqual([w.text(), w.sent.length], ["/compact ", 1]);
  w.type("/compact");
  w.enter();
  assert.deepEqual(w.sent.at(-1), prompt("/compact"));
});

test("Tab and a click complete a command and never send it", () => {
  for (const choose of [(w) => assert.equal(w.press("tab"), true), (w) => w.click("slash-compact")]) {
    const w = world();
    w.type("/comp");
    choose(w);
    assert.deepEqual([w.text(), w.sent, w.composer.input.selected, w.composer.input.focused], ["/compact ", [], { start: 9, end: 9 }, true]);
    assert.deepEqual(w.composer.input.tokens().map((s) => s.token.text), ["/compact"]);
  }
  const w = world();
  w.type("/cl");
  w.press("tab");
  assert.deepEqual([w.text(), w.sent], ["/clear", []]);
});

test("Escape closes the list for this text: Enter then sends it as typed, other text opens the list again", () => {
  const w = world();
  w.type("/c");
  assert.equal(w.press("escape"), true);
  assert.equal(w.slash(), null);
  assert.deepEqual(w.contexts(), []);
  w.type("/co");
  assert.ok(w.slash());
  w.press("escape");
  w.enter();
  assert.deepEqual(w.sent, [prompt("/co")]);
});

test("the suggested message shows only in an empty field when it is the person's turn", () => {
  const w = world();
  const shown = () => {
    const there = Boolean(byId(w.draw(), "suggest"));
    assert.equal(w.contexts().includes("AcpSuggest"), there);
    return there;
  };
  assert.equal(shown(), false);
  w.update({ sessionUpdate: "prompt_suggestions_update", suggestions: [{ prompt: [{ type: "text", text: "run the tests" }] }] });
  assert.equal(shown(), true);
  w.type("x");
  assert.equal(shown(), false);
  w.type("");
  w.working = 1;
  assert.equal(shown(), false);
  w.working = 0;
  w.asking = true;
  assert.equal(shown(), false);
  w.asking = false;
  w.transcript.apply({ t: "permission", id: "1", toolCall: {}, options: [] });
  assert.equal(shown(), false);
  w.transcript.apply({ t: "permit_done", id: "1", optionId: "no" });
  assert.equal(shown(), true);
  w.transcript.apply({ t: "exit" });
  assert.equal(shown(), false);
});

test("Tab and a click put the suggested message in the field", () => {
  for (const take of [(w) => assert.equal(w.press("tab"), true), (w) => w.click("suggest")]) {
    const w = world();
    w.update({ sessionUpdate: "prompt_suggestions_update", suggestions: [{ prompt: [{ type: "text", text: "run the tests" }] }] });
    take(w);
    assert.deepEqual([w.text(), w.sent, w.composer.input.focused], ["run the tests", [], true]);
  }
});

test("the keys are bound in this order, and a context the app can't parse leaves the others bound", () => {
  const w = world();
  const slash = [["up", "up"], ["ctrl-p", "up"], ["down", "down"], ["ctrl-n", "down"], ["tab", "complete"], ["escape", "close"]];
  assert.deepEqual(w.bound.map((b) => [b.context, b.keystroke, b.action]), [
    ...["AcpSlash > Input", "AcpSlash"].flatMap((context) => slash.map(([key, what]) => [context, key, "acp_slash_" + what])),
    ["AcpSuggest > Input", "tab", "acp_suggest_accept"],
    ["AcpSuggest", "tab", "acp_suggest_accept"],
  ]);
  const bound = [];
  w.composer.bindKeys({ bind_keys: (list) => { if (list.some((b) => b.context.includes(">"))) throw new Error("bad predicate"); bound.push(...list); } });
  assert.deepEqual(bound.map((b) => b.context), [...Array(6).fill("AcpSlash"), "AcpSuggest"]);
});

test("while a turn runs there is Stop in place of Send; without a connection Send does nothing", () => {
  const w = world();
  assert.ok(called(byId(w.draw(), "btn-send"), "on_click"));
  w.live = false;
  assert.equal(called(byId(w.draw(), "btn-send"), "on_click"), undefined);
  w.working = 1;
  assert.equal(byId(w.draw(), "btn-send"), null);
  w.click("btn-stop");
  assert.equal(w.stops, 1);
});

test("Enter while a picture is being pasted sends one message, with the picture", async () => {
  let pasted;
  const w = world({ exec: () => new Promise((done) => { pasted = done; }) });
  w.composer.input.tell("paste_other", {}, w.cx);
  w.type("look");
  w.enter();
  await settle();
  assert.deepEqual(w.sent, []);
  pasted({ code: 0, stdout: "/tmp/p.png\n", stderr: "" });
  await settle();
  assert.deepEqual(w.sent, [prompt("look", ["/tmp/p.png"])]);
});

test("a press on Send or Stop goes on to the pane, which takes the keyboard", () => {
  const w = world();
  assert.equal(called(byId(w.draw(), "btn-send"), "on_mouse_down"), undefined);
  w.working = 1;
  assert.equal(called(byId(w.draw(), "btn-stop"), "on_mouse_down"), undefined);
});
