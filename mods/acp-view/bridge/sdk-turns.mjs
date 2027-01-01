// Which message a turn answers, and how each one ends. A reducer: no promises and no timers; it says what to do and the
// agent does it. Each prompt is settled once. Rules ported from the ACP adapter for Claude Code (Apache-2.0, Zed
// Industries); see README.md.

/**
 * @typedef {{ do: "resolve", uuid: string, outcome: import("./agent.mjs").TurnResult }
 *   | { do: "reject", uuid: string, error: Error }
 *   | { do: "interrupt", queued: boolean }  `queued`: also drop the messages Claude Code has not started.
 *   | { do: "arm", uuid: string, ms: number }
 *   | { do: "disarm", uuid: string }
 *   | { do: "close-cards", text: string }  All cards: the work was stopped.
 *   | { do: "close-turn", uuid: string }} Effect  The cards of a turn that ran to its end.
 */

export const EXITED = "The Claude Agent process exited unexpectedly. Please start a new session.";
export const CANCELLED_CARD = "The turn was cancelled before this tool call returned a result.";
// How long a stopped turn may stay without its result.
export const STOP_MS = 30_000;

// Results of work Claude Code did on its own.
const AUTONOMOUS = new Set(["task-notification", "peer", "coordinator", "observer", "observer-activity"]);

const usageOf = (u) => (u ? {
  inputTokens: u.input_tokens, outputTokens: u.output_tokens,
  cachedReadTokens: u.cache_read_input_tokens, cachedWriteTokens: u.cache_creation_input_tokens,
  totalTokens: u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens,
} : null);

// A turn that ends without a result of its own has used nothing.
const NONE = Object.freeze({ inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 0 });

const namedBy = (r) => r.user_message_uuids ?? (r.user_message_uuid ? [r.user_message_uuid] : []);

// { stopReason } or { error } of a result.
function ending(r) {
  if (r.stop_reason === "refusal") return { stopReason: "refusal" };
  const failed = r.is_error && !(r.subtype === "success" && r.terminal_reason === "completed"
    && r.permission_denials?.some((d) => d.auto_mode_unchecked !== undefined));
  const text = r.errors?.join(", ") || r.subtype;
  if (r.subtype === "success") {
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
  /** @type {Map<string, { state: "queued" | "active", stopped: boolean }>} */
  const turns = new Map();
  const doomed = new Set(); // cancelled before they started: Claude Code may still run them
  const passed = new Set(); // of those, the ones an idle has come after: no unnamed result is theirs
  let running = null; // stopped work that may still run: a doomed message, or a turn whose result was given up on
  let ended = null;
  let owed = 0; // idles that belong to results already seen
  // From a stop until a message sent since is taken up, or Claude Code's own new work: what comes is the stopped work's.
  let window = false;
  const stoppedPrompts = new Set(); // what the stops of this window cancelled
  // A stop came while Claude Code worked, and no result, no idle and no run after an idle has come since.
  let busy = false;
  let marked = false; // Claude Code says which prompts each model request serves
  let state = null;

  const active = () => [...turns].filter(([, t]) => t.state === "active");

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

  // A turn that ran to `end`. One that ended well must have a result for each call it made.
  function finish(uuid, end, usage, unfinished) {
    if (turns.get(uuid).stopped) return cancelled(uuid, usage);
    if (end.error !== undefined) return settle(uuid, { do: "reject", uuid, error: new Error(end.error) });
    const done = { do: "resolve", uuid, outcome: { stopReason: end.stopReason, usage } };
    if (end.stopReason !== "end_turn") return settle(uuid, done);
    const missing = unfinished(uuid);
    return [{ do: "close-turn", uuid }, ...settle(uuid, missing.length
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
      else uuids = [...turns.keys()].slice(0, 1);
    }
    // A turn that a result ends without an echo before it is taken up here.
    if (uuids.some((u) => !turns.get(u).stopped)) resume();
    const out = uuids.length ? handOff(uuids[0], unfinished) : [];
    const usage = usageOf(msg.usage);
    const end = ending(msg);
    return out.concat(uuids.flatMap((uuid) => finish(uuid, end, usage, unfinished)));
  }

  return {
    /** A message goes out. */
    add(uuid) {
      turns.set(uuid, { state: "queued", stopped: false });
    },

    /** True for a result that ends none of the turns, while one of them runs: it says nothing about that one's calls. */
    foreign(msg) {
      if (msg.type !== "result" || !active().length) return false;
      const named = namedBy(msg);
      return !named.some((u) => turns.has(u)) && (named.length > 0 || AUTONOMOUS.has(msg.origin?.kind));
    },

    /** The turn that a call made now belongs to: the running one, else the one that waits first. */
    current: () => (active()[0] ?? [...turns][0])?.[0] ?? null,

    /**
     * One message of the SDK. `unfinished` gives the calls of a turn that ran and have no result.
     * @returns {Effect[]}
     */
    frame(msg, unfinished = () => []) {
      if (msg.parent_tool_use_id) return [];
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
      if (msg.type === "system" && msg.subtype === "init") marked ||= !!msg.capabilities?.includes("request_marker_lists_v1");
      if (msg.type === "system" && msg.subtype === "status" && msg.status === "requesting") requested(msg);
      if (msg.type === "system" && msg.subtype === "session_state_changed") {
        const before = state;
        state = msg.state;
        // A new run proves that every earlier idle has come.
        if (msg.state === "running" && before !== "running") owed = 0;
        // After an idle it is a new run: what worked at the stop is over, though that idle was owed to a result before.
        if (msg.state === "running" && before === "idle") busy = false;
        if (msg.state !== "idle") return [];
        if (owed > 0) {
          owed--;
          return [];
        }
        running = null; // nothing runs
        busy = false;
        for (const u of doomed) passed.add(u);
        return active().flatMap(([uuid, turn]) => (turn.stopped ? cancelled(uuid)
          : settle(uuid, { do: "reject", uuid, error: new Error("Claude ended the turn without a result.") })));
      }
      return [];
    },

    /** The person stops: what waits ends now, what runs at its result. @returns {Effect[]} */
    stop() {
      window = true;
      busy = state !== null && state !== "idle";
      for (const uuid of turns.keys()) stoppedPrompts.add(uuid);
      const out = [];
      for (const [uuid, turn] of [...turns]) {
        if (turn.state === "queued") {
          doom(uuid);
          out.push(...cancelled(uuid));
        } else if (!turn.stopped) {
          turn.stopped = true;
          out.push({ do: "arm", uuid, ms: STOP_MS });
        }
      }
      // Also without a turn: Claude Code can work on its own, and this is harmless when it doesn't.
      out.push({ do: "interrupt", queued: true });
      return out;
    },

    /** A "No" that stops the turn by itself (keep planning): its result counts as cancelled. */
    keepPlanning() {
      for (const [, turn] of active()) turn.stopped = true;
    },

    /** A stopped turn's result did not come in time. @returns {Effect[]} */
    overdue(uuid) {
      if (!turns.get(uuid)?.stopped) return [];
      running = uuid; // until Claude Code says that it is over, or takes up other work
      return cancelled(uuid);
    },

    /** Claude Code is gone. @returns {Effect[]} */
    ended() {
      ended ??= new Error(EXITED);
      doomed.clear();
      running = null;
      return [...turns].flatMap(([uuid, turn]) => (turn.stopped ? cancelled(uuid) : settle(uuid, { do: "reject", uuid, error: ended })));
    },

    /** True while stopped work is known to run, or its result is awaited. */
    stopping: () => running !== null || active().some(([, t]) => t.stopped),

    /** True while what comes is from stopped work: its text is not shown and it may not start a tool. */
    dropping: () => window || running !== null || active().some(([, t]) => t.stopped),
  };
}
