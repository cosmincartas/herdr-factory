// The Add a project dialog: what it shows, what it refuses, closing it, and its keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, ISSUES, file, hold, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const APP = repo("/code/app", { origin: "git@github.com:Own/app.git" });
const LIB = repo("/code/lib", { origin: "git@github.com:own/lib" });
const folders = () => ({
  "/code/app": APP, "/code/lib": LIB, "/code/bare": repo("/code/bare"), "/plain": null,
  "/code/app/src": APP, "/trees/fix": { ...APP, top: "/trees/fix" }, "/code/lib/src": LIB,
});
const taken = 'This repository is already in the Factory, as the project "app".';

/** `s.picks` is what the folder picker answers next; `s.asked` how often it was opened. */
async function open({ projects = [project("app")], files, props, more } = {}) {
  const w = world({ files: { [FILE]: file(...projects), ...files }, folders: folders(), open: ["/code/lib"], more });
  const s = { w, picks: "/code/lib", asked: 0, closed: [], focused: 0 };
  host.props = () => ({ overlay: "o1", ...props });
  host.closeOverlay = (id) => s.closed.push(id);
  host.pickFolder = async () => { s.asked++; return s.picks; };
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.timer.after = () => ({ cancel() {} }); // the wait before an issue's comments are fetched
  cx.timer.every = (ms, f) => { cx.timers.push([ms, f]); return { cancel() {} }; };
  cx.focus_handle = () => ({ focus: () => { s.focused++; } });
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  const text = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  const off = (id) => called(byId(draw(), id), "opacity") !== undefined;
  const key = async (name, more) => { called(byId(draw(), "factory"), "on_key_down")[0]({ key: name, modifiers: {}, ...more }, cx); await settle(); };
  const escape = async () => { called(byId(draw(), "factory"), "on_action")[1]({}, cx); await settle(); };
  const shown = () => !!byId(draw(), "add-project");
  /** Opens the dialog and picks a folder. */
  const choose = async (folder) => {
    if (!shown()) await tap("projects-add");
    s.picks = folder;
    await tap("add-choose");
  };
  return Object.assign(s, { cx, view, draw, tap, text, off, key, escape, shown, choose });
}
const gitOf = (folder) => (command, args) => command === "git" && args[1] === folder;
/** Another window's write; the screen hasn't read it yet. */
const elsewhere = (s, ...projects) => s.w.files.set(FILE, file(...projects));

test("+ opens it from every page, and + Add a project opens the same one; the page behind stays", async () => {
  const s = await open();
  const pages = [["nav-dashboard", "page-dashboard"], ["project-app", "issues"], ["tab-setup", "setup"], ["menu-connections", "page-connections"]];
  for (const [nav, page] of pages) {
    await s.tap(nav);
    await s.tap("projects-add");
    assert.ok(s.shown() && byId(s.draw(), page), page);
    assert.equal(s.text("add-folder"), "No folder chosen");
    assert.ok(s.off("add-go-ahead"));
    assert.equal(s.text("add-project"), "Add a project\nFolder\nNo folder chosen\nChoose folder…\nCancel\nAdd project", "it lists no repositories");
    await s.tap("add-cancel");
    assert.ok(!s.shown() && byId(s.draw(), page), page);
  }
  const empty = await open({ projects: [] });
  await empty.tap("empty-add");
  assert.ok(empty.shown());
  const backdrop = byId(empty.draw(), "add-backdrop");
  assert.ok(called(backdrop, "absolute") && called(backdrop, "inset_0") && called(backdrop, "bg"));
});

test("a valid folder shows its path and issue source; Add project makes it and opens its Setup", async () => {
  const s = await open();
  await s.choose("/code/lib");
  assert.equal(s.text("add-folder"), "/code/lib");
  assert.equal(s.text("add-source"), "Issues will come from GitHub own/lib. You can change this in Setup.");
  assert.ok(!s.off("add-go-ahead"));
  assert.deepEqual(s.w.writes, []);
  const fetches = () => s.w.commands.filter(([, script]) => script?.endsWith("issues.mjs")).length, before = fetches();
  await s.tap("add-go-ahead");
  assert.deepEqual(s.w.saved()[1], { id: "lib", name: "lib", root: "/code/lib", color: "ansi3", github: ["own/lib"], jira: [] });
  assert.ok(!s.shown() && byId(s.draw(), "page-project-lib") && byId(s.draw(), "setup"));
  assert.ok(fetches() > before, "the new project's issues are fetched");
});

test("no GitHub remote: it says so and can still be added", async () => {
  const s = await open();
  await s.choose("/code/bare");
  assert.equal(s.text("add-source"), "It has no GitHub remote. You can add an issue source in Setup.");
  await s.tap("add-go-ahead");
  assert.deepEqual(s.w.saved()[1].github, []);
});

test("Checking… while git looks, with Add project disabled; a newer choice supersedes it", async () => {
  const s = await open();
  const release = hold("exec", gitOf("/code/lib"));
  await s.choose("/code/lib");
  assert.equal(s.text("add-checking"), "Checking…");
  assert.ok(s.off("add-go-ahead"));
  await s.tap("add-go-ahead");
  await s.key("enter");
  await s.choose("/code/bare");
  release();
  await settle();
  assert.equal(s.text("add-folder"), "/code/bare");
  assert.match(s.text("add-source"), /no GitHub remote/);
  assert.deepEqual(s.w.writes, []);
});

test("the root, a subfolder or a linked worktree of a project's repository is refused", async () => {
  const s = await open();
  for (const folder of ["/code/app", "/code/app/src", "/trees/fix"]) {
    await s.choose(folder);
    assert.deepEqual([s.text("add-folder"), s.text("add-error"), s.off("add-go-ahead"), s.text("add-source")], [folder, "✕\n" + taken, true, null]);
    await s.tap("add-go-ahead");
    await s.key("enter");
  }
  assert.deepEqual(s.w.writes, []);
});

test("a subfolder of a new repository is saved with its main checkout", async () => {
  const s = await open();
  await s.choose("/code/lib/src");
  await s.tap("add-go-ahead");
  assert.equal(s.w.saved()[1].root, "/code/lib");
});

test("outside git, a gone folder and no git say why; a good folder clears it, a bad one disables again", async () => {
  const s = await open();
  for (const [folder, why] of [["/plain", "It isn't in a git repository."], ["/nowhere", "There is no such folder."]]) {
    await s.choose(folder);
    assert.deepEqual([s.text("add-error"), s.off("add-go-ahead")], ["✕\n" + why, true]);
    await s.choose("/code/lib");
    assert.deepEqual([s.text("add-error"), s.off("add-go-ahead")], [null, false]);
  }
  await s.choose("/plain");
  assert.deepEqual([s.text("add-source"), s.off("add-go-ahead")], [null, true]);
  const exec = host.exec;
  host.exec = async (command, args) => { if (command === "git") throw new Error("not found"); return exec(command, args); };
  await s.choose("/code/lib");
  assert.equal(s.text("add-error"), "✕\nGit couldn't be run: not found");
  assert.deepEqual(s.w.writes, []);
});

test("Add project has git look again: a folder that went is refused and the dialog stays", async () => {
  const s = await open();
  await s.choose("/code/lib");
  delete s.w.folders["/code/lib"];
  await s.tap("add-go-ahead");
  assert.deepEqual([s.text("add-error"), s.off("add-go-ahead"), s.w.writes], ["✕\nThere is no such folder.", true, []]);
});

test("a project added elsewhere before Add gives the refusal, not a second project", async () => {
  const s = await open();
  await s.choose("/code/lib");
  elsewhere(s, project("app"), project("lib", { name: "Theirs" }));
  await s.tap("add-go-ahead");
  assert.equal(s.text("add-error"), '✕\nThis repository is already in the Factory, as the project "Theirs".');
  assert.ok(s.shown() && s.off("add-go-ahead"));
  assert.deepEqual([s.w.saved().length, s.w.writes], [2, []]);
});

test("a save that fails shows in the dialog, which stays open and can try again", async () => {
  const s = await open(), write = host.writeTextFile;
  await s.choose("/code/lib");
  host.writeTextFile = async () => { throw new Error("disk full"); };
  await s.tap("add-go-ahead");
  assert.match(s.text("add-error"), /Couldn't save .*disk full/);
  assert.ok(s.shown() && !s.off("add-go-ahead") && !s.off("add-cancel"));
  host.writeTextFile = write;
  await s.tap("add-go-ahead");
  assert.equal(s.w.saved().length, 2);
});

/** A project's page with the dialog open on a good folder. */
async function onProject() {
  const s = await open();
  await s.tap("project-app");
  await s.choose("/code/lib");
  return s;
}

test("an Add that finds the page's project gone falls back to the Dashboard under the dialog", async () => {
  const s = await onProject();
  elsewhere(s, project("other", { root: "/code/lib" }));
  await s.tap("add-go-ahead");
  assert.ok(s.shown() && s.text("add-error"));
  assert.ok(byId(s.draw(), "past-runs"), "the page is the Dashboard");
});

test("from a project's page, a broken file at Add shows in the dialog and is not written", async () => {
  const s = await onProject();
  s.w.files.set(FILE, "{");
  await s.tap("add-go-ahead");
  assert.match(s.text("add-error"), /projects\.json can't be used/);
  assert.deepEqual([s.text("add-folder"), !!byId(s.draw(), "page-dashboard"), s.w.writes], ["/code/lib", true, []]);
});

test("the page's project removed elsewhere: the page falls back, the dialog and its folder stay", async () => {
  const s = await onProject();
  elsewhere(s);
  s.cx.timers[0][1](s.cx);
  await settle();
  assert.ok(byId(s.draw(), "page-dashboard"));
  assert.deepEqual([s.text("add-folder"), s.off("add-go-ahead")], ["/code/lib", false]);
  await s.tap("add-go-ahead");
  assert.ok(byId(s.draw(), "page-project-lib") && !s.shown());
});

test("a cancelled add that then finds a broken file leaves the reopened dialog", async () => {
  const s = await onProject();
  s.w.files.set(FILE, "{");
  const release = hold("readTextFile");
  await s.tap("add-go-ahead");
  await s.escape();
  await s.tap("projects-add");
  release();
  await settle();
  assert.ok(byId(s.draw(), "page-dashboard"));
  assert.deepEqual([s.shown(), s.text("add-error"), s.w.writes], [true, null, []]);
});

test("opening it drops a Change… pick that git is still looking at; the list stays", async () => {
  for (const cancel of [false, true]) {
    const s = await open();
    await s.tap("project-app");
    await s.tap("tab-setup");
    await s.tap("root-change");
    const release = hold("exec", gitOf("/code/lib"));
    await s.tap("choice-/code/lib");
    await s.tap("projects-add");
    if (cancel) await s.escape();
    release();
    await settle();
    assert.deepEqual([s.w.writes, !!byId(s.draw(), "choices"), s.shown()], [[], true, !cancel]);
  }
});

test("a long refusal scrolls, and everything else keeps its size", async () => {
  const s = await open({ projects: [project("app", { name: "word ".repeat(3000) })] });
  await s.choose("/code/app");
  const parts = byId(s.draw(), "add-project").fake.calls.filter(([k]) => k === "child").map(([, el]) => el);
  const message = parts.find((el) => called(el, "id")?.[0] === "add-error");
  for (const name of ["flex_initial", "min_h", "overflow_y_scroll"]) assert.ok(called(message, name), name);
  assert.equal(called(message, "flex_none"), undefined);
  assert.equal(parts.length, 4, "title, folder, message, buttons");
  for (const el of parts.filter((x) => x !== message)) assert.ok(called(el, "flex_none"));
});

const closers = [["Escape", (s) => s.escape()], ["Cancel", (s) => s.tap("add-cancel")]];

test("Escape and Cancel close only the dialog, in every state, and save nothing", async () => {
  for (const [name, close] of closers) {
    for (const folder of [null, "/code/lib", "/plain"]) {
      const s = await open();
      await s.tap("project-app");
      await s.tap("projects-add");
      if (folder) await s.choose(folder);
      await close(s);
      assert.deepEqual([s.shown(), s.closed, !!byId(s.draw(), "page-project-app"), s.w.writes], [false, [], true, []], name);
    }
  }
});

test("closed during the first check: its answer is dropped, also with a new dialog open", async () => {
  for (const [name, close] of closers) {
    const s = await open();
    const release = hold("exec", gitOf("/code/lib"));
    await s.choose("/code/lib");
    await close(s);
    assert.ok(!s.shown(), name);
    await s.tap("projects-add");
    release();
    await settle();
    assert.deepEqual([s.text("add-folder"), s.text("add-source"), s.text("add-error"), s.text("add-checking")], ["No folder chosen", null, null, null]);
  }
});

test("closed during the check after Add project: nothing is written", async () => {
  // Held: git's second look at the folder, then the lookup of a root that another window added.
  for (const folder of ["/code/lib", "/code/bare"]) {
    for (const [name, close] of closers) {
      const s = await open();
      await s.choose("/code/lib");
      elsewhere(s, project("app"), project("bare"));
      const release = hold("exec", gitOf(folder));
      await s.tap("add-go-ahead");
      assert.equal(s.text("add-checking"), "Checking…");
      assert.ok(s.off("add-go-ahead") && s.off("add-choose") && !s.off("add-cancel"));
      await close(s);
      await s.tap("projects-add");
      release();
      await settle();
      assert.deepEqual([s.w.writes, s.text("add-error"), !!byId(s.draw(), "page-dashboard")], [[], null, true], `${name} ${folder}`);
    }
  }
});

test("while the file is written it can't be closed", async () => {
  const s = await open();
  await s.choose("/code/lib");
  const release = hold("writeTextFile");
  await s.tap("add-go-ahead");
  assert.ok(s.off("add-cancel"));
  await s.escape();
  await s.tap("add-cancel");
  assert.deepEqual([s.shown(), s.closed], [true, []]);
  release();
  await settle();
  assert.ok(byId(s.draw(), "page-project-lib") && !s.shown());
});

test("cancelling the picker changes nothing; a failing one counts as cancelled", async () => {
  const s = await open();
  await s.choose("/code/lib");
  const before = s.text("add-project");
  await s.choose(null);
  assert.equal(s.text("add-project"), before);
  host.pickFolder = async () => { throw new Error("no portal"); };
  await s.tap("add-choose");
  assert.equal(s.text("add-project"), before);
  assert.ok(!s.off("add-go-ahead"));
});

test("one picker at a time, and its late answer is dropped with a new dialog open", async () => {
  const s = await open();
  let give, asked = 0;
  host.pickFolder = () => { asked++; return new Promise((done) => { give = done; }); };
  await s.tap("projects-add");
  await s.tap("add-choose");
  assert.ok(s.off("add-choose"));
  await s.tap("add-choose");
  await s.key("enter");
  assert.equal(asked, 1);
  await s.escape();
  await s.tap("projects-add");
  give("/code/lib");
  await settle();
  assert.deepEqual([s.text("add-folder"), s.text("add-checking")], ["No folder chosen", null]);
});

test("an error of an earlier dialog doesn't come back", async () => {
  const s = await open();
  await s.choose("/plain");
  await s.escape();
  await s.tap("projects-add");
  assert.deepEqual([s.text("add-error"), s.text("add-folder")], [null, "No folder chosen"]);
});

const NOW = Date.now(); // one time, so that APP-1, APP-2, APP-3 always sort in that order
const issue = (ref) => ({ key: `jira:${ref}`, source: "jira", provider: "jira", ref, title: "Title " + ref, url: "https://x.test/" + ref,
  status: "Open", category: "todo", type: null, priority: null, assignees: [], labels: [], updated: NOW - Number(ref.slice(4)) * 60e3, body: "", assignedToMe: false });
const issues = () => JSON.stringify({ version: 1, generated: Date.now(), projects: [{ id: "app", github: [], jira: ["APP"], units: ["jira:APP"] }],
  units: [{ id: "jira:APP", provider: "jira", name: "APP", source: "jira", host: "https://jira.test", limit: 100, fetched: Date.now(), truncated: false, error: null,
    issues: [issue("APP-1"), issue("APP-2"), issue("APP-3")] }] });

test("keys, a press and the wheel don't reach the page behind; the text field loses the keyboard", async () => {
  const s = await open({ projects: [project("app", { jira: ["APP"] })], files: { [ISSUES]: issues() } });
  await s.tap("project-app");
  await s.key("j");
  await s.key("j"); // the middle row: up and down both have somewhere to go
  s.view.issues.search.focus();
  const before = s.focused;
  await s.tap("projects-add");
  assert.ok(s.focused > before);
  assert.equal(s.view.keyboard.typing, null);
  const page = () => ({
    selected: s.view.issues.selected, editing: s.view.keyboard.typing, startWork: !!byId(s.draw(), "start-work"), dialog: s.shown(),
    ran: s.w.commands.filter(([c, script]) => c === "xdg-open" || script?.endsWith("issues.mjs")).length,
  });
  const still = page();
  assert.deepEqual([still.selected, still.ran], ["jira:APP-2", 0]);
  for (const k of ["j", "k", "down", "up", "/", "r", "o", "s"]) {
    await s.key(k);
    assert.deepEqual(page(), still, k);
  }
  called(byId(s.draw(), "factory"), "on_key_up")[0]({}, s.cx);
  const backdrop = byId(s.draw(), "add-backdrop");
  assert.equal(called(backdrop, "on_click"), undefined);
  for (const event of ["on_mouse_down", "on_scroll_wheel"]) {
    let stopped = 0;
    called(backdrop, event).at(-1)({}, { stop_propagation: () => { stopped++; } });
    assert.equal(stopped, 1, event);
  }
});

test("while a second picker is open, Enter and Add project write nothing", async () => {
  const s = await open();
  await s.choose("/code/lib");
  let give;
  host.pickFolder = () => new Promise((done) => { give = done; });
  await s.tap("add-choose");
  assert.ok(s.off("add-go-ahead"));
  await s.key("enter");
  await s.tap("add-go-ahead");
  assert.deepEqual(s.w.writes, []);
  give(null);
  await settle();
  assert.ok(!s.off("add-go-ahead"));
});

test("Enter presses Add project once; a held Enter and a modified one do nothing", async () => {
  const s = await open();
  await s.choose("/code/lib");
  await s.key("enter", { is_held: true });
  await s.key("enter", { modifiers: { control: true } });
  assert.deepEqual(s.w.writes, []);
  const release = hold("writeTextFile");
  await s.key("enter");
  await s.key("enter");
  await s.key("enter", { is_held: true });
  release();
  await settle();
  assert.deepEqual([s.w.writes, s.w.saved().length], [[FILE], 2]);
});

test("opened while From New space is still looking: the page isn't switched behind it", async () => {
  let release;
  const gate = new Promise((done) => { release = done; });
  const s = await open({ props: { project: "here" }, more: { spaces: () => [{ id: "s0", tabs: [], folder: "/code/app", active: true }] , readTextFile: async () => { await gate; return file(project("app")); } } });
  s.view.store.loaded = true;
  await s.tap("projects-add");
  release();
  await settle();
  assert.ok(s.shown() && byId(s.draw(), "page-dashboard"));
});

test("a long path keeps its end; long names are not cut off the screen", async () => {
  const long = "/code/" + "deep/".repeat(40) + "the-end";
  const s = await open();
  s.w.folders[long] = repo(long);
  await s.choose(long);
  assert.match(s.text("add-folder"), /^\/code\/.*….*\/the-end$/);
  assert.ok([..."" + s.text("add-folder")].length <= 60);
  for (const el of all(s.draw()).filter((x) => ["add-folder", "add-source"].includes(called(x, "id")?.[0]))) assert.ok(called(el, "min_w"));
});
