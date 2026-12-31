// Hand to the factory as a person sees it: the window, the band that opens it, the space's menu, and
// the Run tab of a run that came from it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, called, click, fakeCx, host, resetHost, says, settle } from "../../../shared/testing/fakes.mjs";

const { default: Runs } = await import("../main.js");
const { SidebarMenu } = await import("../../factory-side/menus.js");
const { SpaceList } = await import("../../factory-side/spaces.js");
const STORE = Symbol.for("herdr-factory.runs.v1"), DRAFTS = Symbol.for("herdr-factory.handover.v1");
const TREE = { top: "/home/me/shop", repo: "/home/me/shop", branch: "feat", head: "c1", isDefault: false, from: "c0", busy: null, changed: 0, files: [], conflicted: 0 };
const BOOKS = [{ name: "bug", title: "Fix a bug", description: "Something is broken" }, { name: "feature", title: "Build a feature", description: "Something new" }, { name: "own", title: "Mine", error: "no stages" }];
const DIRTY = { ...TREE, changed: 7, files: ["a.txt", "$(x).js"] };

async function dialog({ tree = TREE, problem = null, missing = [], goal = "Add a dark mode", books = BOOKS } = {}) {
  delete globalThis[DRAFTS];
  const w = { calls: [], closed: [], tree, problem, missing, active: true, start: null, cx: fakeCx(), folder: "/home/me/shop/src" };
  resetHost({
    props: () => ({ part: "handover", space: "s1", overlay: "o1" }), closeOverlay: (id) => { w.closed.push(id); }, window: () => ({ platform: "linux", visible: true, active: w.active }),
    spaces: () => (w.folder ? [{ id: "s1", folder: "/made", machine: null, active: true, tabs: [{ id: "t" }] }] : []), panes: () => [{ tab: "t", cwd: w.folder }],
    exec: async (cmd, args) => {
      if (args[1] === "command -v node") return { code: 0, stdout: "/bin/node", stderr: "" };
      const [name, ...rest] = cmd === "/bin/node" ? args.slice(1) : [cmd, ...args];
      if (["options", "start"].includes(name)) w.calls.push([name, ...rest]);
      if (name === "options") return { code: 0, stdout: JSON.stringify({ runbooks: books, suggested: "feature", missing: w.missing, tree: w.tree, problem: w.problem }), stderr: "" };
      const failed = name === "start" && (await w.start?.());
      return failed ? { code: 1, stdout: "", stderr: failed } : { code: 0, stdout: name === "list" ? '{"runs":[]}' : "{}", stderr: "" };
    },
  });
  if (goal) globalThis[DRAFTS] = { s1: goal };
  const v = new Runs(); v.init(null, w.cx); await settle();
  w.view = v.view; w.draw = () => v.render(w.cx);
  w.press = async (id) => { click(w.draw(), id, w.cx); await settle(); return w.draw(); };
  w.tick = async () => { for (const [ms, f] of w.cx.timers) if (ms === 1000) f(w.cx); await settle(); };
  w.starts = () => w.calls.filter(([name]) => name === "start");
  w.looks = () => w.calls.length - w.starts().length;
  return w;
}
const off = (el) => called(byId(el, "start"), "opacity") !== undefined;
const has = (el, ...texts) => { for (const x of texts) assert.ok(says(el).includes(x), `says "${x}":\n${says(el)}`); };

test("window: goal, draft or keep, runbook; Start passes them as separate arguments and closes last", async () => {
  const w = await dialog({ goal: "-- it's $(x)\nand more" });
  let el = w.draw();
  has(el, "~/shop · feat", "A draft", "Code to keep", "Build a feature (suggested)", "Can't be used: no stages", "never pushes");
  assert.deepEqual([off(el), byId(el, "on-default"), byId(el, "uncommitted"), called(byId(el, "runbook-own"), "on_click")], [false, null, null, undefined]);
  assert.deepEqual(w.calls, [["options", "--worktree", "/home/me/shop/src", "--space", "s1", "--goal", "-- it's $(x)\nand more"]]);
  await w.press("existing-keep"); await w.press("runbook-bug");
  let done; w.start = () => new Promise((go) => { done = go; });
  el = await w.press("start");
  has(el, "Starting…");
  await w.press("start"); await w.press("cancel"); // once, and it stays until it is known
  assert.deepEqual([w.starts(), w.closed], [[["start", "--worktree", "/home/me/shop", "--space", "s1", "--existing", "keep", "--runbook", "bug", "--goal", "-- it's $(x)\nand more"]], []]);
  done(); await settle();
  assert.deepEqual([w.closed, globalThis[DRAFTS].s1], [["o1"], undefined]);
});

test("window: uncommitted files are named and keep Start off until they are committed", async () => {
  const w = await dialog({ tree: DIRTY });
  let el = w.draw();
  has(el, "7 uncommitted files", "a.txt", "$(x).js", "and 5 more", "Commit them first", "Changes tab");
  assert.ok(off(el));
  await w.press("start"); assert.deepEqual(w.starts(), []);
  w.tree = { ...DIRTY, changed: 1, files: ["a.txt"] };
  el = await w.press("again"); has(el, "1 uncommitted file"); assert.ok(off(el));
  w.tree = TREE;
  const looks = w.looks();
  await w.tick(); assert.equal(w.looks(), looks); // nothing while it stays in front
  w.active = false; await w.tick(); assert.equal(w.looks(), looks);
  w.active = true; await w.tick(); assert.equal(w.looks(), looks + 1); // the person came back
  el = w.draw(); assert.deepEqual([off(el), byId(el, "uncommitted")], [false, null]);
});

test("window: the default branch needs a tick, for that branch only", async () => {
  const w = await dialog({ tree: { ...TREE, branch: "main", isDefault: true } });
  has(w.draw(), "The run commits on main, the default branch."); assert.ok(off(w.draw()));
  assert.ok(!off(await w.press("on-default")));
  w.tree = { ...w.tree, branch: "master" };
  assert.ok(off(await w.press("again")));
  await w.press("on-default"); await w.press("start");
  assert.ok(w.starts()[0].includes("--on-default"));
});

test("window: no start without a goal, outside git, or with a problem", async () => {
  for (const [o, ...texts] of [[{ goal: " \n" }], [{ goal: "x".repeat(4001) }, "At most 4000 characters: this has 4001."], [{ tree: null, problem: "This folder isn't in a git repository." }, "isn't in a git repository"],
    [{ problem: "A merge is going on here: finish or abort it first." }, "A merge is going on"], [{ missing: ["No roles."] }, "No roles."]]) {
    const w = await dialog(o), el = w.draw();
    has(el, ...texts); assert.ok(off(el));
    await w.press("start"); assert.deepEqual(w.starts(), []);
  }
  const w = await dialog(); w.folder = null;
  has(await w.press("again"), "This space is closed."); assert.ok(off(w.draw()));
});

test("window: a refused start says why, looks again and can be tried again; the goal survives closing", async () => {
  const w = await dialog();
  w.start = async () => { w.tree = DIRTY; return "7 uncommitted files: commit first."; };
  const el = await w.press("start");
  has(el, "commit first.", "a.txt"); assert.deepEqual([off(el), w.closed], [true, []]);
  await w.press("cancel");
  assert.deepEqual([w.closed, globalThis[DRAFTS].s1], [["o1"], "Add a dark mode"]);
});

test("window: Esc closes it, but not while it starts", async () => {
  const w = await dialog(), esc = () => called(byId(w.draw(), "handover"), "on_key_down")[0]({ key: "escape" }, w.cx);
  w.start = () => new Promise(() => {});
  await w.press("start"); esc(); assert.deepEqual(w.closed, []);
  const other = await dialog(); called(byId(other.draw(), "handover"), "on_key_down")[0]({ key: "escape" }, other.cx);
  assert.deepEqual(other.closed, ["o1"]);
});

test("window: the chosen runbook's approval gates, read-only; unusable settings keep Start off", async () => {
  const gate = (title, on) => ({ id: title, title, on });
  const books = [{ ...BOOKS[0], gates: [gate("Fix path", false)], gatesError: null }, { ...BOOKS[1], gates: [gate("Specs", true), gate("Implementation plan", true)], gatesError: null }, { name: "docs", title: "Docs", gates: [] }];
  const w = await dialog({ books });
  has(w.draw(), "Stops for your approval at: Specs, Implementation plan.");
  has(await w.press("runbook-bug"), "No approval gate is on.");
  const none = await w.press("runbook-docs");
  assert.deepEqual([byId(none, "gates"), byId(none, "warn-gates")], [null, null]);

  const broken = await dialog({ books: [books[0], { ...books[1], gatesError: "gates.json can't be used: not JSON." }, books[2]] });
  has(broken.draw(), "gates.json can't be used: not JSON.");
  assert.ok(off(broken.draw()));
  await broken.press("start"); assert.deepEqual(broken.starts(), []);
  assert.ok(!off(await broken.press("runbook-docs")));
});

test("band: opens the window for the shown space", async () => {
  const opened = [];
  resetHost({ props: () => ({ part: "hand" }), spaces: () => [{ id: "s1" }, { id: "s2", active: true }], openOverlay: (o) => { opened.push(o); } });
  const v = new Runs(), cx = fakeCx(); v.init(null, cx);
  click(v.render(cx), "hand", cx);
  assert.deepEqual(opened.map((o) => [o.mod, o.kind, o.props]), [["runs", "window", { part: "handover", space: "s2" }]]);
});

test("menu: the entry and the room for it, only for a local space in git without a run that is going", async () => {
  const run = (status, more) => [{ id: "a", created: 1, status, space: "s1", worktree: "/w", machine: null, adopted: false, ...more }];
  const world = async ({ runs = [], machine = null, git = true } = {}) => {
    const w = { git, done: [], cx: fakeCx() };
    resetHost({
      props: () => ({ overlay: "o1" }), spaces: () => [{ id: "s1", folder: "/w", machine, tabs: [] }], machines: () => [], keys: () => [], closeOverlay: (id) => { w.done.push(["close", id]); }, openOverlay: (o) => { w.done.push(["open", o]); },
      exec: async (_cmd, args) => ({ code: w.git ? 0 : 128, stdout: args.includes("--show-toplevel") ? "/w\n" : args.includes("--git-common-dir") ? "/w/.git\n" : "", stderr: w.git ? "" : "fatal: not a git repository" }),
    });
    globalThis[STORE] = { runs };
    const list = new SpaceList(w.cx, false);
    w.look = async () => { for (const [ms, f] of w.cx.timers) if (ms === 250) f(w.cx); await settle(); }; // the sidebar's own look at git
    w.open = async () => {
      list.menu({ id: "s1" });
      const { height, props } = w.done.pop()[1], menu = new SidebarMenu(props, fakeCx()); await settle();
      const hand = menu.spaceItems().find((i) => i.label === "Hand to the factory…");
      assert.equal(height, hand ? 292 : 260); // they agree
      return hand;
    };
    return w;
  };
  for (const o of [{}, ...["done", "failed", "stopped"].map((s) => ({ runs: run(s) })), { runs: run("stopped", { adopted: true }) }]) { const w = await world(o); await w.look(); assert.ok(await w.open(), JSON.stringify(o)); }
  for (const o of [{ runs: run("running") }, { runs: run("needs-you") }, { runs: null }, { machine: "vps" }, { git: false }]) { const w = await world(o); await w.look(); assert.equal(await w.open(), undefined, JSON.stringify(o)); }
  // Not known yet, or a repository made elsewhere since: there the next time.
  const w = await world({ git: false });
  assert.equal(await w.open(), undefined);
  await w.look(); w.git = true;
  assert.equal(await w.open(), undefined);
  await w.look();
  (await w.open()).action();
  assert.deepEqual(w.done.map(([what, o]) => [what, o.props ?? o]), [["close", "o1"], ["open", { part: "handover", space: "s1" }]]);
});

test("Run tab: a goal in full, as text, and whose folder it is", async () => {
  const goal = "Add a dark mode\n\n<b>and</b> `keep` the old one";
  const r = { id: "a", dir: "/runs/a", created: Date.now(), status: "running", text: null, space: "s1", worktree: "/w", branch: "feat", base: "0123456789abcdef", adopted: true, issue: null, goal: "Add a dark mode", machine: null, terminal: null, runbookTitle: "Build a feature", reportAt: null, events: [], stages: [{ id: "build", state: "working", started: 1, ended: null, text: null }] };
  resetHost({ props: () => ({ part: "run" }), spaces: () => [{ id: "s1", folder: "/w", machine: null, active: true }], readTextFile: async (path) => (path === "/runs/a/goal.md" ? goal + "\n" : null),
    exec: async (_cmd, args) => ({ code: 0, stdout: args[1] === "command -v node" ? "/bin/node" : args[1] === "list" ? JSON.stringify({ runs: [r] }) : '{"stages":{"build":"Build it."}}', stderr: "" }) });
  const v = new Runs(), cx = fakeCx(); v.init(null, cx); await settle(); v.render(cx); await settle();
  click(v.render(cx), "fold-branch", cx); // the folder and commit are under "Branch and start point"
  has(v.render(cx), goal, "Works in your own folder, on feat. It started at commit 01234567.");
});
