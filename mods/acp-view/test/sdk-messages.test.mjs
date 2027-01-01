// node --test mods/acp-view/test/sdk-messages.test.mjs
// What is expected here is what the view gets with the adapter (acceptance criteria A3, A4 and A7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTranslator, SUBAGENT } from "../bridge/sdk-messages.mjs";

// The view's own reduction, imported as transcript.test.mjs does.
const url = async (name, swap = (s) => s) => "data:text/javascript," + encodeURIComponent(swap(await readFile(new URL("../" + name, import.meta.url), "utf8")));
const questions = await url("questions.js");
const { Transcript } = await import(await url("transcript.js", (s) => s.replace('"./questions.js"', () => JSON.stringify(questions))));
/** The cards as the view has them: [id, status, its steps]. */
function cards(updates) {
  const transcript = new Transcript();
  for (const update of updates) transcript.apply({ t: "update", update });
  const tree = (items) => items.filter((i) => i.kind === "tool").map((i) => [i.toolCallId, i.status, ...(i.children ? [tree(i.children)] : [])]);
  return tree(transcript.items);
}

const cwd = "/w";
const event = (e) => ({ type: "stream_event", parent_tool_use_id: null, uuid: "u", event: e });
const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const start = (id = "m1", usage = zero) => event({ type: "message_start", message: { id, model: "claude-x", usage } });
const open = (index, content_block) => event({ type: "content_block_start", index, content_block });
const delta = (index, d) => event({ type: "content_block_delta", index, delta: d });
const textDelta = (text, index = 0) => delta(index, { type: "text_delta", text });
const full = (content, { id = "m1", usage = zero, model = "claude-x", ...rest } = {}) =>
  ({ type: "assistant", parent_tool_use_id: null, uuid: "a", message: { id, model, content, usage, ...rest } });
const use = (id, name, input) => ({ type: "tool_use", id, name, input });
const results = (blocks, structured, parent = null) => ({
  type: "user", parent_tool_use_id: parent, tool_use_result: structured,
  message: { role: "user", content: blocks.map(([tool_use_id, content, is_error]) => ({ type: "tool_result", tool_use_id, content, is_error })) },
});
const result = (rest = {}) => ({ type: "result", subtype: "success", is_error: false, uuid: "r", result: "done", usage: { output_tokens: 5 }, total_cost_usd: 0.5, modelUsage: {}, ...rest });
const system = (subtype, rest) => ({ type: "system", subtype, uuid: "s", ...rest });

const run = (t, ...messages) => messages.flatMap((m) => t.message(m));
const play = (...messages) => run(createTranslator({ cwd }), ...messages);
// A message's start also reports the usage; the tests of other things leave that out.
const shown = (updates) => updates.filter((u) => u.sessionUpdate !== "usage_update");
const said = (updates) => updates.filter((u) => u.sessionUpdate.endsWith("_chunk")).map((u) => [u.sessionUpdate, u.content.text, u.messageId]);
// A signature as the server writes it: protobuf fields 2, 1, 8 hold the kind.
const field = (n, bytes) => Buffer.concat([Buffer.from([n * 8 + 2, bytes.length]), bytes]);
const signature = (kind) => field(2, field(1, field(8, Buffer.from(kind)))).toString("base64");

test("streamed text goes out once, though the complete message repeats it", () => {
  assert.deepEqual(said(play(start(), textDelta("Hel"), textDelta("lo"), full([{ type: "text", text: "Hello" }]))),
    [["agent_message_chunk", "Hel", "m1"], ["agent_message_chunk", "lo", "m1"]]);
});

test("a tail that did not stream, and a whole block that never did", () => {
  assert.deepEqual(said(play(start(), textDelta("Hel"), full([{ type: "text", text: "Hello" }]))).map((c) => c[1]), ["Hel", "lo"]);
  assert.deepEqual(said(play(full([{ type: "text", text: "Hello" }]))), [["agent_message_chunk", "Hello", "m1"]]);
  // Rewritten after it streamed, in the same message: nothing again. In another message: whole.
  assert.deepEqual(said(play(start(), textDelta("Hello"), full([{ type: "text", text: "Changed" }]))).map((c) => c[1]), ["Hello"]);
  assert.deepEqual(said(play(start(), textDelta("Hello"), full([{ type: "text", text: "Changed" }], { id: "m2" }))).map((c) => c[1]), ["Hello", "Changed"]);
});

const thinking = (t, kind) => [
  start(), open(0, { type: "thinking", thinking: "" }), delta(0, { type: "thinking_delta", thinking: t }),
  delta(0, { type: "signature_delta", signature: signature(kind) }), full([{ type: "thinking", thinking: t, signature: signature(kind) }]),
];

test("thinking goes out once as a thought, narration once as the reply, empty thinking not at all", () => {
  assert.deepEqual(said(play(...thinking("Hmm", "thinking"))), [["agent_thought_chunk", "Hmm", "m1"]]);
  assert.deepEqual(said(play(...thinking("I ran it", "narration"))), [["agent_message_chunk", "I ran it", "m1"]]);
  assert.deepEqual(said(play(start(), open(0, { type: "thinking", thinking: "" }), delta(0, { type: "thinking_delta", thinking: "" }), full([{ type: "thinking", thinking: "" }]))), []);
  // Never streamed, or held when the complete message came.
  assert.deepEqual(said(play(full([{ type: "thinking", thinking: "Late" }]))), [["agent_thought_chunk", "Late", "m1"]]);
  assert.deepEqual(said(play(start(), open(0, { type: "thinking", thinking: "" }), delta(0, { type: "thinking_delta", thinking: "Held" }), full([{ type: "thinking", thinking: "Held" }]))),
    [["agent_thought_chunk", "Held", "m1"]]);
});

test("slow thinking streams without waiting for its signature", (ctx) => {
  let now = 0;
  ctx.mock.method(performance, "now", () => now);
  const t = createTranslator({ cwd });
  run(t, start(), open(0, { type: "thinking", thinking: "" }));
  assert.deepEqual(run(t, delta(0, { type: "thinking_delta", thinking: "a" })), []);
  now = 300;
  assert.deepEqual(said(run(t, delta(0, { type: "thinking_delta", thinking: "b" }))).map((c) => c[1]), ["ab"]);
  assert.deepEqual(said(run(t, delta(0, { type: "thinking_delta", thinking: "c" }))).map((c) => c[1]), ["c"]);
});

test("one card: pending at the stream's start, filled by the message, ended by the result", () => {
  const t = createTranslator({ cwd });
  const [first] = shown(run(t, start(), open(0, use("t1", "Bash", {}))));
  assert.deepEqual(first, { sessionUpdate: "tool_call", toolCallId: "t1", name: "Bash", status: "pending", rawInput: {}, title: "Terminal", kind: "execute", content: [] });
  const [filled] = run(t, full([use("t1", "Bash", { command: "ls" })]));
  assert.deepEqual(filled, { sessionUpdate: "tool_call_update", toolCallId: "t1", rawInput: { command: "ls" }, title: "ls", kind: "execute", content: [] });
  const [ended] = run(t, results([["t1", "a"]], { stdout: "a", stderr: "" }));
  assert.equal(ended.status, "completed");
  assert.equal(ended.content[0].content.text, "```console\na\n```");
  assert.deepEqual(t.closeOpen("x"), []);
});

test("without a stream the complete message makes the card; a failed one shows its error", () => {
  const got = play(full([use("t1", "Read", { file_path: "/w/gone" })]), results([["t1", "no such file", true]]));
  assert.deepEqual(got.map((u) => [u.sessionUpdate, u.status]), [["tool_call", "pending"], ["tool_call_update", "failed"]]);
  assert.equal(got[1].content[0].content.text, "```\nno such file\n```");
});

test("a structured result counts only when the message has one result", () => {
  const got = play(full([use("a", "Bash", {})]), full([use("b", "Bash", {})]), results([["a", "A"], ["b", "B"]], { stdout: "other", stderr: "" }));
  assert.deepEqual(got.filter((u) => u.status === "completed").map((u) => u.content[0].content.text), ["```console\nA\n```", "```console\nB\n```"]);
});

test("the permission's card goes out first, keeps its preview, and is not sent twice", () => {
  const t = createTranslator({ cwd });
  const input = { file_path: "/w/n", content: "new" };
  const preview = [{ type: "diff", path: "/w/n", oldText: "old", newText: "new" }];
  const [made] = t.permissionCard("t1", "Write", input, preview);
  assert.equal(made.sessionUpdate, "tool_call");
  assert.deepEqual(made.content, preview);
  const [again] = run(t, full([use("t1", "Write", input)]));
  assert.equal(again.sessionUpdate, "tool_call_update");
  assert.equal("content" in again, false);
  assert.deepEqual(t.permissionCard("t1", "Write", input), []);
});

test("the PostToolUse hook gives an Edit its final diff, before or after the result", () => {
  const hook = { hook_event_name: "PostToolUse", tool_name: "Edit", tool_use_id: "t1", tool_response: { filePath: "/w/a", structuredPatch: [{ newStart: 4, lines: ["-a", "+b"] }] } };
  const want = [{ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [{ type: "diff", path: "/w/a", oldText: "a", newText: "b" }], locations: [{ path: "/w/a", line: 4 }] }];
  const edit = full([use("t1", "Edit", { file_path: "/w/a", old_string: "a", new_string: "b" })]);
  const t = createTranslator({ cwd });
  run(t, edit);
  assert.deepEqual(t.hook(hook), want);
  const late = createTranslator({ cwd });
  run(late, edit, results([["t1", "ok"]]));
  assert.deepEqual(late.hook(hook), want);
  assert.deepEqual(createTranslator({ cwd }).hook(hook), []);
});

test("closeOpen leaves no card running, and says whether it ran", () => {
  const t = createTranslator({ cwd });
  run(t, full([use("ran", "Bash", { command: "sleep 9" })]), start("m2"), open(0, use("half", "Bash", {})));
  t.permissionCard("confirm_1", "AskUserQuestion", { questions: [] });
  t.permissionCard("net", "SandboxNetworkAccess", {});
  const got = t.closeOpen("The turn was cancelled before this tool call returned a result.");
  // The cards that no result ends too, as long as their request has not ended them.
  assert.deepEqual(got.map((u) => [u.toolCallId, u.status, u.content[0].content.text]), [
    ["ran", "failed", "The turn was cancelled before this tool call returned a result."],
    ["half", "failed", "Claude stopped this tool call before it ran."],
    ["confirm_1", "failed", "The turn was cancelled before this tool call returned a result."],
    ["net", "failed", "The turn was cancelled before this tool call returned a result."],
  ]);
  assert.deepEqual(t.closeOpen("x"), []);
});

test("a turn's end closes its cards without a result; a result alone closes none", () => {
  const t = createTranslator({ cwd, currentTurn: () => "a" });
  assert.equal(run(t, full([use("t1", "Bash", {})]), result()).some((u) => u.status === "failed"), false);
  const [closed] = t.closeTurn("a");
  assert.deepEqual([closed.status, closed.content[0].content.text], ["failed", "Claude ended the turn without returning a result for this tool."]);
});

// Subagents, as claude 2.1.358 sends them without forwardSubagentText: complete messages that name the call they are
// of, nothing streamed. task_id is the id of the subagent.
const of = (parent, frame) => ({ ...frame, parent_tool_use_id: parent });
const agent = (id, more = {}) => full([use(id, "Agent", { description: "Look", prompt: "Find it", ...more })]);
const started = (task, id, background = false) => system("task_started", { task_id: task, tool_use_id: id, task_type: "local_agent", is_backgrounded: background });
const launched = (id) => results([[id, [{ type: "text", text: "Async agent launched successfully." }]]], { isAsync: true, status: "async_launched" });
const notified = (id, status, summary, report = true) => system("task_notification", { task_id: "x", tool_use_id: id, status, summary, ...(report ? { summary_is_report: true } : {}) });
const parentOf = (u) => u._meta?.claudeCode?.parentToolUseId;
const text = (card) => card.content[0].content.text;

test("a subagent's calls are cards inside its card; its text, usage, model and plan are not Claude's", () => {
  const t = createTranslator({ cwd });
  const before = run(t, agent("a"), started("task-a", "a"), start("m2", { ...zero, input_tokens: 7 }));
  const inner = run(t,
    of("a", { type: "user", message: { role: "user", content: [{ type: "text", text: "Find it" }] } }),
    of("a", full([{ type: "text", text: "inner words" }, { type: "thinking", thinking: "inner thought" }, use("s1", "Read", { file_path: "/w/i" })], { id: "sub", model: "claude-small", usage: { ...zero, input_tokens: 999 } })),
    of("a", results([["s1", "1\tx"]])),
    of("a", full([use("s2", "TodoWrite", { todos: [{ content: "c", status: "pending" }] }), use("s3", "TaskCreate", { subject: "Inner" })])),
    of("a", results([["s2", "ok"]])),
    of("a", results([["s3", "Task #1 created successfully: Inner"]])),
    of("a", textDelta("streamed")),
  );
  assert.deepEqual(inner.map((u) => [u.sessionUpdate, u.toolCallId, u.status, parentOf(u)]),
    [["tool_call", "s1", "pending", "a"], ["tool_call_update", "s1", "completed", "a"]]);
  // The context figure is still that of Claude's own last request.
  assert.equal(run(t, result())[0].used, 7);
  const after = run(t, results([["a", "raw"]], { status: "completed", content: [{ type: "text", text: "Report." }] }));
  assert.deepEqual([after[0].status, text(after[0]), parentOf(after[0])], ["completed", "Report.", undefined]);
  assert.deepEqual(cards([...before, ...inner, ...after]), [["a", "completed", [["s1", "completed"]]]]);
});

test("a subagent inside a subagent nests under its own call, and the PostToolUse diff is nested too", () => {
  const t = createTranslator({ cwd });
  const got = run(t, agent("a"), of("a", agent("b")), of("b", full([use("e", "Edit", { file_path: "/w/f", old_string: "a", new_string: "b" })])));
  got.push(...t.hook({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_use_id: "e", tool_response: { filePath: "/w/f", structuredPatch: [{ newStart: 1, lines: ["-a", "+b"] }] } }));
  got.push(...run(t, of("b", results([["e", "ok"]])), of("a", results([["b", "B done"]])), results([["a", "A done"]])));
  assert.deepEqual(got.filter((u) => u.toolCallId === "e").map(parentOf), ["b", "b", "b"]);
  assert.deepEqual(cards(got), [["a", "completed", [["b", "completed", [["e", "completed"]]]]]]);
});

test("frames of a call that is not known give nothing; a result still ends a card that is out", () => {
  const t = createTranslator({ cwd });
  assert.deepEqual(run(t, of("gone", full([use("s1", "Bash", {}), { type: "text", text: "inner" }])), of("gone", textDelta("x"))), []);
  t.permissionCard("s2", "Bash", { command: "ls" });
  assert.equal(run(t, of("gone", results([["s2", "ok"]])))[0].status, "completed");
});

test("a turn's end neither counts nor closes a subagent's calls; its parent's result closes what still waits", () => {
  const t = createTranslator({ cwd, currentTurn: () => "turn" });
  run(t, agent("a"), of("a", agent("b")), of("b", full([use("deep", "Bash", {})])));
  assert.deepEqual(t.unfinished("turn"), ["a"]);
  assert.deepEqual(t.unfinished(SUBAGENT), ["b", "deep"]);
  assert.deepEqual(t.closeAbandoned(), []);
  const got = run(t, results([["a", "done"]]));
  assert.deepEqual(got.map((u) => [u.toolCallId, u.status, parentOf(u)]),
    [["a", "completed", undefined], ["b", "failed", "a"], ["deep", "failed", "b"]]);
  assert.equal(text(got[1]), "Claude ended the turn without returning a result for this tool.");
  assert.deepEqual(t.closeOpen("x"), []);
});

test("a turn closed over a running subagent closes its calls with it, and what it still sends may not run", () => {
  const t = createTranslator({ cwd, currentTurn: () => "turn" });
  run(t, agent("a"), of("a", full([use("s", "Bash", {})])));
  assert.deepEqual(t.closeTurn("turn").map((u) => [u.toolCallId, u.status, parentOf(u)]), [["a", "failed", undefined], ["s", "failed", "a"]]);
  assert.deepEqual(run(t, of("a", full([use("late", "Bash", {})]))), []);
  assert.equal(t.refused("late"), true);
});

test("a subagent's permission card is nested from its first update", () => {
  const t = createTranslator({ cwd });
  const first = run(t, agent("a"), started("task-a", "a"));
  const [card] = t.permissionCard("s", "Bash", { command: "ls" }, undefined, undefined, "task-a");
  assert.equal(parentOf(card), "a");
  assert.deepEqual(t.unfinished(SUBAGENT), ["s"]);
  const got = run(t, of("a", full([use("s", "Bash", { command: "ls" })])), of("a", results([["s", "ok"]])));
  assert.deepEqual(got.map(parentOf), ["a", "a"]);
  assert.deepEqual(cards([...first, card, ...got]), [["a", "pending", [["s", "completed"]]]]);
  // An id that no task has: the card is still there to answer at.
  assert.equal(t.permissionCard("t", "Bash", {}, undefined, undefined, "nobody")[0].sessionUpdate, "tool_call");
  // Denied by a rule: nested too.
  t.permissionCard("u", "Bash", {}, undefined, undefined, "task-a");
  assert.equal(parentOf(run(t, system("permission_denied", { tool_use_id: "u", message: "rule" }))[0]), "a");
});

test("a background subagent's card stays running after the launch, and ends with its report", () => {
  const t = createTranslator({ cwd, currentTurn: () => "turn" });
  const got = run(t, agent("a", { run_in_background: true }), started("task-a", "a", true), launched("a"));
  assert.equal(got.at(-1).status, "in_progress");
  assert.deepEqual(t.unfinished("turn"), []);
  assert.deepEqual(t.closeTurn("turn"), []);
  got.push(...run(t, result(), of("a", full([use("s", "Bash", {})])), of("a", results([["s", "inner"]]))));
  // A command of the subagent's own ends with a notification too.
  assert.deepEqual(run(t, notified("s", "completed", "sleep", false)), []);
  const end = run(t, notified("a", "completed", "The whole report."));
  assert.deepEqual(end.map((u) => [u.toolCallId, u.status, text(u)]), [["a", "completed", "The whole report."]]);
  assert.deepEqual(cards([...got, ...end]), [["a", "completed", [["s", "completed"]]]]);
  assert.deepEqual(t.closeOpen("x"), []);
});

test("a background subagent that failed or was stopped, also known from the task alone, and one still running at a stop", () => {
  const t = createTranslator({ cwd });
  // Several results in one message: no structured result says that it was a launch.
  run(t, agent("a"), agent("b"), agent("c"), started("ta", "a", true), started("tb", "b", true), started("tc", "c", true));
  assert.deepEqual(run(t, results([["a", "launched"], ["b", "launched"]])).map((u) => u.status), ["in_progress", "in_progress"]);
  run(t, launched("c"), of("c", full([use("s", "Bash", {})])));
  assert.deepEqual([...run(t, notified("a", "failed", "why", false)), ...run(t, notified("b", "stopped", "why", false))].map((u) => [u.status, u.content]),
    [["failed", undefined], ["failed", undefined]]);
  assert.deepEqual(t.closeOpen("stopped").map((u) => [u.toolCallId, u.status]), [["c", "failed"], ["s", "failed"]]);
  assert.deepEqual(run(t, notified("c", "stopped", "late")), []);
});

test("a task's end that comes before the launch result, or before a foreground result, changes nothing twice", () => {
  const t = createTranslator({ cwd });
  run(t, agent("a"), started("ta", "a", true));
  assert.equal(run(t, notified("a", "completed", "Fast."))[0].status, "completed");
  assert.deepEqual(run(t, launched("a")), []);
  run(t, agent("f"), started("tf", "f"));
  assert.deepEqual(run(t, notified("f", "completed", "summary", false)), []);
  assert.equal(run(t, results([["f", "done"]]))[0].status, "completed");
});

test("a resumed history's task end comes after the launch result, with no task and no structured result", () => {
  const t = createTranslator({ cwd });
  run(t, agent("a"), results([["a", "Async agent launched successfully."]]));
  assert.deepEqual(run(t, notified("a", "completed", "From the history.")).map((u) => [u.status, text(u)]), [["completed", "From the history."]]);
});

// Compaction, as the adapter shows it to the view.
const compacting = (uuid = "c1") => ({ ...system("status", { status: "compacting" }), uuid });
const compacted = (outcome, more = {}) => system("status", { status: null, compact_result: outcome, ...more });
const boundary = (post = 4394) => ({ ...system("compact_boundary", { compact_metadata: { trigger: "manual", pre_tokens: 21728, post_tokens: post } }), uuid: "b1" });

test("compaction is a card that runs, then is done, and the context figure follows", () => {
  const t = createTranslator({ cwd });
  run(t, start("m1", { ...zero, input_tokens: 21000 }));
  assert.deepEqual(run(t, compacting()), [{ sessionUpdate: "tool_call", toolCallId: "compact-c1", title: "Compact conversation", kind: "think", status: "in_progress" }]);
  // It says so again while it runs.
  assert.deepEqual(run(t, compacting("c2")), []);
  assert.deepEqual(run(t, compacted("success")), [{ sessionUpdate: "tool_call_update", toolCallId: "compact-c1", status: "completed" }]);
  assert.deepEqual(run(t, boundary()), [{ sessionUpdate: "usage_update", used: 4394, size: 1_000_000 }]);
  // The summary is neither the person's nor Claude's words.
  assert.deepEqual(run(t, { type: "user", parent_tool_use_id: null, isSynthetic: true, message: { role: "user", content: "This session is being continued…" } }), []);
  const end = run(t, result({ result: "", usage: { ...zero } }));
  assert.deepEqual(end.map((u) => [u.sessionUpdate, u.used]), [["usage_update", 4394]]);
  // The next one is a card of its own, also an automatic one inside a turn.
  assert.equal(run(t, compacting("c3"))[0].toolCallId, "compact-c3");
});

test("a compaction with only its boundary is a done card; a failed one says why, once", () => {
  assert.deepEqual(play(boundary()).map((u) => [u.sessionUpdate, u.toolCallId, u.status, u.used]),
    [["tool_call", "compact-b1", "completed", undefined], ["usage_update", undefined, undefined, 4394]]);
  const t = createTranslator({ cwd });
  const got = run(t, compacting(), compacted("failed", { compact_error: "too_few_groups" }));
  assert.deepEqual([got[1].status, text(got[1])], ["failed", "Compaction failed: too_few_groups"]);
  assert.deepEqual(run(t, system("local_command_output", { content: "too_few_groups" })), []);
  assert.equal(said(run(t, system("local_command_output", { content: "too_few_groups" }))).length, 1);
  // The next try in the same turn.
  assert.equal(run(t, compacting("c2"))[0].toolCallId, "compact-c2");
});

test("a compaction card does not stay running: a result or a stop ends it, and the stopped one's late end is ignored", () => {
  const ended = createTranslator({ cwd });
  run(ended, compacting());
  assert.deepEqual(run(ended, result()).filter((u) => u.toolCallId).map((u) => [u.toolCallId, u.status]), [["compact-c1", "failed"]]);
  const stopped = createTranslator({ cwd });
  run(stopped, compacting());
  assert.deepEqual(stopped.closeOpen("Cancelled.").map((u) => [u.toolCallId, u.status, text(u)]), [["compact-c1", "failed", "Cancelled."]]);
  assert.deepEqual(run(stopped, compacted("failed", { compact_error: "aborted" })), []);
  assert.deepEqual(stopped.closeOpen("x"), []);
});

test("TodoWrite is the plan and no card, also when a permission made one", () => {
  const todos = [{ content: "Test", activeForm: "Testing", status: "in_progress" }];
  const plan = { sessionUpdate: "plan", entries: [{ content: "Testing", status: "in_progress", priority: "medium" }] };
  assert.deepEqual(shown(play(start(), open(0, use("t1", "TodoWrite", {})), full([use("t1", "TodoWrite", { todos })]), results([["t1", "ok"]]))), [plan]);
  const t = createTranslator({ cwd });
  assert.equal(t.permissionCard("t2", "TodoWrite", { todos })[0].kind, "think");
  run(t, full([use("t2", "TodoWrite", { todos })]));
  assert.equal(run(t, results([["t2", "ok"]]))[0].status, "completed");
});

test("the task tools and hooks make the plan", () => {
  const t = createTranslator({ cwd });
  const entries = (updates) => updates.map((u) => [u.sessionUpdate, u.entries.map((e) => `${e.status} ${e.content}`)]);
  const call = (id, name, input, content, structured) => run(t, full([use(id, name, input)]), results([[id, content]], structured));
  assert.deepEqual(entries(call("c1", "TaskCreate", { subject: "Build", activeForm: "Building" }, "made", { task: { id: "1", subject: "Build" } })),
    [["plan", ["pending Build"]]]);
  assert.deepEqual(entries(call("c2", "TaskCreate", { subject: "Ship" }, "Task #2 created successfully: Ship")), [["plan", ["pending Build", "pending Ship"]]]);
  assert.deepEqual(entries(call("u1", "TaskUpdate", { taskId: "1", status: "in_progress" }, "ok", { success: true, taskId: "1", updatedFields: ["status"] })),
    [["plan", ["in_progress Building", "pending Ship"]]]);
  assert.deepEqual(call("u2", "TaskUpdate", { taskId: "9", status: "completed" }, "no", { success: false, taskId: "9", updatedFields: [] }), []);
  assert.deepEqual(entries(call("u3", "TaskUpdate", { taskId: "2", status: "deleted" }, "ok")), [["plan", ["in_progress Building"]]]);
  assert.deepEqual(entries(t.hook({ hook_event_name: "TaskCreated", task_id: "3", task_subject: "Tell" })), [["plan", ["in_progress Building", "pending Tell"]]]);
  assert.deepEqual(entries(t.hook({ hook_event_name: "TaskCompleted", task_id: "3" })), [["plan", ["in_progress Building", "completed Tell"]]]);
  assert.deepEqual(t.hook({ hook_event_name: "TaskCompleted", task_id: "3" }), []);
  assert.deepEqual(entries(call("l", "TaskList", {}, "list", { tasks: [{ id: "4", subject: "Only", status: "pending" }] })), [["plan", ["pending Only"]]]);
  assert.deepEqual(call("g", "TaskGet", { taskId: "4" }, "x"), []);
});

test("usage: at the message's start and delta, then with cost and the model's window", () => {
  const t = createTranslator({ cwd });
  const usage = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 1000 };
  assert.deepEqual(run(t, start("m1", usage)), [{ sessionUpdate: "usage_update", used: 1111, size: 1_000_000 }]);
  assert.deepEqual(run(t, full([], { usage })), []);
  assert.deepEqual(run(t, event({ type: "message_delta", usage: { output_tokens: 21 } })), [{ sessionUpdate: "usage_update", used: 1131, size: 1_000_000 }]);
  assert.deepEqual(run(t, event({ type: "message_delta", usage: { output_tokens: 21 } })), []);
  // A synthetic message is Claude Code's own, not the model's: it does not count.
  run(t, full([], { model: "<synthetic>", usage: zero }));
  assert.deepEqual(run(t, result({ modelUsage: { other: { contextWindow: 5 }, "claude-x[1m]": { contextWindow: 200_000 } } })),
    [{ sessionUpdate: "usage_update", used: 1131, size: 200_000, cost: { amount: 0.5, currency: "USD" } }]);
  assert.equal(run(t, start("m2", usage))[0].size, 200_000);
  assert.deepEqual(play(result()), []);
});

test("a result alone is shown when the turn showed nothing and cost no output", () => {
  const local = result({ result: "Context: 1k", usage: { output_tokens: 0 } });
  assert.deepEqual(said(play(local)), [["agent_message_chunk", "Context: 1k", "r"]]);
  assert.deepEqual(said(play(full([{ type: "text", text: "hi" }]), local)).map((c) => c[1]), ["hi"]);
  assert.deepEqual(said(play(result())), []);
  assert.deepEqual(said(play(system("local_command_output", { content: "out" }), local)).map((c) => c[1]), ["out"]);
});

test("a refusal says why", () => {
  assert.deepEqual(said(play(full([], { stop_reason: "refusal", stop_details: { explanation: "Not that." } }), result({ stop_reason: "refusal" }))),
    [["agent_message_chunk", "Not that.", "r"]]);
  assert.deepEqual(said(play(system("model_refusal_no_fallback", { content: "banner" }), result({ stop_reason: "refusal", is_error: true }))).map((c) => c[1]), ["banner"]);
});

test("notices: warnings, the fallback model and a denied call; info is not one", () => {
  const got = play(
    system("informational", { level: "info", content: "quiet" }),
    system("informational", { level: "warning", content: "**Stop** says: no\nbecause", tool_use_id: "h" }),
    system("informational", { level: "warning", content: "again", tool_use_id: "h" }),
    system("model_refusal_fallback", { original_model: "a", fallback_model: "b", direction: "retry" }),
  );
  assert.deepEqual(got, [
    { sessionUpdate: "notice", severity: "warning", title: "Stop says: no", description: "because" },
    { sessionUpdate: "notice", severity: "warning", title: "a declined this request; retried with b. The session will continue on b." },
  ]);
  const denied = play(full([use("t1", "Bash", {})]), system("permission_denied", { tool_use_id: "t1", message: "rule" }));
  assert.equal(denied[1].status, "failed");
  assert.equal(denied[1].content[0].content.text, "Permission denied: rule");
});

test("the suggestion after a result; withdrawn by the next prompt; late or blank ones dropped", () => {
  const suggestion = (s) => ({ type: "prompt_suggestion", suggestion: s });
  const offered = (s) => ({ sessionUpdate: "prompt_suggestions_update", suggestions: [{ prompt: [{ type: "text", text: s }] }] });
  const none = { sessionUpdate: "prompt_suggestions_update", suggestions: [] };
  const t = createTranslator({ cwd });
  assert.deepEqual(run(t, suggestion("early")), []);
  assert.deepEqual(run(t, result(), suggestion(" next ")), [offered("next")]);
  assert.deepEqual(t.promptSent(), [none]);
  assert.deepEqual(t.promptSent(), []);
  assert.deepEqual(run(t, result(), suggestion("next")), [offered("next")]);
  assert.deepEqual(run(t, { type: "user", isReplay: true, parent_tool_use_id: null, message: { role: "user", content: "p" } }), [none]);
  assert.deepEqual(shown(run(t, result(), start(), suggestion("late"))), []);
  assert.deepEqual(shown(run(t, result(), suggestion("  "))), []);
});

test("frames that are not shown give nothing", () => {
  assert.deepEqual(play(system("init", {}), system("status", {}), system("task_started", {}), { type: "tool_progress", tool_use_id: "x" },
    { type: "rate_limit_event" }, event({ type: "message_stop" }), { type: "user", parent_tool_use_id: null, message: { role: "user", content: "[Request interrupted by user]" } }), []);
});

test("reset forgets the cards and the plan", () => {
  const t = createTranslator({ cwd });
  run(t, full([use("t1", "Bash", {})]));
  t.reset();
  assert.deepEqual(t.closeOpen("x"), []);
  assert.deepEqual(run(t, results([["t1", "late"]])), []);
});

test("a permission-only card ends once, by its request or by a stop, never by a turn that ends well", () => {
  const t = createTranslator({ cwd });
  t.permissionCard("net", "SandboxNetworkAccess", {});
  assert.deepEqual(run(t, result()).filter((u) => u.toolCallId), []);
  assert.deepEqual(t.unfinished(null), []);
  assert.deepEqual(t.endCard("net", true), [{ sessionUpdate: "tool_call_update", toolCallId: "net", status: "completed" }]);
  assert.deepEqual([...t.endCard("net", false), ...t.closeOpen("x")], []);
});

test("a turn's calls: the unfinished ones ran; its end closes them, and another turn's stay", () => {
  let turn = "a";
  const t = createTranslator({ cwd, currentTurn: () => turn });
  run(t, full([use("a1", "Bash", {}), use("a2", "Bash", {})]), results([["a1", "ok"]]), open(0, use("half", "Bash", {})));
  turn = "b";
  run(t, full([use("b1", "Bash", {})]));
  assert.deepEqual([t.unfinished("a"), t.unfinished("b")], [["a2"], ["b1"]]);
  // A result ends no card by itself: the turns say whose end it is.
  assert.deepEqual(run(t, result()).filter((u) => u.toolCallId), []);
  assert.deepEqual(t.closeTurn("a").map((u) => [u.toolCallId, u.content[0].content.text]), [
    ["a2", "Claude ended the turn without returning a result for this tool."],
    ["half", "Claude stopped this tool call before it ran."],
  ]);
  assert.deepEqual([t.unfinished("a"), t.unfinished("b")], [[], ["b1"]]);
});

test("a card closed for good takes no later result or diff, and may not run; stopped work's calls may not either", () => {
  const t = createTranslator({ cwd });
  run(t, full([use("a", "Edit", { file_path: cwd + "/f", old_string: "a", new_string: "b" }), use("done", "Bash", {})]), results([["done", "ok"]]));
  t.closeOpen("stopped");
  assert.deepEqual(run(t, results([["a", "ran after all"]])), []);
  assert.deepEqual(t.hook({ hook_event_name: "PostToolUse", tool_use_id: "a", tool_name: "Edit", tool_response: { filePath: cwd + "/f", structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] } }), []);
  t.drop(full([use("dropped", "Bash", {})]));
  t.drop(open(0, use("streamed", "Bash", {})));
  assert.deepEqual(["a", "dropped", "streamed", "done", "unknown"].map((id) => t.refused(id)), [true, true, true, false, false]);
});

test("a task list's text: owners and blockers are not part of the subject; other text changes nothing", () => {
  const t = createTranslator({ cwd });
  const step = (id, name, input, content) => run(t, full([use(id, name, input)]), results([[id, content]])).filter((u) => u.sessionUpdate === "plan");
  const listed = step("l", "TaskList", {}, [{ type: "text", text: "#1 [pending] Fix (a) bug (bo) [blocked by #2, #3]\n#2 [completed] (all)" }]);
  assert.deepEqual(listed[0].entries.map((e) => e.content), ["Fix (a) bug", "(all)"]);
  assert.deepEqual(step("m", "TaskList", {}, "Something else"), []);
});

test("a model switch takes the window that model's result reported, else the default", () => {
  const t = createTranslator({ cwd });
  const at = (model, n) => run(t, event({ type: "message_start", message: { id: "m" + n, model, usage: { ...zero, input_tokens: n } } }))[0].size;
  at("claude-x", 1);
  run(t, result({ modelUsage: { "claude-x[1m]": { contextWindow: 200000 } } }));
  t.modelSwitched({ value: "y", resolvedModel: "claude-y" });
  assert.equal(at("claude-y", 2), 1000000);
  t.modelSwitched({ value: "x", resolvedModel: "claude-x" });
  assert.equal(at("claude-x", 3), 200000);
});

test("a call streamed by stopped work and completed after it is shown with its result, and still may not run", () => {
  const t = createTranslator({ cwd });
  t.drop(open(0, use("d", "Bash", {})));
  assert.deepEqual(run(t, full([use("d", "Bash", {})]), results([["d", "ok"]])).filter((u) => u.toolCallId).map((u) => u.status), ["pending", "completed"]);
  assert.equal(t.refused("d"), true);
});

test("Claude Code's own message about a failed request is not Claude's text: the result says it", () => {
  const synthetic = { ...full([{ type: "text", text: "Credit balance is too low" }], { model: "<synthetic>" }), error: "billing_error", is_api_error_message: true };
  assert.deepEqual(said(play(synthetic, result({ is_error: true, result: "Credit balance is too low", usage: { output_tokens: 0 } }))), []);
});

test("retries are said once a turn, from the third on, and what Anthropic answered picks the words", () => {
  const retry = (attempt, error_status = null) => system("api_retry", { attempt, max_retries: 10, error_status, error: "unknown" });
  const t = createTranslator({ cwd });
  assert.deepEqual(run(t, retry(1), retry(2)), []);
  const description = "It keeps trying for about three minutes. Stop ends the wait.";
  assert.deepEqual(run(t, retry(3), retry(4), retry(10)),
    [{ sessionUpdate: "notice", severity: "warning", title: "No answer from Anthropic yet. Claude Code is trying again (attempt 3 of 10).", description }]);
  run(t, result());
  for (const status of [429, 529]) {
    assert.equal(run(t, retry(3, status))[0].title, "Anthropic is busy. Claude Code is trying again (attempt 3 of 10).", String(status));
    run(t, result());
  }
});

test("a turn that ended badly takes the cards that only ask with it, one that ended well leaves them", () => {
  const t = createTranslator({ cwd, currentTurn: () => "a" });
  run(t, full([use("net", "SandboxNetworkAccess", { host: "example.com" }), use("confirm_1", "AskUserQuestion", {})]));
  assert.deepEqual(t.closeTurn("a"), []);
  assert.deepEqual(t.closeTurn("a", true).map((u) => [u.toolCallId, u.status]), [["net", "failed"], ["confirm_1", "failed"]]);
});
