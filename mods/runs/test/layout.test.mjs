// The layout file: Herdr keeps the last good version when it is wrong, so a mistake is easy to miss.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

const file = (path) => new URL("../../../" + path, import.meta.url);
const layout = JSON.parse(await readFile(file("layouts/herdr-factory.json"), "utf8"));
const SHIPPED = ["changes", "sheet-pane"]; // Herdr's own mods

const nodes = (n) => [n, ...(n.children ?? []).flatMap(nodes)];
const deep = (x) => (x && typeof x === "object" ? [x, ...Object.values(x).flatMap(deep)] : []);

test("layout: ids are unique", () => {
  const ids = nodes(layout).map((n) => n.id).filter(Boolean);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});

test("layout: every option changes nodes that exist, for choices that exist", () => {
  const ids = new Set(nodes(layout).map((n) => n.id));
  for (const [name, option] of Object.entries(layout.options)) {
    const values = option.choices?.map((c) => String(c.value));
    if (values) assert.ok(values.includes(String(option.default)), `${name}: its default is a choice`);
    for (const [value, set] of Object.entries(option.set ?? {})) {
      assert.ok(!values || values.includes(value), `${name}: ${value} is a choice`);
      for (const id of Object.keys(set)) assert.ok(ids.has(id), `${name}=${value} changes "${id}"`);
    }
  }
});

test("layout: the blocks that only the tab row shows start hidden, and the band lies above the panel", () => {
  const byId = (id) => nodes(layout).find((n) => n.id === id);
  assert.deepEqual([byId("run-strip").hidden, byId("panel-hand").hidden], [true, true]);
  assert.deepEqual(byId("panel").children.map((n) => n.id), ["panel-hand", "panel-body"]);
  assert.deepEqual(byId("panel-hand").content, { mod: "runs", props: { part: "hand" } });
});

test("layout: every mod it names exists, and a stack starts on one of its children", () => {
  const mods = [...deep(layout).map((x) => x.mod).filter((m) => typeof m === "string"), ...layout.link_handlers];
  assert.ok(mods.includes("runs"));
  for (const m of mods) assert.ok(SHIPPED.includes(m) || existsSync(file(`mods/${m}/mod.json`)), `${m} is a mod`);
  for (const n of nodes(layout)) if (n.type === "stack") assert.ok(n.children.some((c) => c.id === n.active), n.id);
});
