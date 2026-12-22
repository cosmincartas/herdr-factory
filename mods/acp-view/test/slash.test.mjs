// node --test mods/acp-view/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { builtinNames, withKinds } = await import("../bridge/commands.mjs");
const { commandRanges, slashMatches } = await import("data:text/javascript," + encodeURIComponent(await readFile(new URL("../slash.js", import.meta.url), "utf8")));

const commands = ["review", "review-pr", "stripe:docs", "clear"].map((name) => ({ name }));
const named = (text) => commandRanges(commands, text).map((r) => text.slice(r.start, r.end));

test("commandRanges finds the session's commands anywhere in a text", () => {
  assert.deepEqual(commandRanges(commands, "/review the diff"), [{ start: 0, end: 7 }]);
  assert.deepEqual(named("first /review-pr 12,\nthen /stripe:docs /clear"), ["/review-pr", "/stripe:docs", "/clear"]);
});

test("commandRanges leaves punctuation, quotes and brackets out", () => {
  assert.deepEqual(named("run /review, `/clear` (or /review-pr)."), ["/review", "/clear", "/review-pr"]);
});

test("commandRanges skips paths, unknown names, links and words with a slash", () => {
  assert.deepEqual(named("/tmp /review/x /reviews and/review [x](/review) https://a.b/clear"), []);
  assert.deepEqual(commandRanges([], "/review"), []);
  assert.deepEqual(commandRanges(undefined, "/review"), []);
});

test("withKinds tells Claude Code's commands, skills and MCP prompts apart", () => {
  const builtin = builtinNames([{ name: "compact", builtin: true }, { name: "clear", builtin: true }, { name: "sdd" }]);
  const list = ["compact", "sdd", "plugin", "mcp:docs:find", "clear"].map((name) => ({ name }));
  assert.deepEqual(withKinds(list, builtin).map((c) => c.kind), ["claude", "skill", "claude", "mcp", "skill"]);
  assert.equal(withKinds([{ name: "clear", kind: "claude" }], builtin)[0].kind, "claude");
  assert.equal(withKinds(list, null), list);
});

test("slashMatches groups by kind for a bare slash only", () => {
  const list = [{ name: "compact", kind: "claude" }, { name: "cut", kind: "skill" }, { name: "mcp:c", kind: "mcp" }];
  assert.deepEqual(slashMatches(list, "/").map((c) => c.name), ["cut", "mcp:c", "compact"]);
  assert.deepEqual(slashMatches(list, "/c").map((c) => c.name), ["compact", "cut", "mcp:c"]);
});
