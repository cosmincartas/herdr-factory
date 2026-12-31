// node --test mods/acp-view/test/sdk-turns.test.mjs
// How each prompt ends, as the adapter ends it (result-end.js, the consumer and cancel of v1/acp-agent.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CANCELLED_CARD, createTurns, EXITED } from "../bridge/sdk-turns.mjs";

const echo = (uuid) => ({ type: "user", isReplay: true, uuid });
const life = (command_uuid, state) => ({ type: "command_lifecycle", command_uuid, state });
const idle = { type: "system", subtype: "session_state_changed", state: "idle" };
const running = { type: "system", subtype: "session_state_changed", state: "running" };
const usage = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 };
const counted = { inputTokens: 1, outputTokens: 2, cachedReadTokens: 3, cachedWriteTokens: 4, totalTokens: 10 };
const result = (uuid, more = {}) => ({ type: "result", subtype: "success", is_error: false, result: "", stop_reason: "end_turn", usage, permission_denials: [], ...(uuid ? { user_message_uuid: uuid } : {}), ...more });
const settled = (effects) => effects.filter((e) => e.do === "resolve" || e.do === "reject").map((e) => [e.uuid, e.do === "resolve" ? e.outcome.stopReason : e.error.message]);
const active = (...uuids) => {
  const turns = createTurns();
  for (const u of uuids) turns.add(u);
  turns.frame(echo(uuids[0]));
  return turns;
};

test("a result settles the turn it names, once", () => {
  const turns = active("a");
  assert.deepEqual(turns.frame(result("a")), [{ do: "resolve", uuid: "a", outcome: { stopReason: "end_turn", usage: counted } }]);
  assert.deepEqual(turns.frame(result("a")), []);
  assert.deepEqual(turns.frame(idle), []);
});

test("what a result means", () => {
  const cases = [
    [{ stop_reason: "refusal", is_error: true }, "refusal"],
    [{ stop_reason: "max_tokens" }, "max_tokens"],
    [{ is_error: true, result: "API Error: 500" }, "API Error: 500"],
    [{ is_error: true, result: "Not logged in · Please run /login" }, "Not logged in · Please run /login"],
    [{ is_error: true, terminal_reason: "completed", permission_denials: [{ auto_mode_unchecked: {} }] }, "end_turn"],
    [{ subtype: "error_during_execution", is_error: true, errors: ["a", "b"] }, "a, b"],
    [{ subtype: "error_during_execution", is_error: false, errors: [] }, "end_turn"],
    [{ subtype: "error_max_turns", is_error: false, errors: [] }, "max_turn_requests"],
    [{ subtype: "error_max_budget_usd", is_error: true, errors: [] }, "error_max_budget_usd"],
  ];
  for (const [more, expected] of cases) assert.deepEqual(settled(active("a").frame(result("a", more))), [["a", expected]], JSON.stringify(more));
});

test("two prompts are each settled once, in the order of their turns", () => {
  const turns = active("a", "b");
  assert.deepEqual(settled(turns.frame(result("a"))), [["a", "end_turn"]]);
  // The idle of the first result can come after the second turn has started: it is not the second's.
  turns.frame(echo("b"));
  assert.deepEqual(turns.frame(idle), []);
  assert.deepEqual(settled(turns.frame(result("b"))), [["b", "end_turn"]]);
});

test("one result for prompts Claude Code took together settles both", () => {
  const turns = active("a", "b");
  turns.frame(echo("b"));
  assert.deepEqual(settled(turns.frame(result(null, { user_message_uuids: ["a", "b"] }))), [["a", "end_turn"], ["b", "end_turn"]]);
});

test("work Claude Code did on its own settles nothing", () => {
  const turns = active("a");
  assert.deepEqual(turns.frame(result("other", { origin: { kind: "task-notification" } })), []);
  assert.deepEqual(settled(turns.frame(result("a"))), [["a", "end_turn"]]);
});

test("stop: a waiting prompt ends at once, a running one at its result, and nothing stays stopped", () => {
  const turns = active("a", "b");
  const out = turns.stop();
  assert.deepEqual(settled(out), [["b", "cancelled"]]);
  assert.deepEqual(out.filter((e) => e.do === "interrupt"), [{ do: "interrupt", queued: true }]);
  assert.ok(out.some((e) => e.do === "arm" && e.uuid === "a"));
  assert.equal(turns.dropping(), true);
  const end = turns.frame(result("a", { subtype: "error_during_execution", is_error: true, errors: ["aborted"] }));
  assert.deepEqual(end.map((e) => e.do), ["disarm", "close-cards", "resolve"]);
  assert.equal(end[1].text, CANCELLED_CARD);
  assert.equal(end[2].outcome.stopReason, "cancelled");
  assert.equal(turns.dropping(), false);
  turns.add("c");
  turns.frame(echo("c"));
  assert.deepEqual(settled(turns.frame(result("c"))), [["c", "end_turn"]]);
});

test("a stopped prompt that Claude Code runs after all is interrupted again, and its result is nobody else's", () => {
  const turns = createTurns();
  turns.add("a");
  assert.deepEqual(settled(turns.stop()), [["a", "cancelled"]]);
  turns.add("b");
  assert.deepEqual(turns.frame(life("a", "started")), [{ do: "interrupt", queued: false }]);
  assert.equal(turns.dropping(), true);
  // Its echo does not interrupt twice.
  assert.deepEqual(turns.frame(echo("a")), []);
  assert.deepEqual(turns.frame(result("a")), []);
  assert.equal(turns.dropping(), false);
  turns.frame(echo("b"));
  assert.deepEqual(settled(turns.frame(result("b"))), [["b", "end_turn"]]);
});

test("a message Claude Code drops is cancelled", () => {
  const turns = createTurns();
  turns.add("a");
  assert.deepEqual(settled(turns.frame(life("a", "cancelled"))), [["a", "cancelled"]]);
});

test("a stopped turn without a result is taken as cancelled, and a late one changes nothing", () => {
  const turns = active("a");
  turns.stop();
  assert.deepEqual(settled(turns.overdue("a")), [["a", "cancelled"]]);
  assert.deepEqual(turns.frame(result("a")), []);
  assert.deepEqual(turns.overdue("a"), []);
});

test("the idle without a result fails the running turn, and ends a stopped one", () => {
  assert.deepEqual(settled(active("a").frame(idle)), [["a", "Claude ended the turn without a result."]]);
  const stopped = active("a");
  stopped.stop();
  assert.deepEqual(settled(stopped.frame(idle)), [["a", "cancelled"]]);
  // A waiting prompt is not failed: the idle may come before Claude Code reads it.
  const waiting = createTurns();
  waiting.add("a");
  assert.deepEqual(waiting.frame(idle), []);
});

test("a new run means every earlier idle has come", () => {
  const turns = active("a");
  turns.frame(result("a"));
  turns.frame(running);
  turns.add("b");
  turns.frame(echo("b"));
  assert.deepEqual(settled(turns.frame(idle)), [["b", "Claude ended the turn without a result."]]);
});

test("when Claude Code is gone, every prompt ends once", () => {
  const turns = active("a", "b");
  assert.deepEqual(settled(turns.ended()), [["a", EXITED], ["b", EXITED]]);
  assert.deepEqual(turns.ended(), []);
  const stopped = active("a");
  stopped.stop();
  assert.deepEqual(settled(stopped.ended()), [["a", "cancelled"]]);
});

test("stop without a turn settles nothing", () => {
  assert.deepEqual(createTurns().stop(), [{ do: "interrupt", queued: true }]);
});

test("keeping to plan stops the turn without an interrupt of its own", () => {
  const turns = active("a");
  turns.keepPlanning();
  assert.deepEqual(settled(turns.frame(result("a", { subtype: "error_during_execution", is_error: true, errors: ["x"] }))), [["a", "cancelled"]]);
});
