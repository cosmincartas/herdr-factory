// Which message a turn answers, and how each one ends. A reducer: no promises and no timers; it says what to do and the
// agent does it. Each prompt is settled once. Rules ported from the ACP adapter for Claude Code (Apache-2.0, Zed
// Industries); see README.md.

/**
 * @typedef {{ do: "resolve", uuid: string, outcome: import("./agent.mjs").TurnResult }
 *   | { do: "reject", uuid: string, error: Error }
 *   | { do: "interrupt", queued: boolean }  `queued`: also drop the messages Claude Code has not started.
 *   | { do: "arm", uuid: string, ms: number }
 *   | { do: "disarm", uuid: string }
 *   | { do: "close-cards", text: string }} Effect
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
  let running = null; // the doomed one that runs
  let ended = null;
  let owed = 0; // idles that belong to results already seen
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

  function result(msg) {
    const named = msg.user_message_uuids ?? (msg.user_message_uuid ? [msg.user_message_uuid] : []);
    const ours = named.filter((u) => turns.has(u));
    if (!ours.length && AUTONOMOUS.has(msg.origin?.kind)) return [];
    owed++;
    for (const u of named) if (doomed.has(u)) gone(u);
    // Without a name it is the oldest running turn's.
    const uuids = named.length ? ours : active().slice(0, 1).map(([u]) => u);
    const usage = usageOf(msg.usage);
    const end = ending(msg);
    return uuids.flatMap((uuid) => {
      if (turns.get(uuid).stopped) return cancelled(uuid, usage);
      if (end.error !== undefined) return settle(uuid, { do: "reject", uuid, error: new Error(end.error) });
      return settle(uuid, { do: "resolve", uuid, outcome: { stopReason: end.stopReason, usage } });
    });
  }

  return {
    /** A message goes out. */
    add(uuid) {
      turns.set(uuid, { state: "queued", stopped: false });
    },

    /** One message of the SDK. @returns {Effect[]} */
    frame(msg) {
      if (msg.parent_tool_use_id) return [];
      if (msg.type === "user" && msg.isReplay) {
        const turn = turns.get(msg.uuid);
        if (turn) turn.state = "active";
        return starts(msg.uuid);
      }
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
      if (msg.type === "result") return result(msg);
      if (msg.type === "system" && msg.subtype === "session_state_changed") {
        const before = state;
        state = msg.state;
        // A new run proves that every earlier idle has come.
        if (msg.state === "running" && before !== "running") owed = 0;
        if (msg.state !== "idle") return [];
        if (owed > 0) {
          owed--;
          return [];
        }
        return active().flatMap(([uuid, turn]) => (turn.stopped ? cancelled(uuid)
          : settle(uuid, { do: "reject", uuid, error: new Error("Claude ended the turn without a result.") })));
      }
      return [];
    },

    /** The person stops: what waits ends now, what runs at its result. @returns {Effect[]} */
    stop() {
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
      doom(uuid);
      running = uuid;
      return cancelled(uuid);
    },

    /** Claude Code is gone. @returns {Effect[]} */
    ended() {
      ended ??= new Error(EXITED);
      doomed.clear();
      running = null;
      return [...turns].flatMap(([uuid, turn]) => (turn.stopped ? cancelled(uuid) : settle(uuid, { do: "reject", uuid, error: ended })));
    },

    /** True while what comes is from stopped work: its text is not shown and it may not start a tool. */
    dropping: () => running !== null || active().some(([, t]) => t.stopped),
  };
}
