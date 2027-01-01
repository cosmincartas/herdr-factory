// node --test mods/acp-view/test/sdk-history.test.mjs
// Stored messages to updates, through the live translator. The stored shapes are those of the real SDK.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTranslator } from "../bridge/sdk-messages.mjs";
import { lastMode, lastModel, relinked, replay, startsAtSummary, upTo } from "../bridge/sdk-history.mjs";

const usage = { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const user = (uuid, content, more = {}) => ({ type: "user", uuid, message: { role: "user", content }, parent_tool_use_id: null, ...more });
const assistant = (uuid, content, more = {}, message = {}) => ({ type: "assistant", uuid, message: { id: "msg_" + uuid, model: "claude-opus-5-6", content, usage, ...message }, parent_tool_use_id: null, ...more });
const text = (t) => ({ type: "text", text: t });
const use = (id, name, input) => ({ type: "tool_use", id, name, input });
const done = (id, content, more = {}) => ({ type: "tool_result", tool_use_id: id, content, ...more });

const play = (messages, subagents) => replay({ messages, subagents }, createTranslator({ cwd: "/w" }), { limitPrefixes: ["You've hit your"] });
const chunks = (updates) => updates.filter((u) => u.sessionUpdate.endsWith("_chunk")).map((u) => [u.sessionUpdate.split("_")[0], u.content.text ?? u.content.type, u.messageId]);
const said = (updates) => chunks(updates).filter(([who]) => who === "user").map(([, t]) => t);
const card = (updates, id) => Object.assign({}, ...updates.filter((u) => u.toolCallId === id));

test("the person's messages and Claude's come in order, with the ids the adapter gives them", () => {
  const got = play([
    user("u1", "hello"),
    assistant("a1", [{ type: "thinking", thinking: "hm", signature: "" }], {}, { id: "msg_1" }),
    assistant("a2", [text("hi")], {}, { id: "msg_1" }),
    user("u2", [text("look"), { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBO" } }, { type: "document", source: {} }]),
  ]);
  assert.deepEqual(chunks(got), [["user", "hello", "u1"], ["agent", "hm", "msg_1"], ["agent", "hi", "msg_1"], ["user", "look", "u2"], ["user", "image", "u2"]]);
  assert.equal(got.some((u) => u.sessionUpdate === "usage_update"), false);
  assert.deepEqual(got.at(-1).content, { type: "image", data: "iVBO", mimeType: "image/png" });
});

test("tool calls look as they did live: cards with their results, and the plan", () => {
  const got = play([
    assistant("a1", [use("t_edit", "Edit", { file_path: "/w/a", old_string: "x", new_string: "y" })]),
    user("u1", [done("t_edit", "updated")]),
    assistant("a2", [use("t_bad", "Read", { file_path: "/w/none" })]),
    user("u2", [done("t_bad", "File does not exist.", { is_error: true })]),
    assistant("a3", [use("t_task", "TaskCreate", { subject: "Build" })]),
    user("u3", [done("t_task", "Task #1 created successfully: Build")]),
  ]);
  assert.equal(card(got, "t_edit").status, "completed");
  assert.deepEqual(card(got, "t_edit").content, [{ type: "diff", path: "/w/a", oldText: "x", newText: "y" }]);
  assert.equal(card(got, "t_bad").status, "failed");
  assert.deepEqual(got.filter((u) => u.sessionUpdate === "plan").at(-1).entries.map((e) => e.content), ["Build"]);
  assert.deepEqual(said(got), []);
});

test("a call that was cut off ends as failed, so nothing keeps running", () => {
  const got = play([assistant("a1", [use("t_cut", "Bash", { command: "sleep 100" })])]);
  assert.equal(card(got, "t_cut").status, "failed");
  assert.equal(card(got, "t_cut").content[0].content.text, "The session ended before this tool call returned a result.");
});

test("no marker text of Claude Code shows as the person's message", () => {
  const got = play([
    user("u1", "<command-name>/compact</command-name>\n <command-message>compact</command-message>\n <command-args></command-args>"),
    user("u2", "<local-command-stdout>Compacted </local-command-stdout>"),
    user("u3", "do it<system-reminder>be careful</system-reminder>"),
    user("u4", [text("<system-reminder>only this</system-reminder>")]),
    user("u5", "<command-message>review</command-message><command-name>/review</command-name><command-args>this</command-args>"),
    user("u6", "<command-name>/model</command-name><command-args>opus</command-args>"),
    user("u7", "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>t_x</tool-use-id>\n<status>completed</status>\n</task-notification>", { origin: { kind: "task-notification" } }),
    user("u8", "<peer>from another agent</peer>", { is_meta: true, origin: { kind: "peer" } }),
    assistant("a1", [text("Login expired · Run /login to sign in again")], {}, { model: "<synthetic>" }),
    assistant("a2", [text("You've hit your limit · run /login to switch")], { error: "rate_limit", is_api_error_message: true }, { model: "<synthetic>" }),
    assistant("a3", [text("No response requested.")], {}, { model: "<synthetic>" }),
  ]);
  assert.deepEqual(said(got), ["do it", "/review this"]);
  assert.deepEqual(chunks(got).filter(([who]) => who === "agent").map(([, t]) => t), ["You've hit your limit · run /login to switch", "No response requested."]);
});

test("a compaction's summary shows as the person's message, as with the adapter", () => {
  const got = play([user("s", "This session is being continued.\n<system-reminder>\nx\n</system-reminder>\nSummary: y", { is_meta: true, isCompactSummary: true })]);
  assert.deepEqual(said(got), ["This session is being continued.\n\nSummary: y"]);
});

const inside = (parent, uuid, type, content) => ({ type, uuid, message: { role: type, content, ...(type === "assistant" ? { id: "msg_" + uuid, model: "claude-haiku-5-5", usage } : {}) }, parent_tool_use_id: parent });
const nestedUnder = (u) => u._meta?.claudeCode?.parentToolUseId;

test("a subagent's steps are in its card, also a nested one's, and none of its text", () => {
  const got = play([
    assistant("a1", [use("t_agent", "Agent", { description: "Look", prompt: "look" })]),
    user("u1", [done("t_agent", [text("The report.")])]),
    assistant("a2", [text("done")]),
  ], new Map([
    ["t_agent", [
      inside("t_agent", "s1", "user", "look"),
      inside("t_agent", "s2", "assistant", [text("I will look")]),
      inside("t_agent", "s3", "assistant", [use("t_inner", "Agent", { description: "Deeper", prompt: "p" })]),
      inside("t_agent", "s4", "user", [done("t_inner", "deep report")]),
    ]],
    ["t_inner", [inside("t_inner", "d1", "assistant", [use("t_deep", "Bash", { command: "ls" })]), inside("t_inner", "d2", "user", [done("t_deep", "files")])]],
  ]));
  assert.deepEqual(chunks(got).map(([, t]) => t), ["done"]);
  assert.equal(nestedUnder(card(got, "t_inner")), "t_agent");
  assert.equal(nestedUnder(card(got, "t_deep")), "t_inner");
  assert.deepEqual([card(got, "t_deep").status, card(got, "t_inner").status, card(got, "t_agent").status], ["completed", "completed", "completed"]);
  const order = got.filter((u) => u.sessionUpdate === "tool_call").map((u) => u.toolCallId);
  assert.deepEqual(order, ["t_agent", "t_inner", "t_deep"]);
});

test("a background agent's report comes from the stored notification", () => {
  const note = "<task-notification>\n<task-id>ae</task-id>\n<tool-use-id>t_bg</tool-use-id>\n<status>completed</status>\n<summary>Agent \"Look\" finished</summary>\n<note>n</note>\n<result>Found <status>failed</status> in the log.</result>\n<usage><tool_uses>2</tool_uses></usage>\n</task-notification>";
  const got = play([
    assistant("a1", [use("t_bg", "Agent", { description: "Look", prompt: "look", run_in_background: true })]),
    user("u1", [done("t_bg", [text("Async agent launched successfully.\nagentId: ae (internal ID)")])]),
    user("u2", note, { origin: { kind: "task-notification" } }),
  ]);
  assert.equal(card(got, "t_bg").status, "completed");
  assert.equal(card(got, "t_bg").content[0].content.text, "Found <status>failed</status> in the log.");
  assert.deepEqual(said(got), []);
});

test("a compacted history is read again with each boundary linked to what came before it", () => {
  assert.equal(startsAtSummary([user("s", "x", { isCompactSummary: true })]), true);
  assert.equal(startsAtSummary([user("u", "x")]), false);
  assert.equal(startsAtSummary([]), false);
  const meta = { preservedSegment: { tailUuid: "a1" }, preservedMessages: { uuids: ["a1"] }, trigger: "manual" };
  const boundary = (uuid, logicalParentUuid) => ({ type: "system", subtype: "compact_boundary", uuid, parentUuid: null, logicalParentUuid, compactMetadata: meta });
  const records = [{ type: "user", uuid: "u1", parentUuid: null }, { type: "assistant", uuid: "a1", parentUuid: "u1" }, boundary("b1", "a1"),
    { type: "user", uuid: "s1", parentUuid: "b1" }, boundary("b2", "not-written"), { type: "user", uuid: "s2", parentUuid: "b2" }];
  const linked = relinked(records);
  assert.deepEqual(linked.filter((r) => r.subtype).map((r) => [r.uuid, r.parentUuid, r.compactMetadata]), [["b1", "a1", { trigger: "manual" }], ["b2", "a1", { trigger: "manual" }]]);
  assert.deepEqual(linked.filter((r) => !r.subtype), records.filter((r) => !r.subtype));
  assert.equal(records[2].parentUuid, null);
});

test("the history before a compaction ends where the chain ends, else the chain stays", () => {
  const ids = (list) => list.map((m) => m.uuid);
  const chain = [user("s", "summary"), user("c", "x")];
  assert.deepEqual(ids(upTo([user("a", "1"), ...chain, user("z", "branch")], chain)), ["a", "s", "c"]);
  assert.deepEqual(upTo([user("a", "1")], chain), chain);
});

test("the mode of a session is that of its last user message, whoever wrote it, as the adapter reads it", () => {
  const prompt = (permissionMode, more = {}) => ({ type: "user", origin: { kind: "human" }, permissionMode, ...more });
  const left = { type: "attachment", attachment: { type: "plan_mode_exit" } };
  const ended = (permissionMode) => ({ type: "user", origin: { kind: "task-notification" }, permissionMode });
  assert.equal(lastMode([prompt("acceptEdits"), prompt("default")]), "default");
  // A switch to Manual while a background command ran is on the record of its end alone.
  assert.equal(lastMode([prompt("bypassPermissions"), ended("default")]), "default");
  assert.equal(lastMode([prompt("default"), ended("acceptEdits")]), "acceptEdits");
  // The person's last message has none: an earlier one says nothing about the session now.
  assert.equal(lastMode([prompt("bypassPermissions"), prompt(undefined)]), undefined);
  assert.equal(lastMode([prompt("acceptEdits"), { ...ended("auto"), isSidechain: true }]), "acceptEdits");
  assert.equal(lastMode([prompt("plan"), left]), undefined);
  assert.equal(lastMode([left, prompt("plan")]), "plan");
  assert.equal(lastMode([{ type: "assistant" }]), undefined);
});

test("the model of a session is that of Claude's last real answer", () => {
  assert.equal(lastModel([assistant("a", [], {}, { model: "claude-haiku-5-5" }), assistant("b", [], {}, { model: "<synthetic>" }),
    inside("t", "s", "assistant", []), user("u", "x")]), "claude-haiku-5-5");
  assert.equal(lastModel([user("u", "x")]), undefined);
});
