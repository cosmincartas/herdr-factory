// node --test mods/acp-view/test/sdk-options.test.mjs
// The options the adapter passes (createSession of v1/acp-agent.js) and the mode it starts in (session-mode.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { queryOptions, startingMode, thinkingFromEnv, underPolicy } from "../bridge/sdk-options.ts";

const mode = (settings, host) => startingMode(settings, host).mode;
const set = (defaultMode, more = {}) => ({ permissions: { defaultMode, ...more } });

test("without a defaultMode a session starts in auto, unless auto is off", () => {
  assert.equal(mode({}), "auto");
  assert.equal(mode({ disableAutoMode: "disable" }), "default");
  assert.equal(mode({ permissions: { disableAutoMode: "disable" } }), "default");
});

test("defaultMode, in the spellings settings take", () => {
  for (const [from, to] of [["Manual", "default"], ["acceptedits", "acceptEdits"], ["plan", "plan"], ["bypass", "bypassPermissions"], ["dontAsk", "dontAsk"], ["nonsense", "default"], ["", "default"], [3, "default"]]) {
    assert.equal(mode(set(from)), to, String(from));
  }
});

test("bypass is off for root outside a sandbox and when the settings turn it off", () => {
  assert.deepEqual([mode(set("bypassPermissions"), { root: true }), startingMode({}, { root: true }).allowBypass], ["default", false]);
  assert.equal(mode(set("bypassPermissions"), { root: true, sandbox: true }), "bypassPermissions");
  assert.equal(mode(set("bypassPermissions", { disableBypassPermissionsMode: "disable" })), "default");
});

test("the settings with the managed policy decide again: they can take a mode away, and give back none", () => {
  const settings = set("bypassPermissions");
  const started = startingMode(settings);
  const under = underPolicy(started, settings, set("bypassPermissions", { disableBypassPermissionsMode: "disable" }));
  assert.deepEqual([under.mode, under.allowBypass], ["default", false]);
  assert.equal(underPolicy(started, settings, undefined), started);
  assert.equal(underPolicy(started, settings, { ...settings, model: "x" }), started);
  // A managed default that is gone: what is left counts.
  assert.equal(underPolicy(started, settings, set("default")).mode, "default");
  assert.equal(underPolicy(started, settings, {}).mode, "auto");
  const off = startingMode({ disableAutoMode: "disable" });
  assert.deepEqual([underPolicy(off, { disableAutoMode: "disable" }, {}).allowAuto, underPolicy(off, {}, {}).mode], [false, "default"]);
});

test("thinking from the environment", () => {
  assert.equal(thinkingFromEnv({}), undefined);
  assert.deepEqual(thinkingFromEnv({ MAX_THINKING_TOKENS: "0" }), { type: "disabled" });
  assert.deepEqual(thinkingFromEnv({ MAX_THINKING_TOKENS: "900", CLAUDE_CODE_THINKING_DISPLAY: "omitted" }), { type: "enabled", budgetTokens: 900, display: "omitted" });
  assert.deepEqual(thinkingFromEnv({ CLAUDE_CODE_THINKING_DISPLAY: "summarized" }), { type: "adaptive", display: "summarized" });
  assert.equal(thinkingFromEnv({ MAX_THINKING_TOKENS: "-1" }), undefined);
});

test("a session to resume is named as that, and has no new id", () => {
  assert.equal(queryOptions({ env: {}, sessionId: "s" }).sessionId, "s");
  const resumed = queryOptions({ env: {}, resume: "old" });
  assert.equal(resumed.resume, "old");
  assert.equal("sessionId" in resumed, false);
});

test("Claude Code runs like in the terminal", () => {
  const options = queryOptions({ cwd: "/w", sessionId: "s", mode: "auto", allowBypass: true, claude: "/usr/bin/claude", env: { HC_TERMINAL_ID: "t1" }, hook: () => {} });
  assert.deepEqual(options.settingSources, ["user", "project", "local"]);
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code" });
  assert.deepEqual(options.tools, { type: "preset", preset: "claude_code" });
  assert.equal(options.pathToClaudeCodeExecutable, "/usr/bin/claude");
  assert.equal(options.env.HC_TERMINAL_ID, "t1");
  assert.equal(options.env.HERDR_ACP_VIEW_BRIDGE, "1");
  assert.equal(options.env.CLAUDE_CODE_ARTIFACT, "1");
  assert.equal(options.permissionMode, "auto");
  assert.deepEqual(Object.keys(options.hooks).sort(), ["PostModelSwitch", "PostToolUse", "TaskCompleted", "TaskCreated"]);
  // Nothing allows a tool by itself.
  for (const key of ["allowedTools", "permissionPromptToolName", "settings"]) assert.equal(options[key], undefined, key);
  assert.equal("pathToClaudeCodeExecutable" in queryOptions({ env: {}, claude: null }), false);
});
