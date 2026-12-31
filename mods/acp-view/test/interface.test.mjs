// What the files of the agent split promise, kept by a test:
//   1. Outside the agent's own files, nothing shipped in bridge/ knows the protocol of the adapter (criterion 2): no method
//      name, no JSON-RPC framing, no _meta, not the adapter's package. The search takes every source file below bridge/,
//      also a new or nested one, but node_modules and .packages, and but the files that are the adapter's side.
//   2. contract.js has exactly the kinds of message that the recording (wire.golden.json) has, per direction, with their field
//      names: a field the bridge or the view sends is written down, and nothing is written down that is never sent.
//   3. The types that the files name in each other (import("./agent.mjs").Agent, …) are there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MOD = join(dirname(fileURLToPath(import.meta.url)), "..");
const BRIDGE = join(MOD, "bridge");

// --- 1. the search ----------------------------------------------------------------------------------------------

// The adapter's side: the one implementation and the lookup that is part of it, and the files that name the dependency.
const ADAPTER_SIDE = ["acp-agent.mjs", "commands.mjs", "package.json", "package-lock.json"];
// What only the adapter's protocol has. The bare word ACP is not here: the pane shows "Claude ACP" to people.
const PROTOCOL = [
  ["a method of the adapter", /\b(?:session|elicitation|terminal)\/[a-z_]+|\bfs\/(?:read|write)_text_file|\binitialize\b|\$\/cancel_request|_claude\//],
  ["JSON-RPC framing", /jsonrpc|JSON-RPC|-32601|\bnextId\b|"2\.0"/],
  ["_meta", /_meta/],
  ["the adapter's package", /claude-agent-acp|agentclientprotocol/],
];

async function sources(dir = BRIDGE) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".packages" || e.name.startsWith(".")) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await sources(path)));
    else out.push(path);
  }
  return out;
}

test("outside the adapter's side, no file of bridge/ names the adapter's protocol", async () => {
  const all = await sources();
  const names = all.map((p) => relative(BRIDGE, p));
  // The search must see the files it is for.
  for (const f of ["bridge.mjs", "agent.mjs", "acp-agent.mjs", "commands.mjs", "relay.mjs", "terminal.mjs", "packages.sh", "package.json"]) assert.ok(names.includes(f), f + " is not found by the search");
  const found = [];
  for (const path of all) {
    const name = relative(BRIDGE, path);
    if (ADAPTER_SIDE.includes(name)) continue;
    const text = await readFile(path, "utf8");
    text.split("\n").forEach((line, i) => { for (const [what, re] of PROTOCOL) if (re.test(line)) found.push(name + ":" + (i + 1) + " " + what + ": " + line.trim()); });
  }
  assert.deepEqual(found, []);
});

test("the search finds what it looks for in the adapter's own file", async () => {
  const text = await readFile(join(BRIDGE, "acp-agent.mjs"), "utf8");
  for (const [what, re] of PROTOCOL) assert.ok(re.test(text), "the words for " + what + " are not in acp-agent.mjs: the search would find nothing anywhere");
});

// --- 2. the contract and the recording --------------------------------------------------------------------------

/** The text of the JSDoc blocks of a file, each as one string without the leading stars. */
const blocks = (text) => [...text.matchAll(/\/\*\*([\s\S]*?)\*\//g)].map((m) => m[1].split("\n").map((l) => l.replace(/^\s*\* ?/, "")).join("\n"));
/** The text of the braces that open at i (a type), and the index after them. */
function braces(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return [s.slice(i + 1, j), j + 1];
  }
  throw new Error("unbalanced braces in " + s.slice(i, i + 80));
}
/** { Name: { union?: [names], props: { name: optional } } } of the typedefs of a file. */
function typedefs(text) {
  const out = {};
  for (const block of blocks(text)) {
    // A block can hold several typedefs: each runs to the next one.
    for (const b of block.split(/(?=@typedef)/).filter((s) => s.startsWith("@typedef"))) {
      const [type, next] = braces(b, b.indexOf("{"));
      const name = /^\s*(\w+)/.exec(b.slice(next))[1];
      const def = (out[name] = { type: type.trim(), props: {} });
      for (const m of b.matchAll(/@property\s+\{/g)) {
        const [ptype, after] = braces(b, m.index + m[0].length - 1);
        const p = /^\s*(\[)?(\w+)/.exec(b.slice(after));
        def.props[p[2]] = { optional: Boolean(p[1]), type: ptype };
      }
    }
  }
  return out;
}
/** The kinds of a union of messages, by their typedefs: { kind: { name, props } }. */
function kindsOf(defs, union) {
  const kinds = {};
  for (const name of defs[union].type.split("|").map((s) => s.trim())) {
    const def = defs[name];
    assert.ok(def, name + " of " + union + " has no typedef");
    const kind = /^"(\w+)"$/.exec(def.props.t?.type ?? "")?.[1];
    assert.ok(kind, name + " has no t");
    assert.ok(!kinds[kind], "two types for " + kind);
    kinds[kind] = { name, props: def.props };
  }
  return kinds;
}

const golden = JSON.parse(await readFile(join(MOD, "test/wire.golden.json"), "utf8"));
/** What the recording has: { kind: [key lists] }, for what the view got and for what it sent. */
function recorded() {
  const to = {}, from = {};
  const add = (map, m) => {
    if (typeof m === "string") m = JSON.parse(m);
    (map[m.t] ??= []).push(Object.keys(m));
    if (m.t === "hello") for (const h of m.history) add(map, h);
  };
  for (const f of Object.values(golden)) {
    for (const frames of Object.values(f.views)) frames.forEach((m) => add(to, m));
    for (const sent of Object.values(f.sent ?? {})) sent.forEach((m) => add(from, m));
  }
  return { to, from };
}

for (const [direction, union, count] of [["to", "ToView", 17], ["from", "FromView", 9]]) {
  test("contract.js has the kinds " + direction + " the view that the recording has, with their fields", async () => {
    const defs = typedefs(await readFile(join(MOD, "contract.js"), "utf8"));
    const kinds = kindsOf(defs, union);
    const seen = recorded()[direction];
    assert.equal(Object.keys(kinds).length, count);
    assert.deepEqual(Object.keys(kinds).sort(), Object.keys(seen).sort());
    for (const [kind, { name, props }] of Object.entries(kinds)) {
      const written = Object.keys(props);
      const required = written.filter((k) => !props[k].optional);
      const sent = new Set(seen[kind].flat());
      assert.deepEqual([...sent].sort(), [...written].sort(), name + ": the fields written down are not the fields that are sent");
      for (const keys of seen[kind]) for (const k of required) assert.ok(keys.includes(k), name + " (" + kind + "): " + k + " is written as always there, and is not in " + keys.join(","));
      // Written as optional, it is missing from some message, or it is the relay's difference (seq of a notice).
      for (const k of written.filter((k) => props[k].optional)) assert.ok(kind === "notice" || seen[kind].some((keys) => !keys.includes(k)), name + ": " + k + " is optional, and is in every message");
    }
  });
}

test("every message of the recording is a kind of its direction in contract.js, once (no kind in both)", async () => {
  const defs = typedefs(await readFile(join(MOD, "contract.js"), "utf8"));
  const to = Object.keys(kindsOf(defs, "ToView")), from = Object.keys(kindsOf(defs, "FromView"));
  assert.deepEqual(to.filter((k) => from.includes(k)), []);
});

// --- 3. the names the files give each other -----------------------------------------------------------------------

test("each import(\"…\").Name in the contract, the interface and the bridge's files is a type that file has", async () => {
  const files = [join(MOD, "contract.js"), ...(await sources()).filter((p) => /\.mjs$/.test(p))];
  const defined = {};
  for (const path of files) defined[path] = new Set([...Object.keys(typedefs(await readFile(path, "utf8"))), ...[...(await readFile(path, "utf8")).matchAll(/@callback (\w+)/g)].map((m) => m[1])]);
  let n = 0;
  for (const path of files) {
    for (const m of (await readFile(path, "utf8")).matchAll(/import\("(\.[^"]+)"\)\.(\w+)/g)) {
      const target = join(dirname(path), m[1]);
      assert.ok(defined[target], relative(MOD, path) + " names " + m[1] + ", which is not a file of the contract or the bridge");
      assert.ok(defined[target].has(m[2]), relative(MOD, path) + " names " + m[2] + " of " + m[1] + ", which it does not have");
      n++;
    }
  }
  assert.ok(n >= 7, "the names are found: " + n);
});
