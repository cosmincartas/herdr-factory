// The tab row's Run and Issue panels: the row itself, in front of a pretend layout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { all, byId, called, click, fakeCx, host, resetHost, settle } from "../../../shared/testing/fakes.mjs";

const { default: Tabs } = await import("../../factory-tabs/main.js");
const run = (id, more = {}) => ({ id, created: 1, status: "running", space: "s1", worktree: "/w/" + id, issue: { ref: "A#1", title: "T" }, stages: [], ...more });

/** One tab row. `strip`: whether the run strip shows at start; null: the layout has none. `s1` has a run unless a test says otherwise, `s2` and `s3` never do. */
async function world({ runs = [run("a")], children = ["files", "changes", "run", "issue"], shown = null, panels = {}, opened = [], loaded = true, strip = null, option = "strip", band = null, git = {} } = {}) {
  const panel = { id: "panel", hidden: !shown, children: [{ id: "panel-body", active: shown ?? "files", children: children.map((id) => ({ id })) }] };
  const hand = { id: "panel-hand", hidden: !band };
  if (band !== null) panel.children.unshift(hand);
  const node = { id: "run-strip", hidden: !strip };
  const w = { git, asks: [], band: [], bandShows: () => !hand.hidden, option, strip: [], stripDeaf: false, stripShows: () => !node.hidden, active: "s1", runs, commands: [], queue: [], loaded, deaf: false, closed: new Set(), cx: fakeCx() };
  resetHost({
    layout: () => ({ id: "root", children: strip === null ? [panel] : [node, panel] }),
    layoutOptions: () => ({ run_strip: w.option }),
    spaces: () => ["s1", "s2", "s3"].filter((id) => !w.closed.has(id)).map((id) => ({ id, name: id, folder: "/w/" + id, machine: null, active: id === w.active, tabs: [] })),
    exec: async (cmd, args, o) => cmd === "git" ? (w.asks.push(o.cwd), { code: w.git[o.cwd] ? 0 : 128, stdout: w.git[o.cwd] ? "true\n" : "", stderr: "" }) : ({ code: args.at(-1) === "list" && !w.loaded ? 1 : 0, stdout: args.at(-1) === "list" ? JSON.stringify({ runs: w.runs }) : "/bin/node", stderr: "no" }),
    run: (name, args) => {
      if (args.id === "run-strip") {
        w.strip.push(name.replace("layout.", ""));
        if (!w.stripDeaf) w.queue.push(() => { node.hidden = name === "layout.hide"; });
      }
      if (args.id === "panel-hand") { w.band.push(name.replace("layout.", "")); w.queue.push(() => { hand.hidden = name === "layout.hide"; }); }
      if (args.id !== "panel" && !args.stack) return;
      w.commands.push(name.replace("layout.", "") + (args.child ? " " + args.child : ""));
      if (!w.deaf) w.queue.push(() => { if (args.stack) panel.children.at(-1).active = args.child; else panel.hidden = name === "layout.hide"; });
    },
  });
  localStorage.setItem("panels", JSON.stringify(panels)); localStorage.setItem("runs.opened", JSON.stringify(opened));
  const row = new Tabs(); row.init(null, w.cx); await settle();
  /** Draws once; the commands land after it, as in Herdr. */
  w.draw = () => { w.commands = []; const el = row.render(w.cx); for (const f of w.queue.splice(0)) f(); return el; };
  w.settled = () => { w.draw(); const { commands } = w; w.draw(); assert.deepEqual(w.commands, []); return commands; };
  w.go = (id) => { w.active = id; return w.settled(); };
  w.list = async (next) => { w.runs = next; w.loaded = true; const s = globalThis[Symbol.for("herdr-factory.runs.v1")]; s.wanted = s.loadedAt + 1; for (const [ms, f] of w.cx.timers) if (ms === 2000) f(w.cx); await settle(); };
  w.expire = () => { for (const [ms, f] of w.cx.timers.splice(0)) if (ms === 1000) f(w.cx); else w.cx.timers.push([ms, f]); };
  /** The strip's commands until nothing changes any more. */
  w.stripped = (id = w.active) => { w.active = id; w.strip = []; for (let i = 0; i < 4; i++) w.draw(); return w.strip; };
  /** The band's commands until nothing changes any more; git answers in between. */
  w.banded = async (id = w.active) => { w.active = id; w.band = []; for (let i = 0; i < 6; i++) { w.draw(); await settle(); } return w.band; };
  w.choose = (id) => { click(w.draw(), "panel-" + id, w.cx); };
  w.shows = () => (panel.hidden ? null : panel.children.at(-1).active);
  w.memory = () => JSON.parse(localStorage.getItem("panels"));
  w.opened = () => JSON.parse(localStorage.getItem("runs.opened"));
  w.buttons = () => { const el = w.draw(); return ["run", "issue", "files", "changes"].filter((id) => byId(el, "panel-" + id)); };
  return w;
}
const DONE = [run("a", { status: "done" })];

test("tabs: Run and Issue are offered only in a space with a run", async () => {
  const w = await world({ runs: DONE });
  assert.deepEqual(w.buttons(), ["run", "issue", "files", "changes"]);
  w.go("s2");
  assert.deepEqual(w.buttons(), ["files", "changes"]);
  const goal = await world({ runs: [run("a", { status: "done", issue: null, goal: "g" })] });
  assert.deepEqual(goal.buttons(), ["run", "files", "changes"]);
  const old = await world({ runs: DONE, children: ["files", "changes"] }); // another layout
  assert.deepEqual(old.buttons(), ["files", "changes"]);
});

test("tabs: Factory comes first in every space, opens the whole window and leaves the panel alone", async () => {
  const w = await world({ runs: DONE, shown: "files" }), opened = [], { run } = host;
  host.readTextFile = async () => "{}"; // every mod is linked; missing.test.mjs has the rest
  host.run = (name, args) => { if (name === "mod.open") opened.push(args.name); else run(name, args); };
  for (const id of ["s1", "s2"]) {
    w.go(id);
    const ids = all(w.draw()).map((el) => called(el, "id")?.[0]).filter((x) => x === "factory" || x?.startsWith("panel-"));
    assert.equal(ids[0], "factory");
    const before = w.shows();
    click(w.draw(), "factory", w.cx); await settle();
    assert.deepEqual([w.settled(), w.shows()], [[], before]);
  }
  assert.deepEqual(opened, ["factory", "factory"]);
  const { overlay } = JSON.parse(await readFile(new URL("../../factory/mod.json", import.meta.url), "utf8"));
  assert.deepEqual(overlay, { kind: "dialog", width: 1, height: 1, frame: "none" });
});

test("tabs: spaces without a run remember Files and Changes as before", async () => {
  const w = await world({ runs: [], shown: "files", panels: { s2: "changes", s3: null } });
  assert.deepEqual(w.settled(), []); // the first space follows the layout
  assert.deepEqual(w.memory(), { s1: "files", s2: "changes", s3: null });
  assert.deepEqual(w.go("s2"), ["select changes", "show"]);
  assert.deepEqual(w.go("s3"), ["hide"]);
  assert.deepEqual(w.go("s1"), ["select files", "show"]);
  click(w.draw(), "panel-files", w.cx); w.draw();
  assert.deepEqual([w.shows(), w.memory()], [null, { s1: null, s2: "changes", s3: null }]);
});

test("tabs: a switch never leaves Run or Issue showing, and going back restores it", async () => {
  const w = await world({ runs: DONE });
  for (const id of ["run", "issue"]) {
    click(w.draw(), "panel-" + id, w.cx); w.draw();
    assert.equal(w.shows(), id);
    assert.deepEqual(w.go("s2"), ["hide"]);
    assert.deepEqual(w.go("s1"), ["select " + id, "show"]);
  }
  assert.deepEqual(w.memory(), { s1: "issue", s2: null });
});

test("tabs: when the run detaches while its space shows, its panels close and are remembered", async () => {
  const w = await world({ runs: DONE, shown: "run", panels: { s1: "run" } });
  assert.deepEqual(w.settled(), []);
  await w.list([]);
  assert.deepEqual(w.settled(), ["hide"]);
  assert.deepEqual([w.shows(), w.memory().s1], [null, "run"]);
  const issue = await world({ runs: DONE, shown: "issue", panels: { s1: "issue" } });
  await issue.list([run("b", { status: "done", created: 2, issue: null, goal: "g" })]);
  assert.deepEqual(issue.settled(), ["hide"]);
});

test("tabs: a layout that refuses to close is asked once", async () => {
  const w = await world({ runs: [], shown: "run", panels: { s1: "run" } });
  w.deaf = true;
  w.draw(); assert.deepEqual(w.commands, ["hide"]);
  for (let i = 0; i < 3; i++) { w.expire(); w.draw(); assert.deepEqual(w.commands, []); }
});

test("tabs: before the runs have loaded nothing closes and nothing is forgotten", async () => {
  const w = await world({ runs: DONE, loaded: false, shown: "run", panels: { s1: "run", s2: "files" } });
  assert.deepEqual(w.settled(), []);
  assert.deepEqual(w.go("s2"), ["select files", "show"]);
  assert.deepEqual(w.go("s1"), []); // its panel is Run: not known yet
  assert.deepEqual(w.memory(), { s1: "run", s2: "files" });
  await w.list(DONE);
  assert.deepEqual(w.settled(), ["select run", "show"]);
  assert.deepEqual(w.memory(), { s1: "run", s2: "files" });

  const other = await world({ loaded: false, shown: "files", panels: { s1: "run" } });
  assert.deepEqual([other.settled(), other.memory()], [[], { s1: "run" }]);
});

test("tabs: a new run opens Run once, unless a panel is open", async () => {
  const w = await world({ runs: [] });
  assert.deepEqual(w.settled(), []);
  await w.list([run("a")]);
  assert.deepEqual(w.settled(), ["select run", "show"]);
  assert.deepEqual([w.opened(), w.memory().s1], [["a"], "run"]);
  click(w.draw(), "panel-run", w.cx); w.draw(); // the person closes it
  await w.list([run("a", { status: "needs-you" })]);
  assert.deepEqual([w.settled(), w.shows()], [[], null]);
  w.go("s2");
  assert.deepEqual(w.go("s1"), []);
  await w.list([run("b", { created: 2 }), run("a")]);
  assert.deepEqual(w.settled(), ["select run", "show"]);

  const busy = await world({ shown: "files" });
  assert.deepEqual([busy.settled(), busy.shows(), busy.opened()], [[], "files", ["a"]]);
  const over = await world({ runs: DONE });
  assert.deepEqual([over.settled(), over.opened()], [[], []]);
});

test("tabs: a new run in another space opens Run when the person goes there", async () => {
  const w = await world({ runs: [run("a", { space: "s2" })], shown: "files" });
  w.settled();
  assert.deepEqual(w.opened(), []);
  assert.deepEqual(w.go("s2"), ["select run", "show"]);
  assert.deepEqual(w.opened(), ["a"]);
});

test("strip: shows in a space with a run, hides in the others, one command per switch", async () => {
  const w = await world({ runs: [run("a"), run("b", { space: "s3", status: "done" })], strip: false });
  assert.deepEqual([w.stripped(), w.stripShows()], [["show"], true]);
  assert.deepEqual([w.stripped("s2"), w.stripShows()], [["hide"], false]);
  assert.deepEqual([w.stripped("s3"), w.stripShows()], [["show"], true]);
  assert.deepEqual(w.stripped("s1"), []); // both have one
  await w.list([]);
  assert.deepEqual([w.stripped(), w.stripShows()], [["hide"], false]);
});

test("strip: switches faster than the layout still end right", async () => {
  const w = await world({ strip: true });
  w.stripped();
  const late = () => w.queue.splice(0), draw = (id) => { w.active = id; const q = late(); w.draw(); w.queue.unshift(...q); };
  w.strip = [];
  draw("s2"); draw("s1"); draw("s2"); draw("s1");
  assert.deepEqual([w.stripped("s2"), w.stripShows()].at(-1), false);
  assert.equal((w.stripped("s1"), w.stripShows()), true);
});

test("strip: a layout that refuses is asked once per switch", async () => {
  const w = await world({ strip: false });
  w.stripDeaf = true;
  assert.deepEqual(w.stripped(), ["show"]);
  w.expire();
  assert.deepEqual(w.stripped(), []);
  assert.deepEqual(w.stripped("s2"), []);
  w.stripDeaf = false;
  assert.deepEqual([w.stripped("s1"), w.stripShows()], [["show"], true]);
});

test("strip: left alone before the runs have loaded, and when the option moves it to the Run tab", async () => {
  for (const strip of [true, false]) {
    const w = await world({ loaded: false, strip });
    assert.deepEqual([w.stripped(), w.stripped("s2"), w.stripShows()], [[], [], strip]);
    await w.list([run("a")]);
    assert.deepEqual([w.stripped(), w.stripShows()], [strip ? ["hide"] : [], false]);
    const tab = await world({ strip, option: "tab" });
    assert.deepEqual([tab.stripped(), tab.stripped("s2")], [[], []]);
    tab.option = "strip";
    assert.equal((tab.stripped("s1"), tab.stripShows()), true);
  }
});

test("strip: under it the active tab doesn't take a program's background", async () => {
  const black = (w) => { host.panes = () => [{ tab: "t", program_background: "#000000" }]; const { spaces } = host; host.spaces = () => spaces().map((s) => ({ ...s, tabs: s.id === "s1" ? [{ id: "t", name: "x", active: true }] : [] })); w.draw(); return called(byId(w.draw(), "tab-t"), "bg")[0]; };
  assert.equal(black(await world({ strip: false, runs: [] })), "#000000");
  assert.equal(black(await world({ strip: true })), "<background>");
  assert.equal(black(await world({ strip: true, option: "tab" })), "#000000"); // the option hides it
});

const ALL = { s1: "changes", s2: "changes", s3: "changes" }; // the panel each space remembers
test("band: only over Changes, in a local repository, without a run that is going", async () => {
  const git = { "/w/s1": true, "/w/s2": true }, w = await world({ runs: [run("a")], shown: "changes", band: false, git, panels: ALL });
  assert.deepEqual([await w.banded(), w.bandShows(), w.asks], [[], false, []]); // a run is going: git isn't asked
  assert.deepEqual([await w.banded("s2"), w.bandShows()], [["show"], true]);
  assert.deepEqual([await w.banded("s3"), w.bandShows()], [["hide"], false]); // not in git
  await w.banded("s2"); assert.equal(w.bandShows(), true);
  w.choose("files"); assert.deepEqual([await w.banded(), w.bandShows()], [["hide"], false]);
  w.choose("changes"); assert.deepEqual([await w.banded(), w.bandShows()], [["show"], true]);
  w.choose("changes"); await w.banded(); // closes the panel
  assert.equal(w.bandShows(), false);
});

test("band: a run that ended doesn't prevent it, one that starts hides it", async () => {
  const w = await world({ runs: DONE, shown: "changes", band: false, git: { "/w/s1": true } });
  assert.deepEqual([await w.banded(), w.bandShows()], [["show"], true]);
  await w.list([run("b", { created: 2, adopted: true, issue: null }), ...DONE]);
  assert.deepEqual([await w.banded(), w.bandShows()], [["hide"], false]);
  await w.list([run("b", { created: 2, adopted: true, issue: null, status: "stopped" })]);
  assert.deepEqual([await w.banded(), w.bandShows()], [["show"], true]);
});

test("band: never on another machine, nor before the runs are known; one left from before hides", async () => {
  const w = await world({ loaded: false, shown: "changes", band: true, git: { "/w/s1": true } });
  assert.deepEqual([await w.banded(), w.bandShows()], [["hide"], false]);
  await w.list([]); await w.banded(); assert.equal(w.bandShows(), true);
  const { spaces } = host; host.spaces = () => spaces().map((s) => ({ ...s, machine: "vps" }));
  assert.deepEqual([await w.banded(), w.bandShows()], [["hide"], false]);
  const none = await world({ runs: [], shown: "changes" }); // a layout without the band
  assert.deepEqual([await none.banded(), none.asks], [[], []]);
});

test("band: a folder that becomes a repository is noticed the next time Changes opens", async () => {
  const w = await world({ runs: [], shown: "changes", band: false, panels: ALL });
  await w.banded(); assert.equal(w.bandShows(), false);
  w.git = { "/w/s1": true };
  await w.banded("s2"); await w.banded("s1");
  assert.equal(w.bandShows(), true);
  assert.equal(w.asks.filter((x) => x === "/w/s1").length, 2); // once per visit
});
