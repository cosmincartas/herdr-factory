// The Configuration page: the approval gates and their switches. The helper is the real runs.ts, run
// with a home folder of its own, unless a test holds its answer or makes one up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const RUNS = fileURLToPath(new URL("../../runs/helper/runs.ts", import.meta.url));
const SWITCHES = ["gate-feature-specs", "gate-feature-plan", "gate-bug-fix"];

/** A home folder of the helper's, and the screen. `s.answer` answers instead of the helper when it returns something. */
async function open(t, { saved, home } = {}) {
  if (!home) {
    home = mkdtempSync(join(tmpdir(), "gates-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
  }
  const path = join(home, ".config/herdr-factory/gates.json");
  if (saved !== undefined) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, saved); }
  const w = world({ files: { [FILE]: file(project("app")) }, folders: { "/code/app": repo("/code/app") } });
  const s = { w, home, calls: [], closed: [], answer: () => null };
  w.helper = async ([, ...args]) => {
    s.calls.push(args.join(" "));
    const made = await s.answer(args);
    if (made) return made;
    const r = spawnSync(process.execPath, [RUNS, ...args], { env: { ...process.env, HOME: home }, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  host.props = () => ({ overlay: "o1" });
  host.closeOverlay = (id) => s.closed.push(id);
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.every = (ms, f) => { cx.timers.push([ms, f]); return { cancel() {} }; };
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  // As Herdr's Switch: a press reports the other value, and nothing while it is disabled.
  const press = (id) => {
    const el = byId(draw(), id);
    assert.ok(el, "no " + id);
    if (el.fake.tag !== "switch") return click(draw(), id, cx);
    if (!called(el, "disabled")[0]) called(el, "on_change")[0](!called(el, "checked")[0], cx);
  };
  const tap = async (id) => { press(id); await settle(); };
  const text = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  const shown = () => SWITCHES.map((id) => {
    const el = byId(draw(), id);
    return called(el, "disabled")[0] ? "Disabled" : called(el, "checked")[0] ? "On" : "Off";
  });
  const file_ = () => { try { return readFileSync(path, "utf8"); } catch { return null; } };
  const tick = async () => { cx.timers[0][1](cx); await settle(); };
  return Object.assign(s, { cx, view, draw, press, tap, text, shown, saved: file_, tick, path });
}
const openPage = async (t, more) => { const s = await open(t, more); await s.tap("menu-configuration"); return s; };
/** Makes the helper's next answers wait: → releases them. */
function held(s) {
  let release;
  const gate = new Promise((done) => { release = done; });
  s.answer = async () => { await gate; return null; };
  return async () => { s.answer = () => null; release(); await settle(); };
}

test("the menu's foot opens Configuration: three gates by runbook, all off with nothing saved", async (t) => {
  const s = await open(t);
  assert.deepEqual(s.calls.filter((c) => c.startsWith("gates")), [], "not asked for before the page is shown");
  await s.tap("menu-configuration");
  assert.ok(byId(s.draw(), "page-configuration"));
  assert.match(s.text("page-configuration"), /^Configuration\n/);
  assert.match(s.text("configuration"), /for all projects, and for runs that start later/);
  assert.match(s.text("gates-feature"), /Specs\n[^]*Implementation plan/);
  assert.match(s.text("gates-bug"), /Fix path/);
  assert.deepEqual(s.shown(), ["Off", "Off", "Off"]);
  assert.equal(s.saved(), null, "looking writes nothing");
});

test("a press switches one gate, and it is still on when the screen is opened again", async (t) => {
  const s = await openPage(t);
  await s.tap("gate-feature-plan");
  assert.deepEqual(s.calls.filter((c) => c !== "gates"), ["gates set feature plan on"]);
  assert.deepEqual(s.shown(), ["Off", "On", "Off"]);
  assert.deepEqual(JSON.parse(s.saved()).gates, { feature: { plan: true } });
  const again = await openPage(t, { home: s.home }); // as after a restart of Herdr
  assert.deepEqual(again.shown(), ["Off", "On", "Off"]);
  await again.tap("gate-feature-plan");
  assert.deepEqual(again.shown(), ["Off", "Off", "Off"]);
});

test("quick presses are saved one after the other, in order, and the switches show the presses meanwhile", async (t) => {
  const s = await openPage(t);
  s.calls.length = 0;
  const release = held(s);
  s.press("gate-feature-specs");
  assert.deepEqual(s.shown(), ["On", "Off", "Off"]);
  s.press("gate-feature-specs");
  s.press("gate-bug-fix");
  await settle();
  assert.deepEqual(s.calls, ["gates set feature specs on"], "one at a time");
  assert.deepEqual(s.shown(), ["Off", "Off", "On"]);
  assert.equal(s.text("gates-saving"), "Saving…");
  await release();
  assert.deepEqual(s.calls, ["gates set feature specs on", "gates set feature specs off", "gates set bug fix on"]);
  assert.deepEqual(s.shown(), ["Off", "Off", "On"]);
  assert.deepEqual(JSON.parse(s.saved()).gates, { feature: { specs: false }, bug: { fix: true } });
  assert.equal(s.text("gates-saving"), null);
});

test("presses are saved also when the screen closes at once", async (t) => {
  const s = await openPage(t);
  const release = held(s);
  s.press("gate-feature-specs");
  s.press("gate-bug-fix");
  s.view.escape(s.cx);
  s.view.close();
  assert.deepEqual(s.closed, ["o1"]);
  await release();
  assert.deepEqual(JSON.parse(s.saved()).gates, { feature: { specs: true }, bug: { fix: true } });
});

test("a press that can't be saved says why, and the switch shows what is saved", async (t) => {
  const s = await openPage(t);
  s.answer = ([, verb]) => (verb === "set" ? { code: 1, stderr: "the disk is full" } : null);
  await s.tap("gate-feature-specs");
  assert.equal(s.text("gates-save-error"), "✕\nCouldn't save the switch. the disk is full");
  assert.deepEqual(s.shown(), ["Off", "Off", "Off"]);
  assert.equal(s.calls.at(-1), "gates", "read again");
  s.answer = () => null;
  await s.tap("gate-feature-specs");
  assert.equal(s.text("gates-save-error"), null);
  assert.deepEqual(s.shown(), ["On", "Off", "Off"]);
});

test("settings that can't be used show the error; the switches are off and nothing is written", async (t) => {
  const s = await openPage(t, { saved: "{ nope" });
  assert.match(s.text("gates-error"), /gates\.json can't be used: it isn't JSON/);
  assert.deepEqual(s.shown(), ["Disabled", "Disabled", "Disabled"]);
  assert.match(s.text("gates-feature"), /Unknown\. Stops/, "off isn't claimed");
  s.calls.length = 0;
  for (const id of SWITCHES) await s.tap(id);
  assert.deepEqual([s.calls, s.saved()], [[], "{ nope"]);
  writeFileSync(s.path, JSON.stringify({ version: 1, gates: {} }));
  await s.tick();
  assert.equal(s.text("gates-error"), null, "read again by the timer");
  assert.deepEqual(s.shown(), ["Off", "Off", "Off"]);
});

test("a gate the runbook doesn't have: its error shows with that runbook, whose switches are off", async (t) => {
  const s = await openPage(t, { saved: JSON.stringify({ version: 1, gates: { bug: { gone: true } } }) });
  assert.match(s.text("gates-error-bug"), /"gone" of bug/);
  s.calls.length = 0;
  await s.tap("gate-bug-fix");
  assert.deepEqual(s.calls, []);
  await s.tap("gate-feature-specs");
  assert.deepEqual(s.shown(), ["On", "Off", "Disabled"]);
});

test("a slow helper: Loading…, one read at a time, and the screen still works", async (t) => {
  const s = await open(t);
  const release = held(s);
  await s.tap("menu-configuration");
  assert.equal(s.text("gates-loading"), "Loading…");
  await s.tick();
  await s.tick();
  assert.deepEqual(s.calls.filter((c) => c === "gates"), ["gates"]);
  for (const key of ["j", "/", "s", "enter"]) called(byId(s.draw(), "factory"), "on_key_down")[0]({ key }, s.cx);
  called(byId(s.draw(), "factory"), "on_action")[1]({}, s.cx);
  assert.deepEqual(s.closed, ["o1"], "Escape closes the screen");
  await release();
  assert.equal(s.text("gates-loading"), null);
});

test("a helper that fails or answers nothing says so, and the next read recovers", async (t) => {
  const s = await open(t);
  for (const [answer, why] of [[{ code: 1, stderr: "node broke" }, "node broke"], [{ code: 0, stdout: "" }, "The helper gave no answer."]]) {
    s.answer = () => answer;
    await s.tap("menu-configuration");
    assert.equal(s.text("gates-read-error"), "✕\nCouldn't read the gates. " + why);
  }
  s.answer = () => null;
  await s.tick();
  assert.equal(s.text("gates-read-error"), null);
  assert.deepEqual(s.shown(), ["Off", "Off", "Off"]);
});

test("the timer reads the gates only while the page shows", async (t) => {
  const s = await openPage(t);
  const reads = () => s.calls.filter((c) => c === "gates").length;
  await s.tick();
  assert.equal(reads(), 2);
  host.window = () => ({ visible: false });
  await s.tick();
  host.window = () => ({ visible: true });
  await s.tap("nav-dashboard");
  await s.tick();
  assert.equal(reads(), 2);
});

test("a press that isn't saved yet still shows after another page", async (t) => {
  const s = await openPage(t);
  const release = held(s);
  s.press("gate-feature-specs");
  await s.tap("nav-dashboard");
  await s.tap("menu-configuration");
  assert.deepEqual([s.shown(), s.text("gates-saving")], [["On", "Off", "Off"], "Saving…"]);
  await release();
  assert.deepEqual([s.shown(), s.text("gates-saving")], [["On", "Off", "Off"], null]);
  assert.deepEqual(JSON.parse(s.saved()).gates, { feature: { specs: true } });
});
