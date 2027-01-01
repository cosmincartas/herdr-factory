// What the files of the agent split promise, kept by a test:
//   1. Outside the agent's own files, nothing shipped in bridge/ knows the protocol of the adapter (criterion 2): no method
//      name, no JSON-RPC framing, no _meta, not the adapter's package. The search takes every source file below bridge/,
//      also a new or nested one, but node_modules and .packages, and but the files that are the adapter's side.
//   2. shared/acp/contract.ts has exactly the kinds of message that the recording (wire.golden.json) has, per direction, with their field
//      names: a field the bridge or the view sends is written down, and nothing is written down that is never sent.
//   3. The contract and agent.ts are imported for their types only. (That a file has the names imported from it is the type
//      check's work.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "rolldown/utils";
import { AGENT_METHODS, makeWorld, until } from "./world.mjs";

const MOD = join(dirname(fileURLToPath(import.meta.url)), "..");
const BRIDGE = join(MOD, "bridge");
const CONTRACT = join(MOD, "../../shared/acp/contract.ts");

// --- 1. the search ----------------------------------------------------------------------------------------------

// The adapter's side: the one implementation and the lookup that is part of it, and the files that name the dependency.
const ADAPTER_SIDE = ["acp-agent.ts", "commands.ts", "package.json", "package-lock.json"];
// The SDK's side: the other implementation and its pure parts.
const SDK_SIDE = /^sdk-[a-z]+\.ts$/;
// Who may name the SDK's package.
const NAMES_SDK = ["commands.ts", "sdk-agent.ts", "package.json", "package-lock.json"];
// What only the adapter's protocol has. The bare word ACP is not here: the pane shows "Claude ACP" to people.
const METHOD = ["a method of the adapter", /\b(?:session|elicitation|terminal)\/[a-z_]+|\bfs\/(?:read|write)_text_file|\$\/cancel_request/];
const INITIALIZE = ["the adapter's initialize", /\binitialize\b/]; // also a value of the SDK's options
const EXTENSION = ["an extension of the protocol", /_claude\//];
const RPC = ["JSON-RPC framing", /jsonrpc|JSON-RPC|-32601|\bnextId\b|"2\.0"/];
// The field, not the stored messages' `is_meta`.
const META = ["_meta", /(?<![a-z])_meta/];
const PACKAGE = ["the adapter's package", /claude-agent-acp|agentclientprotocol/];
const PROTOCOL = [METHOD, INITIALIZE, EXTENSION, RPC, META, PACKAGE];
/**
 * What the file must not say. The view reads two fields in _meta, and their writers may name it: the option of a
 * question's choice (sdk-questions.ts) and the subagent of a call (sdk-messages.ts).
 */
const banned = (name) => !SDK_SIDE.test(name) ? PROTOCOL : name === "sdk-questions.ts" ? [METHOD, RPC, PACKAGE]
  : name === "sdk-messages.ts" ? [METHOD, EXTENSION, RPC, PACKAGE] : [METHOD, EXTENSION, RPC, META, PACKAGE];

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
const shipped = async () => Promise.all((await sources()).map(async (path) => ({ name: relative(BRIDGE, path), text: await readFile(path, "utf8") })));

test("outside the adapter's side, no file of bridge/ names the adapter's protocol", async () => {
  const all = await shipped();
  const names = all.map((f) => f.name);
  // The search must see the files it is for.
  for (const f of ["bridge.ts", "agent.ts", "agent-choice.ts", "acp-agent.ts", "commands.ts", "command-kinds.ts", "claude-cli.ts", "packages-hold.ts", "relay.ts", "terminal.ts", "packages.sh", "package.json"]) assert.ok(names.includes(f), f + " is not found by the search");
  const found = [];
  for (const { name, text } of all) {
    if (ADAPTER_SIDE.includes(name)) continue;
    text.split("\n").forEach((line, i) => { for (const [what, re] of banned(name)) if (re.test(line)) found.push(name + ":" + (i + 1) + " " + what + ": " + line.trim()); });
  }
  assert.deepEqual(found, []);
});

test("the search finds what it looks for in the adapter's own file", async () => {
  const text = await readFile(join(BRIDGE, "acp-agent.ts"), "utf8");
  for (const [what, re] of PROTOCOL) assert.ok(re.test(text), "the words for " + what + " are not in acp-agent.ts: the search would find nothing anywhere");
});

test("the SDK's package is named by the SDK agent, the lookup of commands and the manifests only", async () => {
  assert.deepEqual((await shipped()).filter((f) => /claude-agent-sdk/.test(f.text) && !NAMES_SDK.includes(f.name)).map((f) => f.name), []);
});

/** The code of a file, without its comments. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
/** What a file imports: the names between quotes of import … from, import "…", import("…") and require("…"). */
const imports = (text) => [...code(text).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);
// No Node, no package: only each other, and for their types the interface and the contract.
const PURE = /^(sdk-(options|turns|messages|history|model-match|tools|permissions|questions|session|failures)|command-kinds)\.ts$/;
const TYPES_OF_PURE = ["./agent.ts", "../../../shared/acp/contract.ts"];
/** What `import type … from` names: erased, but a dependency all the same. */
const typeImports = (text) => [...code(text).matchAll(/\bimport\s+type\b[^;]*?\bfrom\s*["']([^"']+)["']/g)].map((m) => m[1]);

test("neither agent's side imports the other, and the pure files import only each other", async () => {
  const all = (await shipped()).filter((f) => f.name.endsWith(".ts"));
  for (const { name, text } of all) {
    const found = imports(text);
    if (SDK_SIDE.test(name)) assert.deepEqual(found.filter((x) => /(acp-agent|commands)\.ts$/.test(x)), [], name);
    if (ADAPTER_SIDE.includes(name)) assert.deepEqual(found.filter((x) => /\/sdk-[a-z]+\.ts$/.test(x)), [], name);
    if (PURE.test(name)) {
      // Each import of a type takes one of the names out; what is left is imported for values too.
      const values = [...found];
      for (const x of typeImports(text)) values.splice(values.indexOf(x), 1);
      assert.deepEqual(values.filter((x) => !(x.startsWith("./") && PURE.test(x.slice(2)))), [], name);
      assert.deepEqual(typeImports(text).filter((x) => !TYPES_OF_PURE.includes(x) && !(x.startsWith("./") && PURE.test(x.slice(2)))), [], name);
    }
  }
});

test("bridge.ts names the two agents in the one line that loads the chosen one", async () => {
  const lines = code(await readFile(join(BRIDGE, "bridge.ts"), "utf8")).split("\n").filter((l) => /(acp|sdk)-agent\.ts/.test(l));
  assert.deepEqual(lines.map((l) => l.trim()), ['const load = () => (choice.kind === "sdk" ? import("./sdk-agent.ts") : import("./acp-agent.ts"));']);
});

test("the adapter's agent has the methods of agent.ts", async (t) => {
  const driver = 'import { createAgent } from "./acp-agent.ts";\nconst a = createAgent({ cwd: process.cwd(), emit() {}, log() {}, stderr() {} });\nprocess.stdout.write(JSON.stringify(Object.keys(a)) + "\\n");\na.close();\n';
  const w = await makeWorld({ replace: { "bridge.ts": { text: driver } }, noInfo: true });
  t.after(() => w.stop());
  const keys = await until(() => w.stdout.endsWith("\n") && JSON.parse(w.stdout), "list of the methods");
  assert.deepEqual(keys.sort(), [...AGENT_METHODS].sort());
});

// --- 2. the contract and the recording --------------------------------------------------------------------------

/** { Name: { union: [names] } | { props: { name: { optional, kind } } } } of the exported types of the contract. */
function typedefs(text) {
  const out = {};
  for (const node of parseSync("contract.ts", text).program.body) {
    const alias = node.type === "ExportNamedDeclaration" ? node.declaration : null;
    if (alias?.type !== "TSTypeAliasDeclaration") continue;
    const type = alias.typeAnnotation, def = (out[alias.id.name] = { props: {} });
    if (type.type === "TSUnionType") def.union = type.types.map((t) => t.typeName?.name);
    if (type.type !== "TSTypeLiteral") continue;
    for (const m of type.members) def.props[m.key.name ?? m.key.value] = { optional: Boolean(m.optional), kind: m.typeAnnotation.typeAnnotation.literal?.value };
  }
  return out;
}
/** The kinds of a union of messages, by their typedefs: { kind: { name, props } }. */
function kindsOf(defs, union) {
  const kinds = {};
  for (const name of defs[union].union) {
    const def = defs[name];
    assert.ok(def, name + " of " + union + " has no type");
    const kind = def.props.t?.kind;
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
  test("contract.ts has the kinds " + direction + " the view that the recording has, with their fields", async () => {
    const defs = typedefs(await readFile(CONTRACT, "utf8"));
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

test("every message of the recording is a kind of its direction in contract.ts, once (no kind in both)", async () => {
  const defs = typedefs(await readFile(CONTRACT, "utf8"));
  const to = Object.keys(kindsOf(defs, "ToView")), from = Object.keys(kindsOf(defs, "FromView"));
  assert.deepEqual(to.filter((k) => from.includes(k)), []);
});

// --- 3. the types alone -----------------------------------------------------------------------------------------

test("the contract and agent.ts are imported for their types only", async () => {
  const view = ["main.ts", "link.ts", "logic", "data", "views"].map((f) => join(MOD, f));
  const files = (await Promise.all(view.map(async (path) => (path.endsWith(".ts") ? [path] : sources(path))))).flat();
  files.push(...(await sources()).filter((p) => p.endsWith(".ts")));
  let n = 0;
  for (const path of files) {
    const text = code(await readFile(path, "utf8"));
    const named = (x) => x.endsWith("/contract.ts") || x === "./agent.ts";
    const all = imports(text).filter(named);
    assert.deepEqual(typeImports(text).filter(named), all, relative(MOD, path));
    n += all.length;
  }
  assert.ok(n >= 27, "the imports are found: " + n);
});
