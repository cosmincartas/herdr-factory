// node --test tests/shared/ui-elements.test.mjs   shared/ui/elements.ts: what several mods draw, and opening a web page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, called, calls, host, resetHost, says } from "../../shared/testing/fakes.ts";

resetHost(); // before the import: it makes the fake elements' world
const { CLEAR, badge, browse, button, choice, errorLine, errorText, heading, markdown, quiet, stop, textField, tilde, warnLine, wash } = await import("../../shared/ui/elements.ts");

const T = new Proxy({}, { get: (_t, k) => `<${String(k)}>` });
// What the app keeps of a style: the value set last.
const set = (el, name) => el.fake.calls.findLast(([k]) => k === name)?.[1];
const press = (el) => { let stopped = 0; for (const [k, button, f] of el.fake.calls) if (k === "on_mouse_down" && button === "left") f({}, { stop_propagation: () => stopped++ }); return stopped; };

test("stop keeps a press from what is behind", () => {
  let stopped = 0;
  stop({}, { stop_propagation: () => stopped++ });
  assert.equal(stopped, 1);
});

test("button: the plain one and the main one", () => {
  const clicked = [], plain = button("b", "Go", () => clicked.push("plain"), T), main = button("p", "Go", () => {}, T, { primary: true });
  assert.deepEqual(["id", "bg", "text_color", "text_size", "rounded"].map((k) => set(plain, k)), ["b", "<raised>", "<foreground>", 12, 6]);
  assert.deepEqual(["bg", "text_color"].map((k) => set(main, k)), ["<solid>", "<solid_foreground>"]);
  assert.equal(says(plain), "Go");
  called(plain, "on_click")[0]();
  assert.deepEqual(clicked, ["plain"]);
  assert.equal(press(plain), 1);
});

test("button, off: faded, without a pointer or hover, and a click does nothing", () => {
  let clicks = 0;
  const off = button("b", "Go", () => clicks++, T, { off: true });
  assert.equal(set(off, "opacity"), 0.5);
  assert.deepEqual(["cursor_pointer", "hover"].map((k) => called(off, k)), [undefined, undefined]);
  called(off, "on_click")?.[0]();
  assert.equal(clicks, 0);
});

test("button, large: higher and bordered; off, it has no click", () => {
  const large = button("b", "Send", () => {}, T, { large: true, primary: true }), off = button("b", "Send", () => {}, T, { large: true, off: true });
  assert.deepEqual(["h", "px", "rounded", "text_size", "border_color"].map((k) => set(large, k)), [34, 14, 8, 12.5, "<solid>"]);
  assert.equal(set(off, "border_color"), "<input>");
  assert.equal(set(off, "opacity"), 0.5);
  assert.equal(called(off, "on_click"), undefined);
});

test("button, passPress: the press goes on", () => {
  assert.equal(press(button("b", "Add", () => {}, T, { passPress: true })), 0);
});

test("choice shows whether it is chosen", () => {
  const on = choice("c", "Mine", true, () => {}, T), other = choice("c", "Mine", false, () => {}, T, { passPress: true });
  assert.deepEqual([set(on, "bg"), set(on, "text_color")], ["<selected>", "<foreground>"]);
  assert.deepEqual([set(other, "bg"), set(other, "text_color")], ["<raised>", "<muted>"]);
  assert.deepEqual([press(on), press(other)], [1, 0]);
});

test("badge: muted unless a colour is given", () => {
  assert.equal(says(badge(T, "new")), "new");
  assert.deepEqual([set(badge(T, "a"), "text_color"), set(badge(T, "a", "#ff0000"), "text_color")], ["<muted>", "#ff0000"]);
});

test("errorLine and warnLine: a sign and the text; only the ✕ is red", () => {
  const colours = (line) => all(line).map((el) => set(el, "text_color")).filter(Boolean);
  assert.equal(says(errorLine(T, "broke")), "✕\nbroke");
  assert.deepEqual(colours(errorLine(T, "broke")), ["<blocked>", "<foreground>"]);
  assert.equal(says(warnLine(T, "careful")), "!\ncareful");
  assert.deepEqual(colours(warnLine(T, "careful")), ["<foreground>", "<foreground>"]);
  assert.ok(all(errorLine(T, "broke", true)).some((el) => called(el, "truncate")));
});

test("errorText is all red, quiet all muted", () => {
  for (const [el, colour] of [[errorText(T, "broke"), "<blocked>"], [quiet(T, "broke"), "<muted>"]]) {
    assert.equal(says(el), "broke");
    assert.equal(set(el, "text_color"), colour);
  }
});

test("heading: large for a page; small for one of several lists, in the accent when it has the keys", () => {
  assert.deepEqual(["text_size", "text_color"].map((k) => set(heading(T, "Stages"), k)), [15, "<muted>"]);
  assert.equal(called(heading(T, "Stages"), "flex_none"), undefined);
  const on = heading(T, "Where", { small: true, on: true });
  assert.deepEqual(["text_size", "text_color"].map((k) => set(on, k)), [11.5, "<accent>"]);
  assert.ok(called(on, "flex_none"));
});

test("textField: the accent border while it has the keyboard", () => {
  assert.deepEqual([true, false, undefined].map((focused) => set(textField(T, {}, focused), "border_color")), ["<accent>", "<input>", "<input>"]);
});

test("wash: a plain hex colour, thinned; null for any other", () => {
  assert.deepEqual([wash("#a1B2c3", 0.2), wash("#000000", 0.5), wash("#000000", 0.8)], ["#a1B2c333", "#00000080", "#000000cc"]);
  assert.deepEqual(["#fff", "#00000080", "red", undefined].map((c) => wash(c, 0.2)), [null, null, null, null]);
});

test("tilde: the home folder and what is in it; another machine's in full", () => {
  resetHost();
  assert.deepEqual(["/home/me", "/home/me/code", "/home/me2/x", "/srv"].map((p) => tilde(p)), ["~", "~/code", "/home/me2/x", "/srv"]);
  assert.equal(tilde("/home/me/code", "jarvis"), "/home/me/code");
});

const answering = (codes) => {
  resetHost({ rejects: true });
  host.exec = (program) => { if (!(program in codes)) throw new Error("not found"); return { code: codes[program], stdout: "", stderr: "" }; };
};
const programs = () => calls.exec.map((c) => c.command);

test("browse: xdg-open, and open when xdg-open can't be started", async () => {
  answering({ "xdg-open": 0 });
  assert.equal(await browse("https://a"), true);
  assert.deepEqual(calls.exec.map((c) => [c.command, c.args]), [["xdg-open", ["https://a"]]]);
  answering({ open: 0 });
  assert.equal(await browse("https://a"), true);
  assert.deepEqual(programs(), ["xdg-open", "open"]);
});

test("browse says no when none opened it, and never rejects", async () => {
  answering({});
  assert.equal(await browse("https://a"), false);
  answering({ "xdg-open": 3, open: 0 });
  assert.equal(await browse("https://a"), false);
  assert.deepEqual(programs(), ["xdg-open"]);
});

test("browse opens web addresses only", async () => {
  answering({ "xdg-open": 0 });
  for (const url of ["file:///etc/passwd", "javascript:x", "", null]) assert.equal(await browse(url), false);
  assert.deepEqual(programs(), []);
});

test("markdown: no raw HTML, and a link goes where it is told, by default to the browser", async () => {
  answering({ "xdg-open": 0 });
  const text = markdown("m", "# Hi");
  assert.deepEqual(text.fake.args, ["m", "# Hi"]);
  assert.deepEqual(["raw_html", "selectable"].map((k) => set(text, k)), [false, true]);
  called(text, "on_link_click")[0]("https://a", {});
  assert.deepEqual(programs(), ["xdg-open"]);
  const went = [];
  called(markdown("m", "x", (url, cx) => went.push([url, cx])), "on_link_click")[0]("b", "cx");
  assert.deepEqual(went, [["b", "cx"]]);
});

test("CLEAR is a colour that shows nothing", () => assert.match(CLEAR, /^#[0-9a-f]{6}00$/i));
