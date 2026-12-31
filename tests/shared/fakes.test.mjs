// The fakes of shared/testing/: each answers like the part of Herdr that tests of the mods rely on, so that a fault
// in them shows up here, not as a confusing failure in a mod's test.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { calls, host, onExec } from "../../shared/testing/fakes.ts";
import { clockCx } from "../../shared/testing/clock.ts";
import { realExec, resolveWatch, scriptedHost, watches } from "../../shared/testing/scripted.ts";

const { exec, readTextFile, watchFolder } = await import("herdr");
const { InputState, VirtualListScrollHandle } = await import("gpui-base");

beforeEach(() => { scriptedHost(); });

// ---- cx: timers run in due-time order ----

test("cx.advance: timers run at their own due time, in due-time order", () => {
  const cx = clockCx();
  const ran = [];
  cx.timer.after(100, () => ran.push(["slow", cx.now]));
  cx.timer.after(20, () => ran.push(["fast", cx.now]));
  cx.advance(100);
  assert.deepEqual(ran, [["fast", 20], ["slow", 100]]);
});

test("cx.advance: sleeps and timers interleave by deadline", async () => {
  const cx = clockCx();
  const ran = [];
  const slept = cx.sleep(60).then(() => ran.push(["sleep", cx.now]));
  cx.timer.after(30, () => ran.push(["timer", cx.now]));
  cx.advance(60);
  await slept;
  assert.deepEqual(ran, [["timer", 30], ["sleep", 60]]);
});

// ---- input focus and blur: the host passes (event, cx) ----

test("InputState: focus and blur hand the view's cx to handlers that notify", () => {
  const cx = host.inputCx = clockCx();
  const input = InputState.new({ placeholder: "find" });
  let typing = null;
  input.on("focus", (_event, cx) => { typing = "find"; cx.notify(); });
  input.on("blur", (_event, cx) => { typing = null; cx.notify(); });

  input.focus();
  assert.equal(typing, "find");
  assert.equal(cx.redraws, 1);

  input.blur();
  assert.equal(typing, null);
  assert.equal(cx.redraws, 2);
});

test("InputState: a context set after the input exists still reaches its handlers", () => {
  const input = InputState.new({ placeholder: "find" });
  let got = null;
  input.on("focus", (_event, cx) => { got = cx; cx.notify(); });
  const cx = host.inputCx = clockCx();
  input.focus();
  assert.equal(got, cx);
  assert.equal(cx.redraws, 1);
});

test("InputState: a handler still gets a usable cx when a test supplies none", () => {
  const input = InputState.new({});
  let notified = 0;
  input.on("focus", (_event, cx) => { cx.notify(); notified++; });
  input.focus();
  assert.equal(notified, 1);
});

// ---- scriptedHost: outstanding watches are detached, not settled ----

test("reset: a pending watch stays pending, so the previous test's view cannot resume", async () => {
  let resumed = false;
  const pending = watchFolder("/repo").then(() => { resumed = true; });
  assert.equal(watches.length, 1);

  scriptedHost();
  assert.equal(watches.length, 0);
  assert.equal(resolveWatch("/repo", ["/repo/a"]), false);
  await new Promise((go) => setImmediate(go));
  assert.equal(resumed, false);

  void pending; // it never settles, by design
});

// ---- readTextFile: the host function is async ----

test("readTextFile: always a promise, for the null default and for a synchronous fixture", async () => {
  const defaulted = readTextFile("/missing/reveal");
  assert.ok(defaulted instanceof Promise);
  assert.equal(await defaulted, null);

  host.readTextFile = () => "pair-1\t/repo/src/a.js\n";
  const scripted = readTextFile("/repo/reveal");
  assert.ok(scripted instanceof Promise);
  assert.equal(await scripted, "pair-1\t/repo/src/a.js\n");
});

test("exec and readTextFile: a fixture that throws rejects, and the call is recorded at once", async () => {
  onExec("git", () => { throw new Error("no git"); });
  host.readTextFile = () => { throw new Error("I/O error"); };

  const ran = exec("git", ["status"]), read = readTextFile("/repo/reveal");
  assert.deepEqual([calls.exec.length, calls.readTextFile.length], [1, 1]);
  await assert.rejects(ran, /no git/);
  await assert.rejects(read, /I\/O error/);
});

// ---- realExec: a signal-killed child is a failure ----

test("realExec: a child killed by a signal exits -1, and a plain status is kept", async () => {
  const killed = await realExec("sh", ["-c", "kill -TERM $$"]);
  assert.equal(killed.code, -1);

  const failed = await realExec("sh", ["-c", "exit 3"]);
  assert.equal(failed.code, 3);

  const ok = await realExec("sh", ["-c", "printf hi"]);
  assert.deepEqual({ code: ok.code, stdout: ok.stdout }, { code: 0, stdout: "hi" });
});

// ---- gpui-base: the virtual list's scroll handle ----

test("VirtualListScrollHandle: records scrolling and reports the offset and viewport a test sets", () => {
  const handle = VirtualListScrollHandle.new();
  handle.scroll_to_item(5);
  handle.scroll_to_item(2, "center");
  handle.scroll_to_bottom();

  assert.deepEqual(handle.calls, [
    ["new"],
    ["scroll_to_item", 5, "top"],
    ["scroll_to_item", 2, "center"],
    ["scroll_to_bottom"],
  ]);
  assert.equal(handle.offset().y, 48);

  handle.set_viewport(240, 400);
  assert.deepEqual(handle.viewport_size(), { width: 400, height: 240 });

  handle.set_offset(72);
  assert.equal(handle.offset().y, 72);
});
