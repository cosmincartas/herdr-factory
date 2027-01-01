// node --test mods/acp-view/test/sdk-parity.test.mjs
// One scenario through the real adapter and through the SDK agent, on the same fake SDK: the adapter's side shows that
// what is expected here is what the adapter does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeWorld, until } from "./world.mjs";

const usage = { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const echo = (push) => ({ ...push, isReplay: true });
const result = (push, more = {}) => ({ type: "result", subtype: "success", is_error: false, result: "", stop_reason: "end_turn", usage, total_cost_usd: 0.01, modelUsage: {}, permission_denials: [], parent_tool_use_id: null, uuid: "r-" + push.uuid, user_message_uuid: push.uuid, ...more });
const aborted = (push) => result(push, { subtype: "error_during_execution", is_error: true, errors: ["aborted"], terminal_reason: "aborted_tools" });
const system = (subtype, more) => ({ type: "system", subtype, uuid: "s-" + subtype, ...more });
const assistant = (uuid, content, more = {}) => ({ type: "assistant", parent_tool_use_id: null, uuid, message: { id: "msg_" + uuid, model: "claude-opus-5-6", content, usage }, ...more });
const use = (id, name, input) => ({ type: "tool_use", id, name, input });
const toolResult = (id, content, more = {}) => ({ type: "user", parent_tool_use_id: null, uuid: "t-" + id, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...more });
const start = (model, id) => ({ type: "stream_event", parent_tool_use_id: null, uuid: "e-" + id, event: { type: "message_start", message: { id, model, usage: { ...usage, input_tokens: Number(id.slice(1)) } } } });

// The bridge sends a usage update as a message of its own kind.
const messages = (view) => view.frames.map((f) => JSON.parse(f)).flatMap((m) => (m.t === "hello" ? m.history : [m.t === "usage" ? { ...m, t: "update" } : m]));
const updates = (view, kind) => messages(view).filter((m) => m.t === "update" && m.update.sessionUpdate === kind).map((m) => m.update);
const card = (view, id) => messages(view).filter((m) => m.update?.toolCallId === id).map((m) => m.update);
const ends = (view) => messages(view).filter((m) => m.t === "turn_end" || m.t === "error").map((m) => m.stopReason ?? m.text);
const option = (view, id) => messages(view).map((m) => (m.t === "session" ? m.configOptions : m.update?.configOptions)?.find((o) => o.id === id)).filter(Boolean).at(-1);

const model = (value, more = {}) => ({ value, resolvedModel: "claude-" + value + "-1", displayName: value, description: value, supportsEffort: true, supportedEffortLevels: ["low", "high", "max"], supportsAutoMode: true, ...more });
const MODELS = [model("default", { resolvedModel: "claude-opus-5-6" }), model("opus", { resolvedModel: "claude-opus-5-6" }), model("haiku", { resolvedModel: "claude-haiku-5-5" }),
  model("plain", { supportsAutoMode: false, supportedEffortLevels: ["low"] })];
const initialized = (more = {}) => ({ value: { commands: [], agents: [], models: MODELS, output_style: "default", available_output_styles: ["default"], account: {}, fast_mode_state: "off", claude_code_version: "9.9.9", ...more } });
const applied = { model: "claude-opus-5-6", effort: "high", ultracode: false };
const settings = (effective) => ({ value: { effective, provenance: {}, sources: [] } });
const report = (effective = {}, sources = []) => ({ value: { effective, sources, applied } });

async function open(t, kind, options = {}) {
  const w = await makeWorld({ ...(kind === "adapter" ? { realAdapter: true } : { factory: { acpViewAgent: "sdk" } }), ...options });
  t.after(() => w.stop());
  const view = await w.view();
  return { w, view };
}
async function session(t, kind, options) {
  const { w, view } = await open(t, kind, options);
  const hello = await view.next("hello");
  const found = hello.history.find((m) => m.t === "session") ?? (await view.next("session"));
  return { w, view, session: found };
}
async function turn(w, view, text = "go", n = 1, more = {}) {
  view.send({ t: "prompt", text, ...more });
  const push = await w.sdk.pushed(n);
  await w.sdk.frame(echo(push));
  return push;
}
// bridge.mjs can send a turn's end ahead of what it read just before from the adapter (it transforms an update first).
// So after the end, ask it for a file: it reads that once everything pending has gone out, and its answer comes after.
let asked = 0;
async function ended(view, count) {
  await until(() => ends(view).length >= count, "the end of turn " + count);
  const key = "settled-" + ++asked;
  view.send({ t: "render", key, src: "" });
  await view.seen((m) => m.t === "asset" && m.key === key, "the rest of the turn");
}

// A second message while the turn of `first` runs. The adapter hands it to Claude Code at once, and its echo ends the
// first turn; the SDK agent holds it until that turn has its result.
async function next(w, view, kind, first) {
  if (kind === "adapter") return turn(w, view, "two", 2);
  view.send({ t: "prompt", text: "two" });
  await view.seen((m) => m.t === "user" && m.text === "two", "the second message");
  await w.sdk.frame(result(first));
  const push = await w.sdk.pushed(2);
  await w.sdk.frame(echo(push));
  return push;
}

function both(name, run) {
  for (const kind of ["adapter", "sdk"]) test(`${name} (${kind})`, (t) => run(t, kind));
}

both("F1: the mode is decided again from the settings with the policy that Claude Code reports", async (t, kind) => {
  const { w, view } = await open(t, kind, { sdkAnswers: { initializationResult: initialized(), getSettings: { hold: true }, resolveSettings: settings({ permissions: { defaultMode: "bypassPermissions" } }) } });
  await w.sdk.query();
  // The fresh policy no longer names a default mode: the person's own counts again.
  await w.sdk.answer("resolveSettings", settings({ permissions: { defaultMode: "default" }, model: "opus" }).value);
  await w.sdk.answer("getSettings", report({}, [{ source: "policySettings", settings: { model: "opus" } }]).value);
  assert.deepEqual((await w.sdk.called("setPermissionMode")).args, ["default"]);
  const hello = await view.next("hello");
  const found = hello.history.find((m) => m.t === "session") ?? (await view.next("session"));
  assert.equal(found.modes.currentModeId, "default");
  assert.deepEqual(w.sdk.calls.filter((c) => c.called === "resolveSettings").at(-1).args[0].serverManagedSettings, { model: "opus" });
});

for (const [from, to, mode] of [["plain", "opus", "auto"], ["opus", "plain", "acceptEdits"]]) {
  both(`F2: an approval with auto goes by the model at the answer, ${from} to ${to}`, async (t, kind) => {
    const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized() } });
    view.send({ t: "config", configId: "model", value: from });
    await until(() => option(view, "model")?.currentValue === from, "the first model");
    view.send({ t: "mode", modeId: "plan" });
    await until(() => option(view, "mode")?.currentValue === "plan", "plan");
    await turn(w, view);
    const call = await w.sdk.canUseTool("ExitPlanMode", { plan: "p" }, { toolUseID: "toolu_p" });
    const request = await view.next("permission");
    view.send({ t: "config", configId: "model", value: to });
    await until(() => option(view, "model")?.currentValue === to, "the second model");
    view.send({ t: "permit", id: request.id, optionId: "exit-plan-auto" });
    assert.deepEqual((await call.returned).updatedPermissions, [{ type: "setMode", mode, destination: "session" }]);
  });
}

both("F3: a mode asked for while the model changes is set for the new model", async (t, kind) => {
  const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized() } });
  view.send({ t: "config", configId: "model", value: "plain" });
  await until(() => option(view, "model")?.currentValue === "plain", "plain");
  await w.sdk.hold("setModel");
  view.send({ t: "config", configId: "model", value: "opus" });
  await w.sdk.called("setModel", 2);
  view.send({ t: "mode", modeId: "auto" });
  view.send({ t: "config", configId: "effort", value: "max" }); // only the new model has it
  await w.sdk.answer("setModel", undefined);
  await until(() => option(view, "effort")?.currentValue === "max", "the effort");
  // The first switch left auto (the model has none); the mode asked for meanwhile is auto, for the new model.
  assert.deepEqual((await w.sdk.called("setPermissionMode", 2)).args, ["auto"]);
  assert.equal(option(view, "mode").currentValue, "auto");

  // And a value only the old model has is refused, and the queue goes on.
  await w.sdk.hold("setModel");
  view.send({ t: "config", configId: "model", value: "plain" });
  await w.sdk.called("setModel", 3);
  view.send({ t: "config", configId: "effort", value: "high" });
  await w.sdk.answer("setModel", undefined);
  await view.seen((m) => m.t === "notice" && /Invalid value/.test(m.text));
  view.send({ t: "mode", modeId: "default" });
  await until(() => option(view, "mode")?.currentValue === "default", "the next change");
});

both("F4: a second prompt's result settles the first at its echo, and nothing stays working", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const first = await turn(w, view, "one");
  const second = await next(w, view, kind, first);
  await w.sdk.frame(result(second), system("session_state_changed", { state: "idle" }));
  await ended(view, 2);
  assert.deepEqual(ends(view), ["end_turn", "end_turn"]);
  assert.equal(messages(view).filter((m) => m.t === "working").at(-1).working, 0);
  await w.sdk.frame(result(first));
  const third = await turn(w, view, "three", 3);
  await w.sdk.frame(result(third));
  await ended(view, 3);
  assert.deepEqual(ends(view), ["end_turn", "end_turn", "end_turn"]);
});

both("F4: a stopped prompt that the next one takes over from is cancelled, and the next one is heard", async (t, kind) => {
  const { w, view } = await session(t, kind);
  await turn(w, view, "one");
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  const second = await turn(w, view, "two", 2);
  await w.sdk.frame(system("session_state_changed", { state: "idle" }), start("claude-opus-5-6", "m1"),
    { type: "stream_event", parent_tool_use_id: null, uuid: "d", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "for two" } } }, result(second));
  await ended(view, 2);
  assert.deepEqual(ends(view), ["cancelled", "end_turn"]);
  assert.equal(updates(view, "agent_message_chunk").map((u) => u.content.text).join(""), "for two");
});

for (const [name, text, more] of [
  ["a named /clear", "/clear my session", {}], ["/reset", "/reset", {}], ["/new", "/new x", {}],
  ["/clear after a picture", "/clear", { images: [{ name: "a.png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" }] }],
]) {
  // Only the adapter refuses them: the SDK agent follows the new conversation (sdk-agent.test.mjs).
  test(`F6: ${name} does not reach Claude, and the session goes on (adapter)`, async (t) => {
    const { w, view } = await session(t, "adapter");
    view.send({ t: "prompt", text, ...more });
    await view.seen((m) => m.t === "error" && /(\+ New|new session)/.test(m.text));
    const push = await turn(w, view, "still here");
    assert.equal(push.message.content.at(-1).text, "still here");
    assert.equal(w.sdk.calls.filter((c) => c.called === "push").length, 1);
  });
}

both("F6: the person's own command of such a name runs", async (t, kind) => {
  const commands = [{ name: "new", description: "mine", argumentHint: "" }];
  const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized({ commands }), supportedCommands: { value: commands } } });
  view.send({ t: "prompt", text: "/new thing" });
  assert.equal((await w.sdk.pushed()).message.content.at(-1).text, "/new thing");
});

both("F8: Stop ends the card of a request that no result ends", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const push = await turn(w, view);
  const call = await w.sdk.canUseTool("SandboxNetworkAccess", { host: "example.com" }, { toolUseID: "toolu_net" });
  await view.next("permission");
  view.send({ t: "cancel" });
  await assert.rejects(call.returned);
  await w.sdk.frame(aborted(push));
  await ended(view, 1);
  const got = card(view, "toolu_net");
  assert.deepEqual(got.map((u) => u.status), ["pending", "failed"]);
  assert.equal(got.at(-1).content[0].content.text, "The turn was cancelled before this tool call returned a result.");
});

both("F10: a tool that ran and gave no result fails the prompt", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const push = await turn(w, view);
  await w.sdk.frame(assistant("a", [use("toolu_x", "Bash", { command: "ls" })]), result(push));
  await ended(view, 1);
  assert.match(ends(view)[0], /Claude ended the turn without returning results for tool calls: toolu_x/);
  assert.equal(card(view, "toolu_x").at(-1).status, "failed");
});

both("F11: the calls of a response Claude Code takes back end at once", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const push = await turn(w, view);
  await w.sdk.frame(assistant("u1", [use("toolu_a", "Bash", { command: "a" }), use("toolu_b", "Bash", { command: "b" })]),
    system("model_refusal_fallback", { retracted_message_uuids: ["u1"], direction: "retry", scope: "session", original_model: "claude-opus-5-6", fallback_model: "claude-opus-5-6", content: "x" }));
  await until(() => card(view, "toolu_b").at(-1)?.status === "failed", "the retraction");
  assert.match(card(view, "toolu_a").at(-1).content[0].content.text, /^Claude Code replaced the response that made this tool call/);
  // The retry takes one back that it makes again itself.
  await w.sdk.frame(assistant("u2", [use("toolu_c", "Bash", { command: "c" }), use("toolu_d", "Bash", { command: "d" })]),
    assistant("u3", [use("toolu_d", "Bash", { command: "d" })], { supersedes: ["u2"] }), toolResult("toolu_d", "ok"), result(push));
  await ended(view, 1);
  assert.equal(card(view, "toolu_c").at(-1).status, "failed");
  assert.equal(card(view, "toolu_d").at(-1).status, "completed");
  assert.deepEqual(ends(view), ["end_turn"]);
});

both("F12: the plan follows task results that are text only", async (t, kind) => {
  const { w, view } = await session(t, kind);
  await turn(w, view);
  const step = (id, name, input, content) => w.sdk.frame(assistant("a-" + id, [use(id, name, input)]), toolResult(id, content));
  const plan = () => updates(view, "plan").at(-1)?.entries.map((e) => [e.content, e.status]);
  await step("t1", "TaskCreate", { subject: "Build" }, "Task #1 created successfully: Build");
  await step("t2", "TaskUpdate", { taskId: "1", status: "deleted" }, "Failed to delete task");
  await step("t3", "TaskUpdate", { taskId: "1", status: "completed" }, "Task #1 not found");
  await step("t4", "TaskUpdate", { taskId: "1", status: "in_progress" }, "Updated task #1 status");
  await until(() => plan()?.[0]?.[1] === "in_progress", "the update");
  assert.deepEqual(plan(), [["Build", "in_progress"]]);
  await step("t5", "TaskList", {}, "#2 [completed] Test (me) [blocked by #1]\n#3 [pending] Ship");
  await until(() => plan()?.length === 2, "the list");
  assert.deepEqual(plan(), [["Test", "completed"], ["Ship", "pending"]]);
  await step("t6", "TaskList", {}, "No tasks found");
  await until(() => plan()?.length === 0, "the empty list");
});

both("F13: the settings' availableModels are the picker's ids", async (t, kind) => {
  const effective = { availableModels: ["claude-haiku-5-5"] };
  const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized(), resolveSettings: settings(effective), getSettings: report(effective) } });
  assert.deepEqual(option(view, "model").options.map((o) => o.value), ["default", "claude-haiku-5-5"]);
  view.send({ t: "config", configId: "model", value: "claude-haiku-5-5" });
  assert.deepEqual((await w.sdk.called("setModel")).args, ["claude-haiku-5-5"]);
  await until(() => option(view, "model").currentValue === "claude-haiku-5-5", "the model");
  assert.ok(option(view, "effort"), "the levels of the row it stands for");
});

both("F13: a pinned model that the allowlist lists by its own id is set at the start", async (t, kind) => {
  const effective = { availableModels: ["claude-haiku-5-5"], model: "claude-haiku-5-5" };
  const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized(), resolveSettings: settings(effective), getSettings: report(effective) } });
  assert.equal(option(view, "model").currentValue, "claude-haiku-5-5");
  assert.deepEqual((await w.sdk.called("setModel")).args, ["claude-haiku-5-5"]);
});

both("F14: the context window is the one of the model in use", async (t, kind) => {
  const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized() } });
  const size = () => updates(view, "usage_update").at(-1)?.size;
  const used = (n) => until(() => updates(view, "usage_update").at(-1)?.used === n + 2, "the usage " + n);
  const push = await turn(w, view);
  await w.sdk.frame(start("claude-opus-5-6", "m10"), result(push, { modelUsage: { "claude-opus-5-6": { contextWindow: 200000 } } }));
  await ended(view, 1);
  assert.equal(size(), 200000);
  view.send({ t: "config", configId: "model", value: "haiku" });
  await until(() => option(view, "model").currentValue === "haiku", "haiku");
  const second = await turn(w, view, "two", 2);
  await w.sdk.frame(start("claude-haiku-5-5", "m20"));
  await used(20);
  assert.equal(size(), 1000000);
  await w.sdk.frame(result(second, { modelUsage: { "claude-haiku-5-5": { contextWindow: 500000 } } }));
  await ended(view, 2);
  view.send({ t: "config", configId: "model", value: "opus" });
  await until(() => option(view, "model").currentValue === "opus", "opus");
  await turn(w, view, "three", 3);
  await w.sdk.frame(start("claude-opus-5-6", "m30"));
  await used(30);
  assert.equal(size(), 200000);
});

both("F17: a managed policy that can't be applied leaves no mode that does not ask", async (t, kind) => {
  const own = settings({ permissions: { defaultMode: "bypassPermissions" }, disableAutoMode: "disable" });
  const { w, view } = await open(t, kind, { sdkAnswers: { initializationResult: initialized(), getSettings: { hold: true }, resolveSettings: own } });
  await w.sdk.query();
  await w.sdk.fail("resolveSettings", "cannot read the policy");
  await w.sdk.answer("getSettings", report({}, [{ source: "policySettings", settings: { permissions: { defaultMode: "default" } } }]).value);
  assert.deepEqual((await w.sdk.called("setPermissionMode")).args, ["default"]);
  const hello = await view.next("hello");
  const found = hello.history.find((m) => m.t === "session") ?? (await view.next("session"));
  assert.equal(found.modes.currentModeId, "default");
});

const configured = (effective, sources = []) => ({ initializationResult: initialized(), resolveSettings: { value: { effective, provenance: {}, sources } }, getSettings: report(effective) });
const pick = async (view, configId, value) => {
  view.send({ t: "config", configId, value });
  await until(() => option(view, configId)?.currentValue === value, configId + " " + value);
};

both("F18: an id of the allowlist with a context hint keeps what its model can do", async (t, kind) => {
  const { w, view } = await session(t, kind, { sdkAnswers: configured({ availableModels: ["opus[1m]"] }) });
  await pick(view, "model", "opus[1m]");
  assert.equal(option(view, "mode").currentValue, "auto");
  assert.ok(option(view, "effort"));
  assert.equal(w.sdk.calls.some((c) => c.called === "setPermissionMode" && c.args[0] === "acceptEdits"), false);
});

const unfinished = (id) => new RegExp("Claude ended the turn without returning results for tool calls: " + id);
const idle = system("session_state_changed", { state: "idle" });
const open0 = (block) => ({ type: "stream_event", parent_tool_use_id: null, uuid: "e-open-" + block.id, event: { type: "content_block_start", index: 0, content_block: block } });

both("F19: a call without a result fails the prompt that opened it, also when the next one takes over", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const first = await turn(w, view, "one");
  await w.sdk.frame(assistant("a", [use("toolu_a", "Bash", { command: "ls" })]));
  const second = await next(w, view, kind, first);
  await w.sdk.frame(result(second), idle);
  await ended(view, 2);
  assert.match(ends(view)[0], unfinished("toolu_a"));
  assert.equal(ends(view)[1], "end_turn");
  assert.equal(card(view, "toolu_a").at(-1).status, "failed");
});

both("F19: a call that only streamed closes at its turn's end, and the prompt succeeds", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const first = await turn(w, view, "one");
  await w.sdk.frame(open0(use("toolu_s", "Bash", {})));
  const second = await next(w, view, kind, first);
  await w.sdk.frame(result(second), idle);
  await ended(view, 2);
  assert.deepEqual(ends(view), ["end_turn", "end_turn"]);
  assert.equal(card(view, "toolu_s").at(-1).status, "failed");
});

both("F20: a switch of model queued behind a setting that hangs does not stall the stop", async (t, kind) => {
  const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized() } });
  const push = await turn(w, view);
  await w.sdk.hold("setPermissionMode");
  view.send({ t: "config", configId: "mode", value: "plan" });
  await w.sdk.called("setPermissionMode");
  await w.sdk.frame(system("model_refusal_fallback", { direction: "retry", scope: "session", original_model: "claude-opus-5-6", fallback_model: "claude-haiku-5-5", content: "x" }));
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.frame(aborted(push), idle);
  await ended(view, 1);
  assert.deepEqual(ends(view), ["cancelled"]);
});

both("F21: a permission that stopped work asks for late is denied, and the next prompt's is asked", async (t, kind) => {
  const { w, view } = await session(t, kind);
  view.send({ t: "prompt", text: "one" });
  const first = await w.sdk.pushed(1);
  view.send({ t: "cancel" });
  await ended(view, 1);
  await w.sdk.frame(echo(first), assistant("a", [use("toolu_a", "Bash", { command: "rm a" })]));
  await turn(w, view, "two", 2);
  const late = await w.sdk.canUseTool("Bash", { command: "rm a" }, { toolUseID: "toolu_a" });
  assert.equal((await late.returned).behavior, "deny");
  await w.sdk.frame(assistant("b", [use("toolu_b", "Bash", { command: "ls" })]));
  const call = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_b" });
  view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "allow-once" });
  assert.equal((await call.returned).behavior, "allow");
  assert.equal(messages(view).filter((m) => m.t === "permission").length, 1);
});

both("F22: a model that managed settings deny does not come back with the allowlist", async (t, kind) => {
  const managed = { availableModels: ["claude-haiku-5-5"], deniedModels: ["haiku"] };
  const answers = configured(managed, [{ source: "managed", settings: managed }]);
  const { view } = await session(t, kind, { sdkAnswers: { ...answers, initializationResult: initialized({ models: [MODELS[0]] }) } });
  assert.deepEqual(option(view, "model").options.map((o) => o.value), ["default"]);
});

both("F23: a late result does not reopen a card that a stop closed", async (t, kind) => {
  const { w, view } = await session(t, kind);
  await turn(w, view, "one");
  await w.sdk.frame(assistant("a", [use("toolu_a", "Bash", { command: "ls" })]));
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  const second = await turn(w, view, "two", 2);
  await ended(view, 1);
  await w.sdk.frame(toolResult("toolu_a", "ran after all"), result(second), idle);
  await ended(view, 2);
  assert.deepEqual(ends(view), ["cancelled", "end_turn"]);
  assert.deepEqual(card(view, "toolu_a").map((u) => u.status).filter(Boolean), ["pending", "failed"]);
});

both("F24: a late result of another model leaves the window of the one in use", async (t, kind) => {
  const { w, view } = await session(t, kind, { sdkAnswers: { initializationResult: initialized() } });
  const window = (model, size) => ({ [model]: { contextWindow: size, inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
  const last = () => updates(view, "usage_update").at(-1);
  const first = await turn(w, view, "one");
  await w.sdk.frame(start("claude-opus-5-6", "m1"), result(first, { modelUsage: window("claude-opus-5-6", 1000000) }), idle);
  await ended(view, 1);
  await pick(view, "model", "haiku");
  const second = await turn(w, view, "two", 2);
  await w.sdk.frame(start("claude-haiku-5-5", "m2"), result(second, { modelUsage: window("claude-haiku-5-5", 500000) }), idle);
  await ended(view, 2);
  const third = await turn(w, view, "three", 3);
  await w.sdk.frame(result(first, { modelUsage: window("claude-opus-5-6", 200000) }), start("claude-haiku-5-5", "m3"));
  await until(() => last().used === 5, "the usage of the third turn");
  assert.equal(last().size, 500000);
  await w.sdk.frame(result(third), idle);
  await ended(view, 3);
  assert.equal(last().size, 500000);
});

// A local command (/context) answers with no echo, and its result need not name it.
both("a result that names nothing and comes before any echo is the waiting prompt's", async (t, kind) => {
  const { w, view } = await session(t, kind);
  view.send({ t: "prompt", text: "/context" });
  const push = await w.sdk.pushed(1);
  const { user_message_uuid, ...unnamed } = result(push);
  await w.sdk.frame(unnamed, idle);
  await ended(view, 1);
  assert.deepEqual(ends(view), ["end_turn"]);
});

// Until the next prompt is taken up, what comes is of the work the stop ended: it is not shown and may not run a tool.
both("after a stop ended the turn, output and requests before the next prompt is taken up are denied", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const first = await turn(w, view, "one");
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.frame(aborted(first), idle);
  await ended(view, 1);
  await w.sdk.frame(assistant("late", [use("toolu_late", "Bash", { command: "rm late" })]));
  const call = await w.sdk.canUseTool("Bash", { command: "rm late" }, { toolUseID: "toolu_late" });
  assert.equal((await call.returned).behavior, "deny");
  assert.deepEqual(card(view, "toolu_late"), []);
  // The next prompt is served as usual.
  const second = await turn(w, view, "two", 2);
  await w.sdk.frame(assistant("next", [use("toolu_next", "Bash", { command: "ls" })]));
  const asked = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_next" });
  view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "allow-once" });
  assert.equal((await asked.returned).behavior, "allow");
  await w.sdk.frame(toolResult("toolu_next", "ok"), result(second), idle);
  await ended(view, 2);
  assert.deepEqual(ends(view), ["cancelled", "end_turn"]);
});

both("a call that was only streamed, outside any turn, ends when Claude Code goes idle", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const first = await turn(w, view, "one");
  await w.sdk.frame(result(first), idle);
  await ended(view, 1);
  await w.sdk.frame(open0(use("toolu_half", "Bash", {})), idle);
  await until(() => card(view, "toolu_half").at(-1)?.status === "failed", "the end of the card");
});

both("a late result of an ended turn leaves the calls made since to their results", async (t, kind) => {
  const { w, view } = await session(t, kind);
  const first = await turn(w, view, "one");
  await w.sdk.frame(result(first), idle);
  await ended(view, 1);
  await w.sdk.frame(assistant("bg", [use("toolu_bg", "Bash", { command: "ls" })]), result(first), toolResult("toolu_bg", "ok"));
  await until(() => card(view, "toolu_bg").at(-1)?.status === "completed", "the result of the call");
});

// Claude Code's follow-up after a stop, such as when a background command of an earlier turn ends (F25).
const marker = system("init", { capabilities: ["request_marker_lists_v1"] });
const requesting = (...user_message_uuids) => system("status", { status: "requesting", user_message_uuids });
const own = () => {
  const msg = assistant("own", [{ type: "text", text: "done" }, use("toolu_own", "Bash", { command: "ls" })]);
  return { ...msg, message: { ...msg.message, role: "assistant" } }; // the adapter shows text without a role as the person's
};
const said = (view) => updates(view, "agent_message_chunk").map((u) => u.content.text);
async function stopped(t, kind, first = marker) {
  const { w, view } = await session(t, kind);
  const push = await turn(w, view, "one");
  await w.sdk.frame(first);
  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
  await w.sdk.frame(aborted(push), idle);
  await ended(view, 1);
  await w.sdk.frame(assistant("tail", [use("toolu_tail", "Bash", { command: "rm tail" })]));
  return { w, view, push };
}
const ask = (w, id, command) => w.sdk.canUseTool("Bash", { command }, { toolUseID: id });
async function settle(view) {
  view.send({ t: "render", key: "now", src: "" });
  await view.seen((m) => m.t === "asset" && m.key === "now", "what was read");
}

both("F25: after a stop, a request that serves no stopped prompt is shown and asked for", async (t, kind) => {
  const { w, view, push } = await stopped(t, kind);
  await w.sdk.frame(requesting(), own());
  const call = await ask(w, "toolu_own", "ls");
  view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "allow-once" });
  assert.equal((await call.returned).behavior, "allow");
  await settle(view);
  assert.deepEqual(said(view), ["done"]);

  // What is still the stopped work's stays out.
  await w.sdk.frame(toolResult("toolu_tail", "late"), result(push));
  const late = await ask(w, "toolu_tail", "rm tail");
  assert.equal((await late.returned).behavior, "deny");
  await settle(view);
  assert.deepEqual(card(view, "toolu_tail"), []);
  assert.equal(messages(view).filter((m) => m.t === "permission").length, 1);
  assert.deepEqual(ends(view), ["cancelled"]);
});

// A Stop between a turn's result and the idle that trails it: that idle is owed, and the next run is new work.
const run = system("session_state_changed", { state: "running" });
const interrupts = (w) => w.sdk.calls.filter((c) => c.called === "interrupt").length;
for (const [what, stops] of [["a turn that ended well", 1], ["a stopped turn's result, for a second Stop", 2]]) {
  both(`F25: after a Stop that overtakes the idle of ${what}, Claude Code's next run is shown and asked for`, async (t, kind) => {
    const { w, view } = await session(t, kind);
    const push = await turn(w, view, "one");
    await w.sdk.frame(marker, run);
    if (stops === 2) {
      view.send({ t: "cancel" });
      await w.sdk.called("interrupt");
    }
    await w.sdk.frame(stops === 2 ? aborted(push) : result(push));
    await ended(view, 1);
    view.send({ t: "cancel" });
    await until(() => interrupts(w) === stops, "the Stop");
    await w.sdk.frame(idle, run, requesting(), own());
    const call = await ask(w, "toolu_own", "ls");
    await settle(view);
    assert.deepEqual(said(view), ["done"]);
    view.send({ t: "permit", id: (await view.next("permission")).id, optionId: "allow-once" });
    assert.equal((await call.returned).behavior, "allow");
    assert.deepEqual(ends(view), [stops === 2 ? "cancelled" : "end_turn"]);
  });
}

for (const [what, first, served] of [["that serves the stopped prompt", marker, (push) => [push.uuid]], ["of a Claude Code without the marker", system("init", { capabilities: [] }), () => []]]) {
  both(`F25: after a stop, a request ${what} stays dropped and denied`, async (t, kind) => {
    const { w, view, push } = await stopped(t, kind, first);
    await w.sdk.frame(requesting(...served(push)), own());
    const call = await ask(w, "toolu_own", "ls");
    assert.equal((await call.returned).behavior, "deny");
    await settle(view);
    assert.deepEqual(said(view), []);
    assert.deepEqual(card(view, "toolu_own"), []);
  });
}
