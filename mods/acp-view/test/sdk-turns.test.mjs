// node --test mods/acp-view/test/sdk-turns.test.mjs
// How each prompt ends, as the adapter ends it (result-end.js, the consumer and cancel of v1/acp-agent.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CANCELLED_CARD, createTurns, STOP_MS } from "../bridge/sdk-turns.mjs";

const GONE = "Claude Code ended unexpectedly";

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
  assert.deepEqual(turns.frame(result("a")), [{ do: "close-turn", uuid: "a" }, { do: "resolve", uuid: "a", outcome: { stopReason: "end_turn", usage: counted } }]);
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

test("prompts Claude Code took together end once each: the first at the second's echo, as with the adapter", () => {
  const together = result(null, { user_message_uuids: ["a", "b"] });
  const turns = active("a", "b");
  assert.deepEqual(settled(turns.frame(echo("b"))), [["a", "end_turn"]]);
  assert.deepEqual(settled(turns.frame(together)), [["b", "end_turn"]]);
  // Neither echoed: the one result ends both.
  const unheard = createTurns();
  unheard.add("a");
  unheard.add("b");
  assert.deepEqual(settled(unheard.frame(together)), [["a", "end_turn"], ["b", "end_turn"]]);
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
  assert.equal(turns.stopping(), false);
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
  assert.equal(turns.stopping(), false);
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

test("when Claude Code is gone, every prompt ends once, with what is said about the end", () => {
  const turns = active("a", "b");
  assert.deepEqual(settled(turns.ended(GONE)), [["a", GONE], ["b", GONE]]);
  assert.deepEqual(turns.ended(GONE), []);
  const stopped = active("a");
  stopped.stop();
  assert.deepEqual(settled(stopped.ended(GONE)), [["a", "cancelled"]]);
});

test("stop without a turn settles nothing", () => {
  assert.deepEqual(createTurns().stop(), [{ do: "interrupt", queued: true }]);
});

test("keeping to plan stops the turn without an interrupt of its own", () => {
  const turns = active("a");
  turns.keepPlanning();
  assert.deepEqual(settled(turns.frame(result("a", { subtype: "error_during_execution", is_error: true, errors: ["x"] }))), [["a", "cancelled"]]);
});

test("a second prompt's echo ends the first turn, and its late result is nobody's", () => {
  const turns = active("a", "b");
  const none = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 0 };
  assert.deepEqual(turns.frame(echo("b")), [{ do: "close-turn", uuid: "a" }, { do: "resolve", uuid: "a", outcome: { stopReason: "end_turn", usage: none } }]);
  assert.equal(turns.foreign(result("a")), true);
  assert.deepEqual(turns.frame(result("a", { subtype: "error_during_execution", is_error: true, errors: ["late"] })), []);
  assert.deepEqual(settled(turns.frame(result("b"))), [["b", "end_turn"]]);
});

test("a stopped turn handed off at the next echo is cancelled, and its idle is not the next one's", () => {
  const turns = active("a");
  turns.stop();
  turns.add("b");
  assert.deepEqual(settled(turns.frame(echo("b"))), [["a", "cancelled"]]);
  assert.equal(turns.dropping(), false);
  assert.deepEqual(turns.frame(idle), []);
  assert.deepEqual(settled(turns.frame(result("b"))), [["b", "end_turn"]]);
});

test("a result for the second prompt alone, without its echo, ends the first too", () => {
  const turns = active("a");
  turns.add("b");
  assert.deepEqual(settled(turns.frame(result("b"))), [["a", "end_turn"], ["b", "end_turn"]]);
});

for (const [name, over] of [["an idle", [idle]], ["the next message's echo", [echo("b")]], ["its late result", [result("a")]]]) {
  test("after a stop that timed out, " + name + " ends the silence", () => {
    const turns = active("a");
    turns.stop();
    turns.overdue("a");
    assert.equal(turns.dropping(), true);
    turns.add("b");
    for (const frame of over) turns.frame(frame);
    assert.equal(turns.stopping(), false);
    turns.frame(echo("b"));
    assert.deepEqual(turns.frame(result("a")), []);
    assert.equal(turns.dropping(), false);
    assert.deepEqual(turns.frame(life("a", "started")), []);
    assert.deepEqual(settled(turns.frame(result("b"))), [["b", "end_turn"]]);
  });
}

test("a turn that ends well with calls that gave no result fails once, at its result or at the hand-off", () => {
  const missing = (uuid) => (uuid === "a" ? ["t1", "t2"] : []);
  const failed = ["a", "Claude ended the turn without returning results for tool calls: t1, t2"];
  assert.deepEqual(settled(active("a").frame(result("a"), missing)), [failed]);
  const turns = active("a");
  turns.add("b");
  const handed = turns.frame(echo("b"), missing);
  assert.deepEqual([handed[0], settled(handed)], [{ do: "close-turn", uuid: "a", failed: true }, [failed]]);
  assert.deepEqual(active("a").frame(result("a"), missing)[0], { do: "close-turn", uuid: "a", failed: true });
  assert.deepEqual(settled(turns.frame(result("b"), missing)), [["b", "end_turn"]]);
  assert.deepEqual(settled(active("a").frame(result("a", { stop_reason: "max_tokens" }), missing)), [["a", "max_tokens"]]);
  const stopped = active("a");
  stopped.stop();
  assert.deepEqual(settled(stopped.frame(result("a"), missing)), [["a", "cancelled"]]);
});

test("a result that names nothing, with none running, is the first waiting turn's, unless a cancelled message may have made it", () => {
  const bare = () => { const { user_message_uuid, ...rest } = result("x"); return rest; };
  const turns = createTurns();
  turns.add("a");
  turns.add("b");
  assert.deepEqual(settled(turns.frame(bare())), [["a", "end_turn"]]);
  turns.stop(); // b waits, so it is cancelled, and Claude Code may still answer it
  turns.add("c");
  assert.deepEqual(turns.frame(bare()), []);
  assert.deepEqual(settled(turns.frame(bare())), [["c", "end_turn"]]);
});

test("a call belongs to the running turn, else to the one that waits first", () => {
  const turns = createTurns();
  assert.equal(turns.current(), null);
  turns.add("a");
  turns.add("b");
  assert.equal(turns.current(), "a");
  turns.frame(echo("b"));
  assert.equal(turns.current(), "b");
});

test("from a stop until a prompt sent since is taken up, what comes is the stopped work's", () => {
  const turns = active("a");
  turns.stop();
  turns.frame(result("a"));
  assert.deepEqual([turns.stopping(), turns.dropping()], [false, true]);
  turns.add("b");
  assert.equal(turns.dropping(), true);
  turns.frame(echo("b"));
  assert.equal(turns.dropping(), false);
  // A local command gets no echo: its result takes it up.
  turns.frame(result("b"));
  turns.stop();
  turns.add("c");
  turns.frame(result("c"));
  assert.equal(turns.dropping(), false);
});

test("a cancelled message that an idle has passed takes no later result", () => {
  const { user_message_uuid, ...bare } = result("x");
  const turns = createTurns();
  turns.add("a");
  turns.stop(); // Claude Code drops "a", and says nothing about it
  turns.frame(idle);
  turns.add("b");
  assert.deepEqual(settled(turns.frame(bare)), [["b", "end_turn"]]);
  // Should it run after all, it is still interrupted.
  assert.deepEqual(turns.frame(echo("a")), [{ do: "interrupt", queued: false }]);
});

const init = (...capabilities) => ({ type: "system", subtype: "init", capabilities });
const marked = init("request_marker_lists_v1");
const requesting = (...user_message_uuids) => ({ type: "system", subtype: "status", status: "requesting", user_message_uuids });
// A stopped prompt "a" whose result and idle have come.
const stoppedTurn = (first = marked) => {
  const turns = active("a");
  turns.frame(first);
  turns.frame(running);
  turns.stop();
  turns.frame(result("a"));
  turns.frame(idle);
  return turns;
};

test("after a stop, a request that serves no stopped prompt is new work", () => {
  const turns = stoppedTurn();
  assert.equal(turns.dropping(), true);
  turns.frame(requesting("a"));
  assert.equal(turns.dropping(), true);
  turns.frame(requesting());
  assert.equal(turns.dropping(), false);
});

test("without the request marker, only the next prompt ends the silence", () => {
  const turns = stoppedTurn(init());
  turns.frame(requesting());
  assert.equal(turns.dropping(), true);
});

test("a request is not new work while the stopped work may still run", () => {
  const unended = active("a");
  unended.frame(marked);
  unended.stop();
  unended.frame(requesting());
  assert.equal(unended.dropping(), true);

  unended.overdue("a"); // given up on, and nothing says that it ended
  unended.frame(requesting());
  assert.equal(unended.dropping(), true);

  const waiting = createTurns();
  waiting.add("a");
  waiting.frame(marked);
  waiting.stop(); // Claude Code has not said that it dropped "a"
  waiting.frame(requesting());
  assert.equal(waiting.dropping(), true);
  waiting.frame(life("a", "cancelled"));
  waiting.frame(requesting());
  assert.equal(waiting.dropping(), false);

  // Claude Code's own work, which no prompt stands for.
  const own = createTurns();
  own.frame(marked);
  own.frame(running);
  own.stop();
  own.frame(requesting());
  assert.equal(own.dropping(), true);
  own.frame(idle);
  own.frame(requesting());
  assert.equal(own.dropping(), false);
});

test("a run that follows an idle seen after the Stop is new work, though that idle was owed to the result before", () => {
  // A result, then a Stop ahead of the idle that trails it.
  const overtaken = () => {
    const turns = active("a");
    turns.frame(marked);
    turns.frame(running);
    turns.frame(result("a"));
    turns.stop();
    return turns;
  };
  const silent = (turns) => {
    turns.frame(requesting());
    return turns.dropping();
  };
  const next = overtaken();
  next.frame(idle);
  assert.equal(silent(next), true); // the owed idle alone can trail into other work
  next.frame(running);
  assert.equal(silent(next), false);

  // A Stop in that new run: what it stops stays silent, also after a wait for an answer, until it is over.
  const again = overtaken();
  again.frame(idle);
  again.frame(running);
  again.stop();
  assert.equal(silent(again), true);
  again.frame({ ...running, state: "requires_action" });
  again.frame(running);
  assert.equal(silent(again), true);
  again.frame(idle);
  assert.equal(silent(again), false);

  // A wait for an answer is no new run.
  const waited = overtaken();
  waited.frame({ ...running, state: "requires_action" });
  waited.frame(running);
  assert.equal(silent(waited), true);
});

test("a request that serves a prompt sent since the stop is not work of Claude Code's own: its echo takes it up", () => {
  const turns = stoppedTurn();
  turns.add("b");
  turns.frame(requesting("b"));
  assert.equal(turns.dropping(), true);
  turns.frame(requesting()); // Claude Code's own, ahead of "b"
  assert.equal(turns.dropping(), false);
});

test("a cancelled message that an earlier window left silent does not hold up a later one", () => {
  const turns = createTurns();
  turns.add("a");
  turns.frame(marked);
  turns.stop(); // Claude Code drops "a", and says nothing about it
  turns.add("b");
  turns.frame(echo("b"));
  turns.stop();
  turns.frame(result("b"));
  turns.frame(requesting());
  assert.equal(turns.dropping(), false);
});

// --- held prompts, and the turns Claude starts itself (probe P5, P6, P7) ------------------------------------------

const requiresAction = { type: "system", subtype: "session_state_changed", state: "requires_action" };
// The result of a turn Claude Code started itself: it names no prompt.
const ownResult = (more = {}) => result(null, { origin: { kind: "task-notification" }, ...more });
const sent = (effects) => effects.filter((e) => e.do === "send").map((e) => e.uuid);
const works = (effects) => effects.filter((e) => e.do === "work").map((e) => e.work);
const feed = (turns, ...frames) => frames.flatMap((f) => turns.frame(f));

test("a prompt sent during a turn waits for its result, one at a time, and is no turn until it is sent", () => {
  const turns = createTurns();
  assert.deepEqual(sent(turns.add("a")), ["a"]);
  assert.deepEqual(sent(turns.add("b")), []);
  assert.deepEqual(sent(turns.add("c")), []);
  assert.deepEqual(sent(feed(turns, running, echo("a"))), []);
  assert.equal(turns.current(), "a");
  const first = turns.frame(result("a"));
  assert.deepEqual([settled(first), sent(first)], [[["a", "end_turn"]], ["b"]]);
  assert.equal(turns.current(), "b");
  turns.frame(echo("b"));
  const second = turns.frame(result("b"));
  assert.deepEqual([settled(second), sent(second)], [[["b", "end_turn"]], ["c"]]);
  assert.deepEqual(settled(feed(turns, echo("c"), result("c"))), [["c", "end_turn"]]);
});

test("a result that names nothing is never a held prompt's", () => {
  const turns = createTurns();
  turns.add("a");
  turns.add("b");
  const out = turns.frame(result(null));
  assert.deepEqual([settled(out), sent(out)], [[["a", "end_turn"]], ["b"]]);
});

test("the next held prompt goes out however the turn before it ends", () => {
  for (const over of [result("a", { is_error: true, result: "API Error: 500" }), idle, life("a", "cancelled")]) {
    const turns = createTurns();
    turns.add("a");
    turns.add("b");
    if (over.type !== "command_lifecycle") turns.frame(echo("a"));
    assert.deepEqual(sent(turns.frame(over)), ["b"], JSON.stringify(over));
  }
});

test("stop cancels a held prompt, which Claude Code never saw", () => {
  const turns = active("a");
  turns.add("b");
  assert.deepEqual(settled(turns.stop()), [["b", "cancelled"]]);
  // Nothing of it is left to interrupt or to send.
  assert.deepEqual(turns.frame(life("b", "started")), []);
  const end = turns.frame(result("a"));
  assert.deepEqual([settled(end), sent(end)], [[["a", "cancelled"]], []]);
});

test("a stopped turn that still waits for its result holds nothing back", () => {
  const turns = active("a");
  turns.stop();
  assert.deepEqual(sent(turns.add("b")), ["b"]);
});

test("after a background command, Claude's own turn: idle, running, init, result, idle", () => {
  const turns = createTurns();
  turns.add("a");
  assert.deepEqual(works(feed(turns, running, echo("a"))), []);
  assert.deepEqual(works(turns.frame(result("a"))), ["background"]); // the idle trails the result
  assert.deepEqual(works(turns.frame(idle)), ["none"]);
  assert.deepEqual(works(turns.frame(running)), ["turn"]);
  assert.deepEqual(works(turns.frame(init())), []);
  assert.deepEqual(works(turns.frame(ownResult())), ["background"]);
  assert.deepEqual(works(turns.frame(idle)), ["none"]);
});

test("a background agent holds the state: no turn until init, and a prompt goes at once", () => {
  const turns = createTurns();
  turns.add("a");
  feed(turns, running, echo("a"));
  assert.deepEqual(works(turns.frame(result("a"))), ["background"]);
  assert.deepEqual(turns.frame({ ...init(), parent_tool_use_id: "t1" }), []);
  assert.deepEqual(sent(turns.add("b")), ["b"]);
  assert.deepEqual(works(feed(turns, echo("b"), result("b"))), ["none", "background"]);
  assert.deepEqual(works(turns.frame(init())), ["turn"]);
  assert.deepEqual(works(turns.frame(ownResult())), ["background"]);
  assert.deepEqual(works(turns.frame(idle)), ["none"]);
});

test("a prompt sent during Claude's own turn goes out at its result", () => {
  const turns = createTurns();
  turns.frame(running);
  assert.deepEqual(turns.add("b"), []);
  assert.equal(turns.current(), null); // the calls of Claude's own turn are no prompt's
  const out = turns.frame(ownResult());
  assert.deepEqual([settled(out), sent(out), works(out)], [[], ["b"], ["none"]]);
  assert.deepEqual(settled(feed(turns, idle, echo("b"), result("b"))), [["b", "end_turn"]]);
});

test("a follow-up that starts right after a prompt's result, with no state change, is a turn", () => {
  const turns = createTurns();
  turns.add("a");
  feed(turns, running, echo("a"), result("a"));
  assert.deepEqual(works(turns.frame(init())), ["turn"]);
});

test("the start of a prompt's own turn is no turn of Claude's own", () => {
  const turns = createTurns();
  turns.add("a");
  assert.deepEqual(works(feed(turns, running, init(), echo("a"))), []);
});

test("running again after a wait for an answer is no new turn", () => {
  const turns = createTurns();
  turns.add("a");
  feed(turns, running, echo("a"), result("a"));
  // A background agent asks the person.
  assert.deepEqual(works(feed(turns, requiresAction, running)), []);
  assert.deepEqual(sent(turns.add("b")), ["b"]);
});

test("Claude's own turn never stays: an idle, a result and the process's end each end it", () => {
  const owed = active("a");
  owed.frame(result("a")); // its idle is still to come
  assert.deepEqual(works(owed.frame(init())), ["turn"]);
  assert.deepEqual(works(owed.frame(idle)), ["none"]);

  const died = createTurns();
  died.frame(running);
  died.add("b");
  const out = died.ended(GONE);
  assert.deepEqual([settled(out), works(out)], [[["b", GONE]], ["none"]]);
});

test("a turn of Claude's own that ends with the process says so, once; not after a Stop", () => {
  const own = createTurns();
  own.frame(running);
  assert.deepEqual(own.ended(GONE), [{ do: "work", work: "none", error: GONE }]);

  const stopped = createTurns();
  stopped.frame(running);
  stopped.stop();
  assert.deepEqual(stopped.ended(GONE).filter((e) => e.do === "work"), [{ do: "work", work: "none" }]);

  // A background agent holds Claude Code, no turn runs: nothing to report.
  const held = active("a");
  held.frame(running);
  held.frame(result("a")); // no idle after it: the state stays running
  assert.deepEqual(held.ended(GONE).filter((e) => e.error !== undefined), []);
});

test("a stopped turn of Claude's own that gives neither a result nor idle does not hold a later message for ever", () => {
  const turns = createTurns();
  turns.frame(running);
  const stop = turns.stop();
  const arm = stop.find((e) => e.do === "arm");
  assert.equal(arm?.ms, STOP_MS);
  assert.deepEqual(turns.add("b"), []); // it may still run
  const out = turns.overdue(arm.uuid);
  assert.deepEqual(sent(out), ["b"]);
  assert.deepEqual(out.filter((e) => e.do === "close-cards"), [{ do: "close-cards", text: CANCELLED_CARD }]);
  assert.deepEqual(turns.overdue(arm.uuid), []);
  turns.frame(echo("b"));
  assert.deepEqual(settled(turns.frame(result("b"))), [["b", "end_turn"]]);

  // With a result or an idle in time, the timer is taken back.
  for (const over of [ownResult({ subtype: "error_during_execution", is_error: true, errors: ["aborted"] }), idle]) {
    const ended = createTurns();
    ended.frame(running);
    const { uuid } = ended.stop().find((e) => e.do === "arm");
    assert.deepEqual(ended.frame(over).filter((e) => e.do === "disarm"), [{ do: "disarm", uuid }]);
    assert.deepEqual(ended.overdue(uuid), []);
  }
});

test("an API error ends its turn with the plain text of its cause", () => {
  const synthetic = { type: "assistant", message: { model: "<synthetic>", content: [] }, error: "billing_error", is_api_error_message: true };
  const turns = active("a");
  turns.frame(synthetic);
  assert.deepEqual(settled(turns.frame(result("a", { is_error: true, result: "Credit balance is too low", api_error_status: 400 }))),
    [["a", "The account has no credit left (Credit balance is too low). Add credit or log in with another account (/login in a terminal), then send your message again."]]);
  // The word is of that result only.
  turns.add("b");
  turns.frame(echo("b"));
  assert.deepEqual(settled(turns.frame(result("b", { is_error: true, result: "local" }))), [["b", "local"]]);

  const own = createTurns();
  own.frame(running);
  own.frame(synthetic);
  assert.match(own.frame(ownResult({ is_error: true, result: "Credit balance is too low" })).find((e) => e.error)?.error ?? "", /^The account has no credit left/);
});

test("a failure of Claude's own turn is said with its end, but not after a Stop", () => {
  const failed = { is_error: true, result: "API Error: 500" };
  const turns = createTurns();
  turns.frame(running);
  assert.deepEqual(turns.frame(ownResult(failed)), [{ do: "work", work: "background", error: "API Error: 500" }]);

  const stopped = createTurns();
  stopped.frame(running);
  stopped.stop();
  assert.deepEqual(stopped.frame(ownResult({ subtype: "error_during_execution", is_error: true, errors: ["aborted"] })).filter((e) => e.do !== "disarm"), [{ do: "work", work: "background" }]);
});
