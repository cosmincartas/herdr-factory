// File operations: a (new), r (rename) and d (delete) in the tree, and fileops.js underneath.
//
// fileops.js runs against a real temp folder. The Explorer tests do too (real exec), except the
// Trash probe, which is answered "rm" so a test never moves anything to this machine's Trash.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { mkdir, mkdtemp, readdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { calls, host, onExec } from "../../../shared/testing/fakes.ts";
import { clockCx } from "../../../shared/testing/clock.ts";
import { pushCommand, realExec, scriptedHost } from "../../../shared/testing/scripted.ts";

const { createEntry, deleteEntry, parseName, renameEntry, trashTool } = await import("../data/fileops.ts");
const { listFolder } = await import("../data/listing.ts");
const { default: Explorer } = await import("../main.ts");

/** The Trash probe (fileops.js's TRASH script) answered with `tool` for machine `on`. */
const probe = (tool, on = null) => onExec((command, args, options) =>
  command === "sh" && String(args[1]).includes("uname") && (options?.on ?? null) === on,
() => ({ code: 0, stdout: `${tool}\n`, stderr: "" }));

beforeEach(() => {
  scriptedHost();
  host.exec = realExec;
  probe("rm");  // nothing here reaches the real Trash
});

const tempRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), "herdr-explorer-ops-"));
  await mkdir(join(root, "src", "lib"), { recursive: true });
  await writeFile(join(root, "src", "main.js"), "main");
  await writeFile(join(root, "src", "lib", "util.js"), "util");
  await writeFile(join(root, "README.md"), "readme");
  return root;
};

/** Waits (real time) until `check` holds. */
async function until(check, what, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const key = (explorer, cx, keystroke, key_char = keystroke.length === 1 ? keystroke : undefined) =>
  explorer.key({ keystroke, key_char, key: keystroke }, cx);

/** An Explorer on a real folder, its root listed, with `open` folders listed too, focused. */
async function seeded(open = []) {
  host.checking = () => true;
  const root = await tempRoot();
  const cx = host.inputCx = clockCx();
  const explorer = new Explorer();
  explorer.init(undefined, cx);
  explorer.place.root = root;
  explorer.place.gen = 1;
  explorer.tree.entries.set("", await listFolder(root, null));
  for (const rel of open) { explorer.tree.open.add(rel); explorer.tree.entries.set(rel, await listFolder(join(root, rel), null)); }
  explorer.tree.invalidateRows();
  explorer.handle.focus();
  return { explorer, cx, root };
}

// ---- parseName ----

test("parseName: a name, a nested path, and a trailing / for a folder", () => {
  assert.deepEqual(parseName("  a.js "), { rel: "a.js", dir: false });
  assert.deepEqual(parseName("a/b/c.js"), { rel: "a/b/c.js", dir: false });
  assert.deepEqual(parseName("docs/"), { rel: "docs", dir: true });
  assert.deepEqual(parseName("a//b"), { rel: "a/b", dir: false });
});

test("parseName: refuses an empty name, an absolute path, . and .., and padded segments", () => {
  for (const bad of ["", "   ", "/etc/x", "../x", "a/../b", ".", "a/ b/c"]) {
    assert.ok(parseName(bad).error, `${JSON.stringify(bad)} is refused`);
  }
});

// ---- fileops.js ----

test("createEntry: makes a file, a folder, and the folders above them", async () => {
  const root = await tempRoot();
  await createEntry(join(root, "new.txt"), false, null);
  await createEntry(join(root, "a", "b", "c.txt"), false, null);
  await createEntry(join(root, "d", "e"), true, null);
  assert.ok((await stat(join(root, "new.txt"))).isFile());
  assert.ok((await stat(join(root, "a", "b", "c.txt"))).isFile());
  assert.ok((await stat(join(root, "d", "e"))).isDirectory());
});

test("createEntry: an existing name is refused and left as it was", async () => {
  const root = await tempRoot();
  await assert.rejects(createEntry(join(root, "README.md"), false, null), /"README.md" already exists/);
  await assert.rejects(createEntry(join(root, "src"), true, null), /"src" already exists/);
  assert.equal((await stat(join(root, "README.md"))).size, "readme".length);
});

test("renameEntry: renames, moves into a new folder, and never replaces", async () => {
  const root = await tempRoot();
  await renameEntry(join(root, "README.md"), join(root, "NOTES.md"), null);
  assert.ok(existsSync(join(root, "NOTES.md")) && !existsSync(join(root, "README.md")));
  await renameEntry(join(root, "NOTES.md"), join(root, "docs", "notes.md"), null);
  assert.ok(existsSync(join(root, "docs", "notes.md")));
  await assert.rejects(renameEntry(join(root, "src", "main.js"), join(root, "docs", "notes.md"), null), /"notes.md" already exists/);
  assert.ok(existsSync(join(root, "src", "main.js")));
  await assert.rejects(renameEntry(join(root, "gone.js"), join(root, "x.js"), null), /"gone.js" no longer exists/);
});

test("renameEntry: a change of case only is allowed", async () => {
  const root = await tempRoot();
  await renameEntry(join(root, "README.md"), join(root, "Readme.md"), null);
  assert.deepEqual((await readdir(root)).filter(n => /readme/i.test(n)), ["Readme.md"]);
});

test("deleteEntry: rm removes a folder and everything in it; / and relative paths are refused", async () => {
  const root = await tempRoot();
  await deleteEntry(join(root, "src"), "rm", null);
  assert.ok(!existsSync(join(root, "src")));
  await assert.rejects(deleteEntry("/", "rm", null), /Refusing/);
  await assert.rejects(deleteEntry("relative", "rm", null), /Refusing/);
});

test("trashTool: asks once per machine", async () => {
  probe("gio", "probe-once");
  assert.equal(await trashTool("probe-once"), "gio");
  assert.equal(await trashTool("probe-once"), "gio");
  assert.equal(calls.exec.filter(c => c.options?.on === "probe-once").length, 1);
});

// ---- the tree ----

test("a on a folder types the name at the top of that folder; Enter creates the file and opens it", async () => {
  const { explorer, cx, root } = await seeded();
  explorer.tree.cursor = "src";
  key(explorer, cx, "a");
  assert.equal(explorer.keyboard.typing, "edit", "the name input has the keyboard");
  assert.ok(explorer.tree.open.has("src"), "the folder opens");
  const rows = explorer.tree.rows(), at = rows.findIndex(r => r.edit);
  assert.equal(rows[at - 1].path, "src", "the name row is the folder's first child");
  assert.equal(rows[at].depth, 1);

  explorer.editRow.editInput.set_value("new.js");
  explorer.editRow.editInput.tell("submit", {}, cx);
  await until(() => explorer.tree.cursor === "src/new.js", "the cursor on the new file");
  assert.ok((await stat(join(root, "src", "new.js"))).isFile());
  assert.equal(explorer.editRow.edit, null);
  assert.ok(explorer.tree.rows().some(r => r.path === "src/new.js"), "the new file has a row");
  await until(() => calls.run.some(c => c.name === "terminal.open"), "the file opening");
  assert.equal(calls.run.find(c => c.name === "terminal.open").args.argv.at(-1), join(root, "src", "new.js"),
    "the new file opens in Neovim (a new nvim pane, as none is open)");
});

test("a on a file creates beside it; a trailing / makes a folder, which is not opened in the editor", async () => {
  const { explorer, cx, root } = await seeded(["src"]);
  explorer.tree.cursor = "src/main.js";
  key(explorer, cx, "a");
  assert.equal(explorer.editRow.edit.parent, "src");
  explorer.editRow.editInput.set_value("parts/deep/");
  explorer.editRow.editInput.tell("submit", {}, cx);
  await until(() => explorer.tree.cursor === "src/parts/deep", "the cursor on the new folder");
  assert.ok((await stat(join(root, "src", "parts", "deep"))).isDirectory());
  assert.ok(explorer.tree.open.has("src/parts"), "the folders above it open");
  assert.ok(explorer.tree.rows().some(r => r.path === "src/parts/deep"));
  assert.ok(!calls.run.some(c => c.name === "terminal.open"));
});

test("a with no cursor creates at the root", async () => {
  const { explorer, cx } = await seeded();
  key(explorer, cx, "a");
  assert.equal(explorer.editRow.edit.parent, "");
  assert.ok(explorer.tree.rows()[0].edit);
});

test("a name that exists keeps the input open with the reason", async () => {
  const { explorer, cx } = await seeded();
  key(explorer, cx, "a");
  explorer.editRow.editInput.set_value("README.md");
  explorer.editRow.editInput.tell("submit", {}, cx);
  await until(() => explorer.editRow.edit?.error, "the error");
  assert.match(explorer.editRow.edit.error, /already exists/);
  assert.equal(explorer.editRow.edit.busy, false);
  explorer.editRow.editInput.tell("change", {}, cx);
  assert.equal(explorer.editRow.edit.error, null, "typing clears it");
});

test("an invalid name is refused without running anything", async () => {
  const { explorer, cx } = await seeded();
  key(explorer, cx, "a");
  const before = calls.exec.length;
  explorer.editRow.editInput.set_value("../escape");
  explorer.editRow.editInput.tell("submit", {}, cx);
  assert.match(explorer.editRow.edit.error, /\.\./);
  assert.equal(calls.exec.length, before);
});

test("Esc cancels the name and gives the tree the keyboard back; a click away cancels without it", async () => {
  const { explorer, cx } = await seeded();
  key(explorer, cx, "a");
  explorer.handle.focused = false;
  key(explorer, cx, "escape");
  assert.equal(explorer.editRow.edit, null);
  assert.ok(explorer.handle.is_focused());
  assert.ok(!explorer.tree.rows().some(r => r.edit));

  key(explorer, cx, "a");
  explorer.handle.focused = false;
  const focusCalls = explorer.handle.focusCalls;
  explorer.editRow.editInput.blur();
  assert.equal(explorer.editRow.edit, null);
  assert.equal(explorer.handle.focusCalls, focusCalls, "a click elsewhere keeps its focus");
});

test("a click on the row being edited does not end the edit", async () => {
  const { explorer, cx } = await seeded();
  explorer.tree.cursor = "README.md";
  key(explorer, cx, "r");
  explorer.tree.clickTree("README.md", cx);
  assert.ok(explorer.editRow.edit, "still editing");
});

test("r types over the row with the name before the extension selected; Enter renames", async () => {
  const { explorer, cx, root } = await seeded();
  explorer.tree.cursor = "README.md";
  key(explorer, cx, "r");
  assert.equal(explorer.editRow.editInput.value(), "README.md");
  assert.deepEqual(explorer.editRow.editInput.selected, { start: 0, end: 6 });
  assert.ok(explorer.tree.rows().find(r => r.path === "README.md").edit, "the row itself is edited");
  explorer.editRow.editInput.set_value("NOTES.md");
  explorer.editRow.editInput.tell("submit", {}, cx);
  await until(() => explorer.tree.cursor === "NOTES.md" && explorer.tree.rows().some(r => r.path === "NOTES.md"), "the renamed row");
  assert.ok(existsSync(join(root, "NOTES.md")) && !existsSync(join(root, "README.md")));
  assert.ok(!explorer.tree.rows().some(r => r.path === "README.md"));
});

test("renaming an open folder keeps it and its open subfolders open under the new name", async () => {
  const { explorer, cx, root } = await seeded(["src", "src/lib"]);
  explorer.tree.cursor = "src";
  key(explorer, cx, "r");
  assert.deepEqual(explorer.editRow.editInput.selected, { start: 0, end: 3 }, "a folder's whole name is selected");
  explorer.editRow.editInput.set_value("source");
  explorer.editRow.editInput.tell("submit", {}, cx);
  // The cursor moves before the folders have been listed again.
  await until(() => explorer.tree.cursor === "source" && explorer.tree.rows().some(r => r.path === "source/lib/util.js"), "the renamed folder");
  assert.ok(existsSync(join(root, "source", "lib", "util.js")));
  assert.deepEqual([...explorer.tree.open].sort(), ["source", "source/lib"]);
});

test("an unchanged name ends the rename without running anything", async () => {
  const { explorer, cx } = await seeded();
  explorer.tree.cursor = "README.md";
  key(explorer, cx, "r");
  const before = calls.exec.length;
  explorer.editRow.editInput.tell("submit", {}, cx);
  assert.equal(explorer.editRow.edit, null);
  assert.equal(calls.exec.length, before);
});

test("d asks Herdr's confirm dialog; its answer deletes and selects the next row", async () => {
  const { explorer, cx, root } = await seeded(["src"]);
  explorer.tree.cursor = "src";
  key(explorer, cx, "d");
  await until(() => calls.openOverlay.length === 1, "the confirm dialog");
  const spec = calls.openOverlay[0];
  assert.equal(spec.mod, "confirm");
  assert.equal(spec.kind, "dialog");
  assert.match(spec.props.title, /Delete “src” for good\?/, "no Trash here, so the dialog says so");
  assert.deepEqual(spec.props.command, { name: "herdr-explorer.delete-confirmed" });

  pushCommand("delete-confirmed");
  await until(() => !existsSync(join(root, "src")), "src deleted");
  await until(() => explorer.tree.cursor === "README.md", "the cursor on the next row");
  assert.ok(!explorer.tree.open.has("src"));
  // The cursor moves before the folder has been listed again.
  await until(() => !explorer.tree.rows().some(r => r.path.startsWith("src")), "the row gone");
});

test("d then any key in the explorer: the dialog was dismissed, a late answer deletes nothing", async () => {
  const { explorer, cx, root } = await seeded();
  explorer.tree.cursor = "README.md";
  key(explorer, cx, "d");
  await until(() => explorer.editRow.pendingDelete, "the pending delete");
  key(explorer, cx, "j");
  await explorer.editRow.deleteConfirmed(cx);
  assert.ok(existsSync(join(root, "README.md")));
});

test("the dialog names the Trash when the machine has one", async () => {
  const { explorer, cx } = await seeded();
  probe("gio", "box");
  explorer.place.on = "box";
  explorer.tree.cursor = "README.md";
  key(explorer, cx, "d");
  await until(() => calls.openOverlay.length === 1, "the confirm dialog");
  assert.match(calls.openOverlay[0].props.title, /Move “README.md” to the Trash\?/);
});

test("R refreshes; r renames instead", async () => {
  const { explorer, cx } = await seeded();
  explorer.tree.cursor = "README.md";
  key(explorer, cx, "shift-r", "R");
  assert.ok(explorer.tree.loading, "shift-r starts a refresh");
  assert.equal(explorer.editRow.edit, null);
});
