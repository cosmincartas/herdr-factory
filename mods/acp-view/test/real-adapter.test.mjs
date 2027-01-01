// The world's realAdapter: the installed claude-agent-acp, unchanged, on the fake SDK. The replay test needs it to start a
// session and run a turn. The second test drives what the fake SDK offers besides frames, through the same adapter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeWorld } from "./world.mjs";

test("the real adapter starts a session on the fake SDK and runs a plain text turn", async (t) => {
  const w = await makeWorld({ realAdapter: true });
  t.after(() => w.stop());
  const view = await w.view();
  const hello = await view.next("hello");
  const session = hello.history.find((m) => m.t === "session") ?? (await view.next("session"));
  assert.equal(session.agent.name, "@agentclientprotocol/claude-agent-acp");
  const query = await w.sdk.query();
  assert.equal(session.sessionId, query.options.sessionId);

  view.send({ t: "prompt", text: "hi" });
  const push = await w.sdk.pushed();
  const session_id = session.sessionId, parent_tool_use_id = null;
  const usage = { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const event = (e, n) => ({ type: "stream_event", event: e, session_id, parent_tool_use_id, uuid: "00000000-0000-4000-8000-00000000001" + n });
  await w.sdk.frame(
    { ...push, session_id, isReplay: true }, // the echo of replay-user-messages: the turn starts
    { type: "system", subtype: "session_state_changed", state: "running", session_id, uuid: "00000000-0000-4000-8000-000000000001" },
    event({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], usage } }, 1),
    event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, 2),
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello." } }, 3),
    event({ type: "content_block_stop", index: 0 }, 4),
    { type: "assistant", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: "Hello." }], usage }, session_id, parent_tool_use_id, uuid: "00000000-0000-4000-8000-000000000002" },
    { type: "result", subtype: "success", is_error: false, result: "Hello.", stop_reason: "end_turn", num_turns: 1, duration_ms: 1, duration_api_ms: 1, total_cost_usd: 0.01, usage,
      modelUsage: { "claude-opus-5-6": { contextWindow: 1000000 } }, permission_denials: [], user_message_uuid: push.uuid, session_id, uuid: "00000000-0000-4000-8000-000000000003" },
    { type: "system", subtype: "session_state_changed", state: "idle", session_id, uuid: "00000000-0000-4000-8000-000000000004" },
  );
  const end = await view.next((m) => m.t === "turn_end" || m.t === "error", "end of the turn");
  assert.deepEqual([end.t, end.stopReason], ["turn_end", "end_turn"]);
  const said = view.frames.map((f) => JSON.parse(f)).filter((m) => m.t === "update" && m.update.sessionUpdate === "agent_message_chunk");
  assert.equal(said.map((m) => m.update.content.text).join(""), "Hello.");
});

test("the fake SDK's callbacks, abort, answers and calls work from a test", async (t) => {
  const w = await makeWorld({ realAdapter: true });
  t.after(() => w.stop());
  const view = await w.view();
  await view.seen("session");

  view.send({ t: "config", configId: "model", value: "haiku" });
  assert.deepEqual((await w.sdk.called("setModel")).args, ["haiku"]);

  view.send({ t: "prompt", text: "list" });
  const push = await w.sdk.pushed();
  await w.sdk.frame({ ...push, isReplay: true });
  const allowed = await w.sdk.canUseTool("Bash", { command: "ls" }, { toolUseID: "toolu_ls", suggestions: [] });
  const ask = await view.next("permission");
  view.send({ t: "permit", id: ask.id, optionId: ask.options.find((o) => o.kind === "allow_once").optionId });
  assert.equal((await allowed.returned).behavior, "allow");

  const form = await w.sdk.elicit({ serverName: "srv", message: "Name?", mode: "form", requestedSchema: { type: "object", properties: { name: { type: "string" } } } });
  const question = await view.next("question");
  view.send({ t: "answer", id: question.id, action: "accept", content: { name: "me" } });
  assert.deepEqual(await form.returned, { action: "accept", content: { name: "me" } });

  const hooked = await w.sdk.hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" }, tool_response: {}, tool_use_id: "toolu_ls" }, "toolu_ls");
  assert.ok((await hooked.returned).every((r) => r.continue === true));

  const withdrawn = await w.sdk.canUseTool("Bash", { command: "rm x" }, { toolUseID: "toolu_rm", suggestions: [] });
  await view.next("permission");
  await w.sdk.abort(withdrawn.n);
  await assert.rejects(withdrawn.returned);

  view.send({ t: "cancel" });
  await w.sdk.called("interrupt");
});
