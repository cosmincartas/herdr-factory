// Markdown preview: the eye on .md rows, its click, and `p`, which open (or switch) the tab's
// md-preview pane.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { calls, reset, shared, state, useRealExec } from "herdr";
import { listFolder } from "../listing.js";
import Explorer from "../main.js";
import { isMarkdown } from "../preview.js";
import { createCx } from "./stubs/cx.mjs";
import { callsNamed, findElement, records, resetUi, setInputContext } from "./stubs/ui.mjs";

const TAB = "tab-1";

beforeEach(() => {
  reset();
  resetUi();
  localStorage.clear();
  useRealExec();
  state.focused = () => ({ space: "s1", tab: TAB, pane: "p1", terminal: "t1", cwd: null });
  state.panes = () => [{ pane: "p1", tab: TAB, terminal: "t1", program: { key: "zsh" } }];
});

async function seeded() {
  state.checking = () => true;
  const root = await mkdtemp(join(tmpdir(), "herdr-explorer-preview-"));
  await writeFile(join(root, "README.md"), "# hi");
  await writeFile(join(root, "main.js"), "x");
  const cx = setInputContext(createCx());
  const explorer = new Explorer();
  explorer.init(undefined, cx);
  explorer.root = root;
  explorer.gen = 1;
  explorer.entries.set("", await listFolder(root, null));
  explorer.invalidateRows();
  explorer.handle.focus();
  return { explorer, cx, root };
}

/** Renders the tree and builds every row; returns the list element. */
function renderRows(explorer, cx) {
  resetUi();
  explorer.render(cx);
  const list = findElement("v_virtual_list", id => id === "herdr-explorer-tree-rows");
  const [, count, , , build] = list.args;
  build({ start: 0, end: count });
  return list;
}

const splits = () => calls.run.filter(c => c.name === "pane.split");

test("isMarkdown: .md, .markdown and .mdx, in any case", () => {
  for (const n of ["a.md", "README.MD", "x.markdown", "doc.mdx"]) assert.ok(isMarkdown(n), n);
  for (const n of ["a.js", "md", "a.md.txt", "notes"]) assert.ok(!isMarkdown(n), n);
});

test("only Markdown rows have the eye", async () => {
  const { explorer, cx } = await seeded();
  renderRows(explorer, cx);
  const eyes = callsNamed("svg").filter(r => String(r.args[0]).endsWith("/eye.svg"));
  assert.equal(eyes.length, 1);
});

test("p on a Markdown row opens a preview pane to the right, with its tab and file", async () => {
  const { explorer, cx, root } = await seeded();
  explorer.cursor = "README.md";
  explorer.key({ keystroke: "p", key_char: "p", key: "p" }, cx);
  const [split] = splits();
  assert.equal(split.args.mod, "md-preview");
  assert.equal(split.args.direction, "right");
  assert.deepEqual(split.args.props, { tab: TAB, file: `${root}/README.md`, on: null });
  assert.equal(shared("md-preview.show")[TAB].file, `${root}/README.md`);
});

test("p on another file does nothing", async () => {
  const { explorer, cx } = await seeded();
  explorer.cursor = "main.js";
  explorer.key({ keystroke: "p", key_char: "p", key: "p" }, cx);
  assert.equal(splits().length, 0);
});

test("with a preview open in the tab, the request switches it instead of splitting", async () => {
  const { explorer, cx, root } = await seeded();
  state.panes = () => [
    { pane: "p1", tab: TAB, terminal: "t1", program: { key: "zsh" } },
    { pane: "p2", tab: TAB, terminal: null, mod: "md-preview" },
  ];
  explorer.cursor = "README.md";
  explorer.key({ keystroke: "p", key_char: "p", key: "p" }, cx);
  assert.equal(splits().length, 0);
  assert.equal(shared("md-preview.show")[TAB].file, `${root}/README.md`);
});

test("a click on a Markdown row's eye previews it; elsewhere on the row it opens in Helix", async () => {
  const { explorer, cx } = await seeded();
  const press = x => {
    const area = records.find(r => r.name === "on_mouse_down");
    area.args[1]({ bounds: { x: 0, y: 0, width: 300, height: 400 }, local_position: { x, y: 10 } }, cx);
  };
  const click = path => records.find(r => r.name === "on_item_click").args[0](path, cx);

  renderRows(explorer, cx);
  press(285); click("README.md");
  assert.equal(splits().length, 1, "the eye previews");

  renderRows(explorer, cx);
  press(100); click("README.md");
  assert.equal(splits().length, 1, "the name does not preview");

  renderRows(explorer, cx);
  press(285); click("main.js");
  assert.equal(splits().length, 1, "no eye on other files");
});
