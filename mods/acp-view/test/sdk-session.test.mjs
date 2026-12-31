// The modes, options and commands, against what the real adapter answered on a machine (claude 2.1.358) and its
// session-*.js files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_UNAVAILABLE_NOTICE, availableModes, commands, configOptions, currentEffort, currentModel, customAgents, effortAfterSwitch, effortOption, fastMode, fastModeChange, flagSettings, modeForModel, modelRows, rewritePrompt, ultracodeState } from "../bridge/sdk-session.mjs";

const LEVELS = ["low", "medium", "high", "xhigh", "max"];
const MODELS = [
  { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)", description: "Opus 5.6 with 1M context", supportsEffort: true, supportedEffortLevels: LEVELS, supportsAutoMode: true },
  { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus", description: "For complex work", supportsEffort: true, supportedEffortLevels: LEVELS, supportsAutoMode: true },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku", description: "Fastest" },
];
const modes = { currentModeId: "auto", availableModes: availableModes({ allowAuto: true, allowBypass: true }) };
const state = (more) => ({ models: MODELS, model: "opus", effort: "high", modes, ultracode: { enabled: false, available: true, workflows: true }, ...more });

test("the modes, with their names, in the adapter's order", () => {
  assert.deepEqual(modes.availableModes.map((m) => [m.id, m.name, m.description]), [
    ["default", "Manual", "Always ask before making changes"],
    ["acceptEdits", "Accept edits", "Automatically accept all file edits"],
    ["plan", "Plan", "Create a plan before making changes"],
    ["auto", "Auto", "Claude handles permission decisions"],
    ["bypassPermissions", "Bypass permissions", "Accepts all permissions"],
  ]);
  assert.deepEqual(availableModes({ allowAuto: false, allowBypass: false }).map((m) => m.id), ["default", "acceptEdits", "plan"]);
  assert.equal(modeForModel("auto", MODELS[2]), "acceptEdits");
  assert.equal(modeForModel("auto", MODELS[1]), "auto");
  assert.equal(modeForModel("plan", MODELS[2]), "plan");
  assert.match(AUTO_UNAVAILABLE_NOTICE.description, /^The selected model does not support Auto mode/);
});

test("the options of a session: model, effort, ultracode, mode, with the live ids and values", () => {
  const options = configOptions(state());
  assert.deepEqual(options.map((o) => [o.id, o.name, o.category, o.type, o.currentValue]), [
    ["model", "Model", "model", "select", "opus"],
    ["effort", "Effort", "thought_level", "select", "high"],
    ["ultracode", "Ultracode", "model_config", "select", "off"],
    ["mode", "Mode", "mode", "select", "auto"],
  ]);
  assert.deepEqual(options[0].options.map((o) => [o.value, o.name, o.description]), [
    ["default", "Default (recommended)", "Opus 5.6"],
    ["opus", "Opus 5.6", "For complex work"],
    ["haiku", "Haiku 5.5", "Fastest"],
  ]);
  assert.deepEqual(options[1].options.map((o) => [o.value, o.name]), [["default", "Default"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Xhigh"], ["max", "Max"]]);
  assert.equal(options[1].description, "Available effort levels for this model");
  assert.equal(options[2].description, "Dynamic workflows on every task, at any effort level");
  assert.deepEqual(options[2].options, [{ value: "on", name: "On" }, { value: "off", name: "Off" }]);
  assert.equal(options[3].options.length, 5);
});

test("options follow the model: no effort, ultracode or fast where it has none", () => {
  assert.deepEqual(configOptions(state({ model: "haiku", ultracode: { enabled: true, workflows: true } })).map((o) => o.id), ["model", "mode"]);
  assert.deepEqual(configOptions(state({ ultracode: { enabled: false, workflows: false } })).map((o) => o.id), ["model", "effort", "mode"]);
  assert.equal(effortOption(MODELS[2], "high"), undefined);
  assert.equal(effortOption(MODELS[1], "bogus").currentValue, "default");
  const fast = [{ ...MODELS[1], supportsFastMode: true }];
  const option = configOptions(state({ models: fast, fast: fastMode("off", "free") })).find((o) => o.id === "fast");
  assert.deepEqual(option, {
    id: "fast", name: "Fast mode", description: "Faster responses on supported models — not available on the free plan", category: "speed", type: "select",
    currentValue: "off", options: [{ value: "off", name: "Off" }, { value: "on", name: "On" }],
  });
  assert.equal(configOptions(state({ models: fast, fast: fastMode("off", "sdk_opt_in_required") })).find((o) => o.id === "fast").description, "Faster responses on supported models");
  assert.deepEqual(configOptions(state({ models: fast })).map((o) => o.id), ["model", "effort", "fast", "ultracode", "mode"]);
});

test("a model that is not listed gets a row; no models, no model option", () => {
  assert.deepEqual(modelRows(MODELS, "claude-x").options.at(-1), { value: "claude-x", name: "claude-x" });
  assert.equal(modelRows([], "default"), undefined);
});

test("the row in use: a setting's alias or full id, else the default row when it runs that model", () => {
  const applied = "claude-opus-5-6";
  assert.equal(currentModel(MODELS, { settings: { model: "opus" }, applied }), "opus");
  assert.equal(currentModel(MODELS, { settings: { model: "claude-haiku-5-5" }, applied: "claude-haiku-5-5" }), "haiku");
  assert.equal(currentModel(MODELS, { applied }), "default");
  assert.equal(currentModel(MODELS, {}), "default");
  assert.equal(currentModel(MODELS, { applied: "claude-haiku-5-5" }), "haiku");
  assert.equal(currentModel(MODELS, { settings: { model: "opus" }, env: { ANTHROPIC_MODEL: "haiku" } }), "haiku");
  assert.equal(currentModel(MODELS, { settings: { env: { ANTHROPIC_MODEL: "opus" } }, env: { ANTHROPIC_MODEL: "haiku" } }), "opus");
});

test("effort: default unless a setting or a pin names a level, then what is in effect", () => {
  const model = MODELS[1];
  assert.equal(currentEffort({ model, settings: {}, applied: "high" }), "default");
  assert.equal(currentEffort({ model, settings: { effortLevel: "low" }, applied: "high" }), "high");
  assert.equal(currentEffort({ model, settings: { effortLevel: "low" } }), "low");
  assert.equal(currentEffort({ model, settings: { effortLevel: "low", modelSettings: { "claude-opus-5-6": { effortLevel: "max" } } } }), "max");
  assert.equal(currentEffort({ model, settings: {}, pinned: "xhigh" }), "xhigh");
  assert.equal(currentEffort({ model: MODELS[2], settings: { effortLevel: "low" } }), "default");
  assert.deepEqual(effortAfterSwitch({ pinned: "max", model }), { pinned: "max", flags: null });
  assert.deepEqual(effortAfterSwitch({ pinned: "max", model: MODELS[2] }), { pinned: undefined, flags: { effortLevel: null } });
  assert.deepEqual(effortAfterSwitch({ pinned: undefined, model: MODELS[2] }), { pinned: undefined, flags: null });
});

test("ultracode at the start: what Claude reports, else the setting", () => {
  // The live report.
  assert.deepEqual(ultracodeState({ ultracode: false, ultracodeAvailable: true }, {}, MODELS[1]), { enabled: false, available: true, workflows: true });
  assert.equal(ultracodeState({}, { ultracode: true }, MODELS[1]).enabled, true);
  assert.equal(ultracodeState({ ultracodeRequested: false }, { ultracode: true }, MODELS[1]).enabled, false);
  assert.equal(ultracodeState({ ultracodeAvailable: false }, {}, MODELS[1]).workflows, false);
  assert.equal(ultracodeState({ ultracodeAvailable: false }, {}, MODELS[2]).workflows, undefined);
});

test("flag settings of each option; an unknown id or value is refused", () => {
  assert.deepEqual(flagSettings("effort", "low", state()), [{ effortLevel: "low" }]);
  assert.deepEqual(flagSettings("effort", "default", state({ ultracode: { enabled: true, available: true } })), [{ effortLevel: null, ultracode: true }]);
  assert.deepEqual(flagSettings("ultracode", "on", state()), [{ ultracode: true }]);
  const fast = state({ models: [{ ...MODELS[1], supportsFastMode: true }] });
  assert.deepEqual(flagSettings("fast", "on", fast), [{ fastMode: false }, { fastMode: true }]);
  assert.deepEqual(flagSettings("fast", "off", fast), [{ fastMode: false }]);
  const agents = state({ agents: [{ name: "reviewer", description: "Reviews" }] });
  assert.deepEqual(flagSettings("agent", "reviewer", agents), [{ agent: "reviewer" }]);
  assert.deepEqual(flagSettings("agent", "default", agents), [{ agent: null }]);
  assert.deepEqual(flagSettings("model", "haiku", state()), []);
  assert.deepEqual(flagSettings("mode", "plan", state()), []);
  assert.throws(() => flagSettings("fast", "on", state()), /Unknown config option/);
  assert.throws(() => flagSettings("nope", "x", state()), /Unknown config option/);
  assert.throws(() => flagSettings("model", "gpt", state()), /Invalid value/);
  assert.throws(() => flagSettings("effort", true, state()), /Invalid value/);
  assert.throws(() => flagSettings("mode", "dontAsk", state()), /Invalid value/);
});

test("the agent option only for agents of the person's own", () => {
  assert.deepEqual(customAgents([{ name: "Explore" }, { name: "general-purpose" }, { name: "default" }, { name: "mine" }]), [{ name: "mine" }]);
  assert.equal(configOptions(state({ agents: [] })).at(-1).id, "mode");
  assert.equal(configOptions(state({ agents: [{ name: "mine" }] })).at(-1).currentValue, "default");
});

test("a fast mode that Claude turns off says why", () => {
  assert.deepEqual(fastMode("on"), { enabled: true, disabledReason: undefined });
  assert.equal(fastModeChange(fastMode("on"), "cooldown"), undefined);
  assert.equal(fastModeChange(fastMode("off"), "off"), undefined);
  assert.equal(fastModeChange(fastMode("on"), "off", "network_error").notice.description, "Eligibility could not be verified (network error).");
  assert.equal(fastModeChange(fastMode("on"), "off").notice, undefined);
});

test("commands: hidden ones, terminal ones and mcp left out, MCP prompts renamed, with kinds", () => {
  const list = [
    { name: "compact", description: "Compact", argumentHint: "<instructions>", builtin: true },
    { name: "clear", description: "", argumentHint: "", builtin: true },
    { name: "doctor", description: "", argumentHint: "", builtin: true },
    { name: "mcp", description: "", argumentHint: "", builtin: true },
    { name: "config", description: "", argumentHint: "", builtin: true },
    { name: "deploy", description: "Mine", argumentHint: ["env", "tag"] },
    { name: "fast", description: "Mine too", argumentHint: "" },
    { name: "srv:hello (MCP)", description: "Hello", argumentHint: "" },
    { name: "my command", description: "", argumentHint: "" },
    { name: "deploy", description: "Again", argumentHint: "" },
  ];
  assert.deepEqual(commands(list, ["config"]), [
    { name: "compact", description: "Compact", input: { hint: "<instructions>" }, kind: "claude" },
    { name: "deploy", description: "Mine", input: { hint: "env tag" }, kind: "skill" },
    { name: "fast", description: "Mine too", input: null, kind: "skill" },
    { name: "mcp:srv:hello", description: "Hello", input: null, kind: "mcp" },
  ]);
});

test("an MCP prompt typed with the pane's name goes to Claude with its own", () => {
  assert.equal(rewritePrompt("/mcp:srv:hello a\nb"), "/srv:hello (MCP) a\nb");
  assert.equal(rewritePrompt("/mcp:srv:hello"), "/srv:hello (MCP)");
  assert.equal(rewritePrompt("say /mcp:srv:hello"), "say /mcp:srv:hello");
});
