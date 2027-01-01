// Markdown preview: the eye on .md rows, its click, and `p`, which open (or switch) the tab's
// md-preview pane.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { all, called, calls, constructed, host, lists } from "../../../shared/testing/fakes.ts";
import { clockCx } from "../../../shared/testing/clock.ts";
import { realExec, scriptedHost } from "../../../shared/testing/scripted.ts";

const { listFolder } = await import("../data/listing.ts");
const { default: Explorer } = await import("../main.ts");
const { isMarkdown } = await import("../data/preview.ts");

const TAB = "tab-1";

beforeEach(() => {
  scriptedHost();
  host.exec = realExec;
  host.focused = () => ({ space: "s1", tab: TAB, pane: "p1", terminal: "t1", cwd: null });
  host.panes = () => [{ pane: "p1", tab: TAB, terminal: "t1", program: { key: "zsh" } }];
});

async function seeded() {
  host.checking = () => true;
  const root = await mkdtemp(join(tmpdir(), "herdr-explorer-preview-"));
  await writeFile(join(root, "README.md"), "# hi");
  await writeFile(join(root, "main.js"), "x");
  const cx = host.inputCx = clockCx();
  const explorer = new Explorer();
  explorer.init(undefined, cx);
  explorer.place.root = root;
  explorer.place.gen = 1;
  explorer.tree.entries.set("", await listFolder(root, null));
  explorer.tree.invalidateRows();
  explorer.handle.focus();
  return { explorer, cx, root };
}

/** Renders the tree and builds every row; returns the tree, its list and the rows. */
function renderRows(explorer, cx) {
  const tree = explorer.render(cx);
  const list = lists(tree).find(l => l.fake.args[0] === "herdr-explorer-tree-rows");
  const [, count, , , build] = list.fake.args;
  return { tree, list, rows: build({ start: 0, end: count }) };
}

const splits = () => calls.run.filter(c => c.name === "pane.split");

test("isMarkdown: .md, .markdown and .mdx, in any case", () => {
  for (const n of ["a.md", "README.MD", "x.markdown", "doc.mdx"]) assert.ok(isMarkdown(n), n);
  for (const n of ["a.js", "md", "a.md.txt", "notes"]) assert.ok(!isMarkdown(n), n);
});

test("only Markdown rows have the eye", async () => {
  const { explorer, cx } = await seeded();
  let drawn;
  const built = constructed(() => { drawn = renderRows(explorer, cx); });
  const eye = el => el.fake.tag === "svg" && String(el.fake.args[0]).endsWith("/eye.svg");
  assert.equal(built.filter(eye).length, 1, "one eye is built");
  assert.equal([drawn.tree, ...drawn.rows].flatMap(all).filter(eye).length, 1, "and it is drawn");
});

test("p on a Markdown row opens a preview pane to the right, with its tab and file", async () => {
  const { explorer, cx, root } = await seeded();
  explorer.tree.cursor = "README.md";
  explorer.key({ keystroke: "p", key_char: "p", key: "p" }, cx);
  const [split] = splits();
  assert.equal(split.args.mod, "md-preview");
  assert.equal(split.args.direction, "right");
  assert.deepEqual(split.args.props, { tab: TAB, file: `${root}/README.md`, on: null });
  assert.equal(host.shared("md-preview.show")[TAB].file, `${root}/README.md`);
});

test("p on another file does nothing", async () => {
  const { explorer, cx } = await seeded();
  explorer.tree.cursor = "main.js";
  explorer.key({ keystroke: "p", key_char: "p", key: "p" }, cx);
  assert.equal(splits().length, 0);
});

test("with a preview open in the tab, the request switches it instead of splitting", async () => {
  const { explorer, cx, root } = await seeded();
  host.panes = () => [
    { pane: "p1", tab: TAB, terminal: "t1", program: { key: "zsh" } },
    { pane: "p2", tab: TAB, terminal: null, mod: "md-preview" },
  ];
  explorer.tree.cursor = "README.md";
  explorer.key({ keystroke: "p", key_char: "p", key: "p" }, cx);
  assert.equal(splits().length, 0);
  assert.equal(host.shared("md-preview.show")[TAB].file, `${root}/README.md`);
});

test("a click on a Markdown row's eye previews it; elsewhere on the row it opens in Helix", async () => {
  const { explorer, cx } = await seeded();
  let drawn;
  const press = x => {
    const area = all(drawn.tree).find(el => called(el, "on_mouse_down"));
    called(area, "on_mouse_down")[1]({ bounds: { x: 0, y: 0, width: 300, height: 400 }, local_position: { x, y: 10 } }, cx);
  };
  const click = path => called(drawn.list, "on_item_click")[0](path, cx);

  drawn = renderRows(explorer, cx);
  press(285); click("README.md");
  assert.equal(splits().length, 1, "the eye previews");

  drawn = renderRows(explorer, cx);
  press(100); click("README.md");
  assert.equal(splits().length, 1, "the name does not preview");

  drawn = renderRows(explorer, cx);
  press(285); click("main.js");
  assert.equal(splits().length, 1, "no eye on other files");
});
