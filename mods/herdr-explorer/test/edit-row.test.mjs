// The name being typed, the delete that waits for its dialog and the three file operations, on views/edit.ts alone: no
// explorer and no tree.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { all, calls, host, onExec, says, settle } from "../../../shared/testing/fakes.ts";
import { clockCx } from "../../../shared/testing/clock.ts";
import { scriptedHost, TEST_THEME } from "../../../shared/testing/scripted.ts";

const { EditRow } = await import("../views/edit.ts");

beforeEach(() => {
  scriptedHost();
});

const row = (path, dir = false) => ({ path, dir, depth: path.split("/").length - 1, name: path.slice(path.lastIndexOf("/") + 1) });
const ROWS = [row("src", true), row("src/a.js"), row(".env"), row("x.test.js")];

/** An edit row of its own, on a panel that shows /repo, over a tree that only notes what it is asked. */
function make({ root = "/repo", on = null, open = [] } = {}) {
  const cx = host.inputCx = clockCx(), said = [], focus = cx.focus_handle();
  const place = { root, on, gen: 1 }, keyboard = { typing: null, pending: "g", jump: {} };
  const tree = { open: new Set(open), rows: () => ROWS, toggle: rel => said.push(["toggle", rel]), invalidateRows() {},
    scrollTo() {}, moveState: (from, to) => said.push(["moveState", from, to]),
    removed: (rel, next) => said.push(["removed", rel, next]), showChanged: async what => { said.push(["showChanged", what]); } };
  const part = new EditRow({ place, keyboard, focus, open: (rel, f) => said.push(["open", rel, f]), tree });
  return { part, cx, place, keyboard, focus, said };
}

/** Types `name` into the edit that is open and presses Enter. */
async function enter(f, name) {
  if (name !== undefined) f.part.editInput.set_value(name);
  f.part.editInput.tell("submit", {}, f.cx);
  await settle();
}
const scripts = () => calls.exec.map(c => [c.command, ...c.args.slice(c.command === "sh" ? 3 : 0)]);

test("edit row: a types a new name in the selected folder, else beside the selected file", () => {
  for (const [on, parent, said] of [[row("src", true), "src", [["toggle", "src"]]], [row("src/a.js"), "src", [["toggle", "src"]]],
    [row(".env"), "", []], [null, "", []]]) {
    const f = make();
    f.part.startCreate(on, f.cx);
    assert.deepEqual(f.part.edit, { kind: "new", parent, error: null, busy: false }, on?.path);
    assert.deepEqual([f.said, f.part.editInput.value(), f.keyboard.typing], [said, "", "edit"], on?.path);
    assert.deepEqual([f.keyboard.pending, f.keyboard.jump], [null, null]);
  }
  const open = make({ open: ["src"] });
  open.part.startCreate(row("src", true), open.cx);
  assert.deepEqual(open.said, [], "an open folder stays open");
  const none = make({ root: null });
  none.part.startCreate(null, none.cx);
  assert.equal(none.part.edit, null);
});

test("edit row: r starts on the name with the part before the extension selected", () => {
  for (const [on, end] of [[row("src", true), 3], [row("src/a.js"), 1], [row(".env"), 4], [row("x.test.js"), 6]]) {
    const f = make();
    f.part.startRename(on);
    assert.deepEqual(f.part.edit, { kind: "rename", path: on.path, dir: on.dir, error: null, busy: false });
    assert.deepEqual([f.part.editInput.value(), f.part.editInput.selected], [on.name, { start: 0, end }], on.path);
  }
  for (const on of [undefined, { ...row(".env"), edit: true }]) {
    const f = make();
    f.part.startRename(on);
    assert.equal(f.part.edit, null);
  }
});

test("edit row: Enter creates the entry, shows it, and opens a file but not a folder", async () => {
  for (const [typed, rel, opens] of [["b.js", "src/b.js", true], ["lib/", "src/lib", false]]) {
    scriptedHost();
    const f = make({ open: ["src"] });
    f.part.startCreate(row("src", true), f.cx);
    await enter(f, typed);
    assert.deepEqual(scripts(), [["sh", `/repo/${rel}`, opens ? "f" : "d"]]);
    assert.deepEqual(f.said, [["showChanged", { show: rel, changed: [`/repo/${rel}`] }],
      ...(opens ? [["open", rel, true]] : [])]);
    assert.deepEqual([f.part.edit, f.focus.focusCalls], [null, 1], "the tree has the keyboard again");
  }
});

test("edit row: Enter renames, moves the folds along and lists the folder again", async () => {
  const f = make();
  f.part.startRename(row("src/a.js"));
  await enter(f, "b.js");
  assert.deepEqual(scripts(), [["sh", "/repo/src/a.js", "/repo/src/b.js"]]);
  assert.deepEqual(f.said, [["moveState", "src/a.js", "src/b.js"],
    ["showChanged", { show: "src/b.js", list: ["src"], changed: ["/repo/src/a.js", "/repo/src/b.js"] }]]);

  scriptedHost();
  const same = make();
  same.part.startRename(row("src/a.js"));
  await enter(same);
  assert.deepEqual([same.part.edit, scripts(), same.said], [null, [], []], "an unchanged name runs nothing");
});

test("edit row: a bad or a taken name stays open with the reason, until something is typed", async () => {
  const f = make();
  f.part.startCreate(null, f.cx);
  await enter(f, "../x");
  assert.match(f.part.edit.error, /\.\./);
  assert.deepEqual(scripts(), []);

  onExec("sh", () => ({ code: 3, stdout: "", stderr: "" }));
  await enter(f, ".env");
  assert.deepEqual([f.part.edit.error, f.part.edit.busy, f.said], ['".env" already exists', false, []]);
  f.part.editInput.tell("change", {}, f.cx);
  assert.equal(f.part.edit.error, null);
});

/** Every command waits until the test answers it. */
function waiting() {
  const runs = [];
  onExec(() => true, () => new Promise(answer => { runs.push(answer); }));
  return runs;
}
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });

test("edit row: while an operation runs, Enter does nothing more and a click away does not end the edit", async () => {
  const runs = waiting(), f = make();
  f.part.startCreate(null, f.cx);
  await enter(f, "b.js");
  await enter(f);
  f.part.editInput.blur();
  assert.deepEqual([runs.length, f.part.edit.busy], [1, true]);
});

test("edit row: an operation that ends after the folder changed shows and opens nothing", async () => {
  const runs = waiting(), f = make();
  f.part.startCreate(null, f.cx);
  await enter(f, "b.js");
  f.place.root = "/other"; f.place.gen++;
  f.part.reset();
  runs[0](ok());
  await settle();
  assert.deepEqual([f.part.edit, f.said], [null, []]);
});

test("edit row: a click away ends the edit and leaves the keyboard there; cancelEdit gives it to the tree", () => {
  const f = make();
  f.part.startCreate(null, f.cx);
  f.part.editInput.blur();
  assert.deepEqual([f.part.edit, f.focus.focusCalls, f.keyboard.typing], [null, 0, null]);
  f.part.startCreate(null, f.cx);
  f.part.cancelEdit();
  assert.deepEqual([f.part.edit, f.focus.focusCalls], [null, 1]);
});

test("edit row: d asks in Herdr's dialog, which says whether the Trash takes it", async () => {
  for (const [on, tool, title] of [["rm-box", "rm", "Delete “src” for good?"], ["gio-box", "gio", "Move “src” to the Trash?"]]) {
    scriptedHost();
    onExec("sh", () => ok(`${tool}\n`));
    const f = make({ on });
    f.part.askDelete(row("src", true), f.cx);
    await settle();
    assert.equal(calls.openOverlay[0].props.title, title);
    assert.deepEqual([f.part.pendingDelete.rel, f.part.pendingDelete.abs], ["src", "/repo/src"]);
  }
});

/** An edit row whose dialog asks about `src`, on a machine of its own. */
async function asked(on) {
  onExec("sh", () => ok("rm\n"));
  const f = make({ on });
  f.part.askDelete(row("src", true), f.cx);
  await settle();
  return f;
}
const removals = () => calls.exec.filter(c => c.command === "rm").map(c => c.args.at(-1));

test("edit row: the dialog's yes deletes, selects the row after what went, and takes the keyboard", async () => {
  const f = await asked("box-1");
  await f.part.deleteConfirmed(f.cx);
  assert.deepEqual(removals(), ["/repo/src"]);
  assert.deepEqual(f.said, [["removed", "src", ".env"], ["showChanged", { list: [""], changed: ["/repo/src"] }]]);
  assert.deepEqual([f.part.pendingDelete, f.focus.focusCalls], [null, 1]);
});

test("edit row: a yes that is forgotten, late or of another folder deletes nothing", async () => {
  const spoil = {
    forgotten: f => f.part.forgetDelete(),
    reset: f => f.part.reset(),
    late: f => { f.part.pendingDelete.at -= 5 * 60 * 1000 + 1; },
    "of another folder": f => { f.place.gen++; },
  };
  for (const [what, change] of Object.entries(spoil)) {
    scriptedHost();
    const f = await asked(`box ${what}`);
    change(f);
    await f.part.deleteConfirmed(f.cx);
    assert.deepEqual([removals(), f.said], [[], []], what);
  }
});

test("edit row: a delete that ends after the folder changed leaves the new folder's tree and keyboard alone", async () => {
  let done;
  onExec("rm", () => new Promise(resolve => { done = resolve; }));
  const f = await asked("slow-rm-box");
  const deleting = f.part.deleteConfirmed(f.cx);
  await settle();
  f.place.gen++;
  done(ok());
  await deleting;
  assert.deepEqual([removals(), f.said, f.focus.focusCalls], [["/repo/src"], [], 0]);
});

test("edit row: no dialog opens when the folder changed while the Trash was looked for", async () => {
  const runs = waiting(), f = make({ on: "slow-box" });
  f.part.askDelete(row("src", true), f.cx);
  await settle();
  f.place.gen++;
  runs[0](ok("rm\n"));
  await settle();
  assert.deepEqual([calls.openOverlay.length, f.part.pendingDelete], [0, null]);
});

test("edit row: the row shows a folder once the name ends with /, and the line below says what Enter does", () => {
  const icons = el => all(el).filter(x => x.fake.tag === "svg").map(x => x.fake.args[0].split("/").pop());
  const f = make();
  f.part.startCreate(null, f.cx);
  const draw = () => icons(f.part.draw({ path: "\0new", depth: 0, dir: false, name: "", edit: true }, TEST_THEME));
  assert.deepEqual(draw(), ["file.svg"]);
  f.part.editInput.set_value("lib/");
  assert.deepEqual(draw(), ["folder.svg"]);

  const line = () => says(f.part.status(TEST_THEME));
  assert.equal(line(), "Enter creates · end with / for a folder · Esc cancels");
  f.part.edit.busy = true;
  assert.equal(line(), "Working…");
  f.part.edit.error = "no";
  assert.equal(line(), "no");
  f.part.cancelEdit();
  f.part.startRename(row(".env"));
  assert.equal(line(), "Enter renames · Esc cancels");
});
