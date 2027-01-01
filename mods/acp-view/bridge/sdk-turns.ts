// Which message a turn answers, how each one ends, when it may be sent and what Claude Code does on its own. A reducer:
// no promises and no timers; it says what to do and the agent does it. Each prompt is settled once. Rules ported from the
// ACP adapter for Claude Code (Apache-2.0, Zed Industries); see README.md.

import { apiFailure, failedRequest, isApiError } from "./sdk-failures.mjs";

/**
 * @typedef {{ do: "send", uuid: string }  The message goes to Claude Code now.
 *   | { do: "work", work: import("./agent.mjs").AgentWork["work"], error?: string }  See AgentWork.
 *   | { do: "resolve", uuid: string, outcome: import("./agent.mjs").TurnResult }
 *   | { do: "reject", uuid: string, error: Error }
 *   | { do: "again", uuid: string }  Never sent, and Claude Code is gone: it goes to the next one.
 *   | { do: "interrupt", queued: boolean }  `queued`: also drop the messages Claude Code has not started.
 *   | { do: "arm", uuid: string, ms: number }
 *   | { do: "disarm", uuid: string }
 *   | { do: "close-cards", text: string }  All cards: the work was stopped.
 *   | { do: "close-turn", uuid: string | null, failed?: true }} Effect  The cards of a turn that ran to its end; null: of
 *   Claude Code's own. `failed`: what they asked is taken back.
 */

export const CANCELLED_CARD = "The turn was cancelled before this tool call returned a result.";
// How long a stopped turn may stay without its result.
export const STOP_MS = 30_000;
// What the timer of a stopped turn of Claude's own goes by: it has no message.
const OWN = "own";

// Results of work Claude Code did on its own.
const AUTONOMOUS = new Set(["task-notification", "peer", "coordinator", "observer", "observer-activity"]);

const usageOf = (u) => (u ? {
  inputTokens: u.input_tokens, outputTokens: u.output_tokens,
  cachedReadTokens: u.cache_read_input_tokens, cachedWriteTokens: u.cache_creation_input_tokens,
  totalTokens: u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens,
} : null);

// A turn that ends without a result of its own has used nothing.
const NONE = Object.freeze({ inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 0 });

/** The prompts a result says it answers. */
export const namedBy = (r) => r.user_message_uuids ?? (r.user_message_uuid ? [r.user_message_uuid] : []);

// { stopReason } or { error } of a result. `word`: see apiFailure.
function ending(r, word) {
  if (r.stop_reason === "refusal") return { stopReason: "refusal" };
  const failed = r.is_error && !(r.subtype === "success" && r.terminal_reason === "completed"
    && r.permission_denials?.some((d) => d.auto_mode_unchecked !== undefined));
  const text = r.errors?.join(", ") || r.subtype;
  if (r.subtype === "success") {
    const known = failed && r.stop_reason !== "max_tokens" && apiFailure(r, word);
    if (known) return { error: known };
    if (r.is_error && /\brun \/login\b/i.test(r.result ?? "")) return { error: r.result };
    if (r.stop_reason === "max_tokens") return { stopReason: "max_tokens" };
    return failed ? { error: r.result || text } : { stopReason: "end_turn" };
  }
  if (r.subtype === "error_during_execution") {
    if (r.stop_reason === "max_tokens") return { stopReason: "max_tokens" };
    return r.is_error ? { error: text } : { stopReason: "end_turn" };
  }
  return r.is_error ? { error: text } : { stopReason: "max_turn_requests" };
}

export function createTurns() {
  /** @type {Map<string, { state: "held" | "queued" | "active", stopped: boolean, awaited: boolean }>} held: not sent yet. */
  const turns = new Map();
  const doomed = new Set(); // cancelled before they started: Claude Code may still run them
  const passed = new Set(); // of those, the ones an idle has come after: no unnamed result is theirs
  let running = null; // stopped work that may still run: a doomed message, or a turn whose result was given up on
  let word; // the `error` of Claude Code's own message about the request that failed, until its result
  let unwell; // what a compaction failed by, until a model answers or the turn ends
  let armed = false; // a turn of Claude's own was stopped and its timer runs
  let owed = 0; // idles that belong to results already seen
  // From a stop until a message sent since is taken up, or Claude Code's own new work: what comes is the stopped work's.
  let window = false;
  const stoppedPrompts = new Set(); // what the stops of this window cancelled
  // A stop came while Claude Code worked, and no result, no idle and no run after an idle has come since.
  let busy = false;
  let marked = false; // Claude Code says which prompts each model request serves
  let state = null;
  let auto = false; // a turn Claude Code started itself runs
  let said = "none"; // the last work told

  const active = () => [...turns].filter(([, t]) => t.state === "active");
  const sent = () => [...turns].filter(([, t]) => t.state !== "held");
  // A message sent now would be folded into what runs.
  const inFlight = () => auto || sent().some(([, t]) => !t.stopped);

  /** One held message at a time. @returns {Effect[]} */
  function release() {
    const next = [...turns].find(([, t]) => t.state === "held");
    if (!next || inFlight()) return [];
    next[1].state = "queued";
    return [{ do: "send", uuid: next[0] }];
  }

  /** @returns {Effect[]} */
  function work(error) {
    const now = sent().length ? "none" : auto ? "turn" : state === "running" || state === "requires_action" ? "background" : "none";
    if (now === said && error === undefined) return [];
    said = now;
    return [{ do: "work", work: now, ...(error === undefined ? {} : { error }) }];
  }

  const disarmOwn = () => {
    if (!armed || auto) return [];
    armed = false;
    return [{ do: "disarm", uuid: OWN }];
  };

  /** @returns {Effect[]} */
  function settle(uuid, effect) {
    const turn = turns.get(uuid);
    turns.delete(uuid);
    if (!turn.stopped) return [{ ...effect, uuid }];
    return [{ do: "disarm", uuid }, { do: "close-cards", text: CANCELLED_CARD }, { ...effect, uuid }];
  }
  const cancelled = (uuid, usage) => settle(uuid, { do: "resolve", uuid, outcome: { stopReason: "cancelled", ...(usage === undefined ? {} : { usage }) } });

  function doom(uuid) {
    doomed.add(uuid);
  }
  // A doomed message runs after all: an interrupt that reaches it before it started does nothing.
  function starts(uuid) {
    if (!doomed.has(uuid) || running === uuid) return [];
    running = uuid;
    return [{ do: "interrupt", queued: false }];
  }
  function gone(uuid) {
    doomed.delete(uuid);
    if (running === uuid) running = null;
  }

  const closed = (uuid) => ({ do: "close-turn", uuid, failed: true });

  // A turn that ran to `end`. One that ended well must have a result for each call it made.
  function finish(uuid, end, usage, unfinished) {
    if (turns.get(uuid).stopped) return cancelled(uuid, usage);
    if (end.error !== undefined) return [closed(uuid), ...settle(uuid, { do: "reject", uuid, error: new Error(end.error) })];
    const done = { do: "resolve", uuid, outcome: { stopReason: end.stopReason, usage, ...(end.failed ? { failed: end.failed } : {}) } };
    if (end.stopReason !== "end_turn") return settle(uuid, done);
    const missing = unfinished(uuid);
    // Without the results it owes it ended badly too.
    return [missing.length ? closed(uuid) : { do: "close-turn", uuid }, ...settle(uuid, missing.length
      ? { do: "reject", uuid, error: new Error(`Claude ended the turn without returning results for tool calls: ${missing.join(", ")}`) }
      : done)];
  }

  // The turns that ran before `uuid` have ended, though no result of theirs came.
  function handOff(uuid, unfinished) {
    const out = [];
    for (const [earlier, turn] of [...turns]) {
      if (earlier === uuid) break;
      if (turn.state !== "active") continue;
      if (turn.stopped) owed++; // the idle of its interrupt is still to come
      out.push(...finish(earlier, { stopReason: "end_turn" }, NONE, unfinished));
    }
    return out;
  }

  function resume() {
    window = false;
    stoppedPrompts.clear();
  }

  // A model request that serves no stopped prompt is new work, such as Claude Code's follow-up after a background
  // command ended, once the stopped work is over. One that serves a waiting prompt is that prompt's: its echo follows.
  function requested(msg) {
    if (!marked || busy || running !== null || active().some(([, t]) => t.stopped)) return;
    if ([...stoppedPrompts].some((u) => doomed.has(u))) return; // Claude Code may still run it
    if (!namedBy(msg).some((u) => stoppedPrompts.has(u) || turns.has(u))) resume();
  }

  // The echo of a message: Claude Code is at it now, so what ran before is over, stopped work too.
  function echoed(uuid, unfinished) {
    const turn = turns.get(uuid);
    if (!turn) return starts(uuid);
    running = null;
    resume();
    const out = handOff(uuid, unfinished);
    turn.state = "active";
    return out;
  }

  function result(msg, unfinished) {
    const named = namedBy(msg);
    busy = false;
    const ours = [...turns.keys()].filter((u) => named.includes(u));
    if (!ours.length && AUTONOMOUS.has(msg.origin?.kind)) return [];
    owed++;
    if (ours.length || named.includes(running)) running = null;
    for (const u of named) if (doomed.has(u)) gone(u);
    // Without a name it is the oldest running turn's. With none running, no echo has come: it is a cancelled message's
    // that Claude Code ran after all, else the first waiting one's (a local command answers with no echo).
    let uuids = named.length ? ours : active().slice(0, 1).map(([u]) => u);
    if (!named.length && !uuids.length) {
      const theirs = [...doomed].find((u) => !passed.has(u));
      if (theirs) gone(theirs);
      else uuids = sent().slice(0, 1).map(([u]) => u);
    }
    // A turn that a result ends without an echo before it is taken up here.
    if (uuids.some((u) => !turns.get(u).stopped)) resume();
    const out = uuids.length ? handOff(uuids[0], unfinished) : [];
    const usage = usageOf(msg.usage);
    const end = { ...ending(msg, word), failed: unwell };
    unwell = undefined;
    return out.concat(uuids.flatMap((uuid) => finish(uuid, end, usage, unfinished)));
  }

  /** What the message itself does to the turns. @returns {Effect[]} */
  function apply(msg, unfinished) {
    if (msg.type === "user" && msg.isReplay) return echoed(msg.uuid, unfinished);
    if (msg.type === "command_lifecycle") {
      if (msg.state === "started") {
        const turn = turns.get(msg.command_uuid);
        if (turn) turn.state = "active";
        return starts(msg.command_uuid);
      }
      if (msg.state === "queued") return [];
      const turn = turns.get(msg.command_uuid);
      gone(msg.command_uuid);
      // Claude Code dropped a message that still waited.
      return turn && turn.state === "queued" && msg.state !== "completed" ? cancelled(msg.command_uuid) : [];
    }
    if (msg.type === "result") return result(msg, unfinished);
    // A turn starts while no message of ours is there: it is Claude Code's own.
    if (msg.type === "system" && msg.subtype === "init") {
      marked ||= !!msg.capabilities?.includes("request_marker_lists_v1");
      auto ||= !sent().length;
    }
    if (msg.type === "system" && msg.subtype === "status" && msg.status === "requesting") requested(msg);
    if (msg.type === "system" && msg.subtype === "session_state_changed") {
      const before = state;
      state = msg.state;
      // A new run proves that every earlier idle has come.
      if (msg.state === "running" && before !== "running") owed = 0;
      // After an idle it is a new run: what worked at the stop is over, though that idle was owed to a result before.
      if (msg.state === "running" && before === "idle") busy = false;
      // Also a new turn, but not after a wait for an answer, which a background agent can have without one.
      if (msg.state === "running" && before !== "running" && before !== "requires_action") auto ||= !sent().length;
      if (msg.state !== "idle") return [];
      // Stopped work of Claude's own that gives no result: this idle is its end.
      const own = auto && armed ? [closed(null)] : [];
      auto = false;
      if (owed > 0) {
        owed--;
        return own;
      }
      running = null; // nothing runs
      busy = false;
      for (const u of doomed) passed.add(u);
      return [...own, ...active().flatMap(([uuid, turn]) => (turn.stopped ? cancelled(uuid)
        : [closed(uuid), ...settle(uuid, { do: "reject", uuid, error: new Error("Claude ended the turn without a result.") })]))];
    }
    return [];
  }

  return {
    /**
     * A message to send: now, or once what runs has its result. `awaited`: once it is with Claude Code, a stop waits
     * for what it did with it. @returns {Effect[]}
     */
    add(uuid, { awaited = false } = {}) {
      // Never before one that already waits.
      const held = inFlight() || [...turns.values()].some((t) => t.state === "held");
      turns.set(uuid, { state: held ? "held" : "queued", stopped: false, awaited });
      return held ? [] : [{ do: "send", uuid }];
    },

    /** True for a result that ends none of the turns, while one of them runs: it says nothing about that one's calls. */
    foreign(msg) {
      if (msg.type !== "result" || !active().length) return false;
      const named = namedBy(msg);
      return !named.some((u) => turns.has(u)) && (named.length > 0 || AUTONOMOUS.has(msg.origin?.kind));
    },

    /** The turn that a call made now belongs to: the running one, else the one that waits first. */
    current: () => (active()[0] ?? sent()[0])?.[0] ?? null,

    /**
     * One message of the SDK. `unfinished` gives the calls of a turn that ran and have no result.
     * @returns {Effect[]}
     */
    frame(msg, unfinished = () => []) {
      if (msg.parent_tool_use_id) return [];
      if (isApiError(msg)) word = msg.error;
      if (msg.type === "system" && msg.compact_result === "failed" && failedRequest(msg.compact_error)) unwell = msg.compact_error;
      else if (msg.type === "assistant" && msg.message?.model !== "<synthetic>") unwell = undefined;
      const own = msg.type === "result" && auto;
      const quiet = window || running !== null; // stopped work: its failure is the stop's
      if (msg.type === "result") auto = false;
      const out = apply(msg, unfinished);
      // A turn of its own that failed. One that answered a message too has said so there.
      const answered = out.some((e) => e.do === "resolve" || e.do === "reject");
      const error = own && !answered && !quiet && !msg.terminal_reason?.startsWith("aborted_") ? ending(msg, word).error : undefined;
      if (msg.type === "result") word = undefined;
      return [...out, ...disarmOwn(), ...release(), ...work(error)];
    },

    /** The person stops: what waits ends now, what runs at its result. @returns {Effect[]} */
    stop() {
      window = true;
      busy = state !== null && state !== "idle";
      for (const uuid of turns.keys()) stoppedPrompts.add(uuid);
      const out = [];
      for (const [uuid, turn] of [...turns]) {
        if (turn.state !== "active" && !(turn.awaited && turn.state === "queued")) {
          // Claude Code never saw a held one.
          if (turn.state === "queued") doom(uuid);
          out.push(...cancelled(uuid));
        } else if (!turn.stopped) {
          turn.stopped = true;
          out.push({ do: "arm", uuid, ms: STOP_MS });
        }
      }
      // Its result or an idle may never come, and what is sent next waits for it.
      if (auto) {
        armed = true;
        out.push({ do: "arm", uuid: OWN, ms: STOP_MS });
      }
      // Also without a turn: Claude Code can work on its own, and this is harmless when it doesn't.
      out.push({ do: "interrupt", queued: true });
      return [...out, ...work()];
    },

    /** A "No" that stops the turn by itself (keep planning): its result counts as cancelled. */
    keepPlanning() {
      for (const [, turn] of active()) turn.stopped = true;
    },

    /** A stopped turn's result did not come in time. @returns {Effect[]} */
    overdue(uuid) {
      if (uuid === OWN) {
        if (!armed) return [];
        armed = auto = false;
        running = OWN;
        state = "idle"; // taken as over
        return [{ do: "close-cards", text: CANCELLED_CARD }, ...release(), ...work()];
      }
      if (!turns.get(uuid)?.stopped) return [];
      running = uuid; // until Claude Code says that it is over, or takes up other work
      state = "idle"; // taken as over, or it would count as work in the background for good
      return [...cancelled(uuid), ...release(), ...work()];
    },

    /**
     * Claude Code is gone. `text`: what every message it had is told. `between`: what to say when it ended by itself and
     * no turn ran; with it, the messages it never got go to the next one. @returns {Effect[]}
     */
    ended(text, between) {
      // With no message to tell it to, it is said by itself; of stopped work there is nothing to tell.
      const quiet = sent().length || armed || running !== null || (auto && window);
      const untold = quiet ? undefined : auto ? text : between;
      const again = between === undefined ? [] : [...turns].filter(([, t]) => t.state === "held").map(([uuid]) => ({ do: "again", uuid }));
      for (const { uuid } of again) turns.delete(uuid);
      const error = new Error(text);
      doomed.clear();
      running = null;
      auto = false;
      state = null;
      const out = [...turns].flatMap(([uuid, turn]) => (turn.stopped ? cancelled(uuid) : settle(uuid, { do: "reject", uuid, error })));
      return [...out, ...disarmOwn(), ...work(untold), ...again];
    },

    /** True while stopped work is known to run, or its result is awaited. */
    stopping: () => running !== null || active().some(([, t]) => t.stopped),

    /** True while what comes is from stopped work: its text is not shown and it may not start a tool. */
    dropping: () => window || running !== null || active().some(([, t]) => t.stopped),
  };
}
