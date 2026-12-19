// node --test mods/subagents/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Herdr loads these as modules without a package.json; import them the same way.
const url = async (name, swap = (s) => s) =>
  "data:text/javascript," + encodeURIComponent(swap(await readFile(new URL("../" + name, import.meta.url), "utf8")));
const commandUrl = await url("command.js");
const { editCommand, parseCommand, words } = await import(commandUrl);
const { nameError, parseTemplate, writeTemplate } = await import(await url("template.js", (s) => s.replace('"./command.js"', () => JSON.stringify(commandUrl))));
const { codexModels, loadModels, matching, piModels } = await import(await url("models.js"));

const CODEX = 'codex --no-daemon -m gpt-6.2-sol -c model_reasoning_effort="xhigh"';

test("words: quotes and escapes", () => {
  assert.deepEqual(words(`a "b c" 'd "e"' f\\ g ""`), ["a", "b c", 'd "e"', "f g", ""]);
  assert.deepEqual(words("  "), []);
});

test("parseCommand", () => {
  assert.deepEqual(parseCommand("claude --model claude-opus-5-5 --effort high"), { program: "claude", model: "claude-opus-5-5", effort: "high" });
  assert.deepEqual(parseCommand("pi --model openai/gpt-6.2-astra --thinking high"), { program: "pi", model: "openai/gpt-6.2-astra", effort: "high" });
  assert.deepEqual(parseCommand(CODEX), { program: "codex", model: "gpt-6.2-sol", effort: "xhigh" });
  assert.deepEqual(parseCommand(`codex -c 'model="gpt-6.2-sol"'`), { program: "codex", model: "gpt-6.2-sol", effort: null });
  assert.deepEqual(parseCommand("env FOO=1 /usr/bin/claude --model=opus"), { program: "claude", model: "opus", effort: null });
  assert.deepEqual(parseCommand("claude --model"), { program: "claude", model: null, effort: null });
  assert.deepEqual(parseCommand(undefined), { program: "", model: null, effort: null });
});

test("editCommand: same harness changes only what differs", () => {
  assert.equal(editCommand(CODEX, { harness: "codex", model: "gpt-6.2-sol", effort: "xhigh" }), CODEX);
  assert.equal(editCommand(CODEX, { harness: "codex", model: "gpt-6.3-astra", effort: "max" }), 'codex --no-daemon -m gpt-6.3-astra -c model_reasoning_effort="max"');
  assert.equal(editCommand(CODEX, { harness: "codex", model: "", effort: null }), "codex --no-daemon");
  assert.equal(editCommand("FOO='a b' claude --model=opus  --add-dir '/x y'", { harness: "claude", model: "fable", effort: "low" }), "FOO='a b' claude --model=fable --add-dir '/x y' --effort low");
});

test("editCommand: another harness starts from its own command", () => {
  assert.equal(editCommand("claude --model opus --add-dir /x", { harness: "codex", model: "gpt-6.2-sol", effort: "high" }), 'codex --no-daemon -m gpt-6.2-sol -c model_reasoning_effort="high"');
  assert.equal(editCommand(CODEX, { harness: "pi", model: "openai/gpt-5.4", effort: "off" }), "pi --model openai/gpt-5.4 --thinking off");
  assert.equal(editCommand(CODEX, { harness: "claude", model: "", effort: null }), "claude");
});

test("editCommand: odd model names are quoted and read back", () => {
  for (const harness of ["claude", "codex", "pi"]) for (const model of ["opus[1m]", "a b", "it's", "x;rm"]) {
    assert.equal(parseCommand(editCommand(harness, { harness, model, effort: "high" })).model, model);
    assert.equal(parseCommand(editCommand(harness, { harness, model, effort: "high" })).effort, "high");
  }
  assert.equal(parseCommand(editCommand('codex -c model="a"', { harness: "codex", model: "b c", effort: null })).model, "b c");
});

const FILE = "---\nname: a\ndescription: Uses: a # b\ncommand: claude\nsubmit: enter\n---\n\nYou are A.\n\n---\nmore\n";

test("writeTemplate: edits keys, keeps the rest", () => {
  assert.equal(writeTemplate(FILE, {}), FILE);
  assert.equal(writeTemplate(FILE, { command: "pi $& x", description: "new\n line" }), FILE.replace("claude", () => "pi $& x").replace("Uses: a # b", "new line"));
  assert.equal(writeTemplate(FILE, {}, "B.  \n\n"), FILE.slice(0, FILE.indexOf("You")) + "B.\n");
  assert.equal(writeTemplate("---\nname: a\n---\n", { command: "pi" }, "Hi"), "---\nname: a\ncommand: pi\n---\n\nHi\n");
});

test("writeTemplate: a new file", () => {
  assert.equal(writeTemplate(null, { name: "n", description: "d", command: "claude" }, "Body"), "---\nname: n\ndescription: d\ncommand: claude\n---\n\nBody\n");
  assert.equal(writeTemplate(null, { name: "n" }, ""), "---\nname: n\n---\n");
  assert.equal(parseTemplate("no header"), null);
});

test("nameError", () => {
  assert.equal(nameError("reviewer-2", ["reviewer"]), null);
  for (const bad of ["", "A", "a b", "../x", "-a", "a".repeat(33), "claude", "reviewer"]) assert.ok(nameError(bad, ["reviewer"]), bad);
});

test("models", async () => {
  assert.deepEqual(codexModels(JSON.stringify({ models: [
    { slug: "a", visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "ultra" }] },
    { slug: "b", visibility: "hide" },
  ] })), [{ id: "a", efforts: ["low", "ultra"] }]);
  const pi = piModels("provider   model   context  max-out\nopenai     gpt-5   400K     128K\n\n");
  assert.deepEqual(pi, [{ id: "openai/gpt-5" }]);
  assert.deepEqual(matching([{ id: "openai/gpt-5" }, { id: "x/kimi" }], "GPT open").map((m) => m.id), ["openai/gpt-5"]);
  const missing = { home: () => "/h", readTextFile: async () => null, exec: async () => { throw new Error("no pi"); } };
  assert.deepEqual(await loadModels("codex", missing), []);
  assert.deepEqual(await loadModels("pi", missing), []);
});
