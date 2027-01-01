#!/usr/bin/env node
// acp-view bridge: the session of one Claude Code, for the views.
//
//   acp-view mod  <--loopback WebSocket, JSON-->  bridge  <--agent.ts-->  the agent (acp-agent.ts: Claude over ACP)
//
// The bridge owns the agent and keeps every event it produced, so a
// view that reloads or reconnects gets the whole transcript replayed. It also
// turns pictures (agent image blocks, Mermaid, Markdown image references)
// into files the view can show, and turns the agent's diffs into unified patches.
//
// The mod starts it in an hc terminal (see link.ts), so the session is an hc
// agent: it reports OSC 7501 status, text typed into the terminal (hc send,
// child notes) becomes a prompt, and Claude's tools inherit HC_TERMINAL_ID,
// so agents it starts with `hc run` are its children (see terminal.ts).
// Run outside a terminal (no TTY or no HC_TERMINAL_ID), it is view-only as
// before. Diagnostics go to --log.
//
// Usage: node bridge.mjs --cwd DIR --app-home DIR --info FILE [--log FILE] [--resume SESSION_ID] [--idle-ms N]

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { randomBytes } from "node:crypto";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { WebSocketServer } from "ws";
import { createTwoFilesPatch } from "diff";
import { Assets } from "./assets.ts";
import { TerminalSide } from "./terminal.ts";
import { chooseAgent } from "./agent-choice.ts";
import { loadHeld } from "./packages-hold.ts";
import type { WebSocket } from "ws";
import type { AddressInfo } from "node:net";
import type {
  Agent, AgentBlock, AgentEvent, AgentOptions, AgentSessionUpdate, AgentToolCall, AgentToolContent, AgentWork, Failure, PromptBlock,
} from "./agent.ts";
import type {
  Asset, Block, ChunkUpdate, Command, FromView, Hello, Kept, Numbered, SessionUpdate, ToolCall, ToolContent, Usage, User,
} from "../../../shared/acp/contract.ts";

/** A numbered message before it has its number: each kind without `seq`. */
type Unnumbered = Numbered extends infer M ? M extends unknown ? Omit<M, "seq"> : never : never;
/** A view's socket, with what the bridge notes on it. */
type ViewSocket = WebSocket & { view?: string | null; closing?: boolean };
/** A message that waits: typed text, or one of a view (`pane`). */
type Queued = {
  text: string;
  images?: ((string & { name?: undefined }) | { name: string; data: string })[];
  pane?: boolean;
  stopped?: boolean;
};
/** A tool call or another update, as the agent hands it over, with whatever content it has. */
type RawUpdate = AgentSessionUpdate & { content?: AgentToolCall["content"] };
/** What emit() looks at in the last update, whatever its kind. */
type Probed = { sessionUpdate: SessionUpdate["sessionUpdate"]; content?: { type?: string; text?: string }; messageId?: string | null };
/** A call as the views get it: the patches and the raw output as the contract has them. The rest stays. */
type Converted<T extends AgentToolCall> = Omit<T, "content" | "rawOutput"> & Pick<ToolCall, "content" | "rawOutput">;

const args = Object.fromEntries(
  process.argv.slice(2).reduce<[string, string][]>((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const CWD = args.cwd ?? process.cwd();
const APP_HOME = args["app-home"];
const INFO = args.info;
const IDLE_MS = Number(args["idle-ms"] ?? 30 * 60 * 1000);
// After the last view says it is closing: how long a reloaded view has to come back.
const CLOSE_GRACE_MS = Number(args["close-grace-ms"] ?? 20 * 1000);
if (!APP_HOME || !INFO) {
  console.error("usage: bridge.mjs --cwd DIR --app-home DIR --info FILE [--resume ID]");
  process.exit(2);
}

const logStream = args.log ? createWriteStream(args.log, { flags: "a" }) : process.stderr;
const log: (...a: unknown[]) => void = (...a) => logStream.write(`${new Date().toISOString()} ${a.map((x) => (x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
const assets = new Assets(APP_HOME, CWD);

// --- event log + clients ----------------------------------------------------

const history: Kept[] = [];
const clients = new Set<ViewSocket>();
let seq = 0;
let lastUsage: Usage | null = null;

function emit(ev: Unnumbered) {
  const sent: Numbered = Object.assign(ev, { seq: ++seq });
  // Coalesce streamed text so a replay is not thousands of tiny messages.
  const last = history.at(-1);
  const u = sent.t === "update" ? sent.update : null;
  // Only a chunk is merged. The last update can be of any kind: these are the fields looked at.
  const lu = (last?.t === "update" ? last.update : null) as Probed | null;
  if (u && lu && u.sessionUpdate === lu.sessionUpdate && (u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk")
    && u.content?.type === "text" && lu.content?.type === "text" && (u.messageId ?? null) === (lu.messageId ?? null)) {
    lu.content.text += u.content.text;
    last!.seq = sent.seq;
  } else if (sent.t === "usage") {
    lastUsage = sent;
  } else if (sent.t !== "working") {
    history.push(sent);
  }
  const text = JSON.stringify(sent);
  for (const ws of clients) ws.send(text);
  if (term) {
    term.show(sent);
    if (sent.t === "update" && sent.update?.sessionUpdate === "session_info_update" && sent.update.title) term.title(`${sent.update.title} · Claude ACP`);
  }
}

// --- the hc terminal side (see terminal.ts) ----------------------------------------

const HC_ID = process.env.HC_TERMINAL_ID || null;
const term = HC_ID && process.stdin.isTTY && process.stdout.isTTY
  ? new TerminalSide({ onSubmit: (text) => typed(text), onInterrupt: () => cancel() })
  : null;
// Messages typed in while a turn runs (hc notes, reports): sent as the next turn.
const queue: Queued[] = [];
// What the agent does beyond the messages sent to it (its work event; see agent.ts).
let own: AgentWork["work"] = "none";
// A view's message that waits for a start that is tried again counts too, so that the pane has its Stop.
const busy = () => working + (own === "none" ? 0 : 1) + (!sessionId && startAgain && queue.some((m) => m.pane) ? 1 : 0);
// Typed text waits for a turn, not for what only runs in the background.
const inTurn = () => working > 0 || own === "turn" || !!agent.workToCome?.();
// A failure hc has yet to say: what still runs may only be Claude Code about to say that it is idle.
let unsaid: string | null = null;

// Waiting on the person: a permission prompt or a question (form elicitation).
const asking = () => permissions.size + questions.size;

function typed(text: string) {
  // It waits for the session, as all typed text does.
  if (!sessionId && startAgain) startSession();
  // Nothing overtakes what waits, whatever it waits for.
  if (!sessionId || inTurn() || asking() || queue.length || (isClear(text) && (busy() || saving))) {
    queue.push({ text });
    term?.show({ t: "queued", count: queue.length });
    return;
  }
  prompt({ text });
}

// What can go from the queue now. Typed text waits for the end of a turn and goes joined. A view's message is there only
// because there was no session to show it in, and goes as soon as there is one.
function drain() {
  let went = false;
  while (sessionId && !clearing && queue.length) {
    const first = queue[0];
    if (!first.pane && (inTurn() || asking())) break;
    if (!first.pane && isClear(first.text) && (busy() || saving)) break; // refused now, it would be lost
    // A queued /clear runs on its own, and the messages after it go to the new session; so does a command of Claude
    // Code's that the agent says must be a turn of its own.
    const at = first.pane ? 1 : queue.findIndex((m) => m.pane || isClear(m.text) || !!agent.ownTurn?.(m.text));
    const batch = queue.splice(0, at < 0 ? queue.length : Math.max(at, 1));
    prompt(batch.length > 1 ? { text: batch.map((m) => m.text).join("\n\n") } : batch[0], { queued: true });
    went = true;
    // Its pictures are being saved, so its turn does not count yet: typed text behind it would overtake it.
    if (first.images?.length && queue.length && !queue[0].pane) break;
  }
  return went;
}

// hc's word for where the session is now.
function report() {
  if (!term) return;
  if (permissions.size) {
    const title = [...permissions.values()].at(-1)!.title;
    return term.status("blocked", { kind: "permission", msg: title ?? "Permission requested" });
  }
  if (questions.size) {
    const title = [...questions.values()].at(-1)!;
    return term.status("blocked", { kind: "question", msg: title ?? "Claude has a question" });
  }
  if (busy()) return term.status("working");
  // A work event is still to come: where it ends is not known yet, and that event's turn here says it.
  if (agent.workToCome?.()) return;
  term.status(unsaid ? "error" : "idle", unsaid ? { msg: unsaid } : undefined);
  unsaid = null;
}

// Something ended: what can go from the queue goes, else hc gets its word.
function settle() {
  if (!drain()) report();
}

// Live hc terminals this one started (Claude's subagents).
function liveChildren() {
  if (!HC_ID) return Promise.resolve(0);
  return new Promise<number>((resolve) => {
    const p = spawn("hc", ["ls", "--json"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", () => resolve(0));
    p.on("close", () => {
      try {
        const list = JSON.parse(out).terminals ?? [];
        resolve(list.filter((t: { parent?: string; state?: string }) => t.parent === HC_ID && t.state === "live").length);
      } catch {
        resolve(0);
      }
    });
  });
}

// --- the agent (see agent.ts) ---------------------------------------------------------

// Only the chosen agent is loaded: with the setting off, nothing of the SDK agent runs.
const choice = chooseAgent();
log("agent:", choice.kind, "(" + choice.why + ")");
const load = () => (choice.kind === "sdk" ? import("./sdk-agent.ts") : import("./acp-agent.ts"));
// The SDK agent's packages are held from before they are loaded (see packages-hold.ts).
type Loaded = { loaded: { createAgent: (options: AgentOptions) => Agent }; release: () => void };
const { loaded: { createAgent }, release: releasePackages }: Loaded = choice.kind === "sdk" ? await loadHeld<Loaded["loaded"]>(load, { log }) : { loaded: await load(), release: () => {} };
const agent = createAgent({ cwd: CWD, emit: fromAgent, log, stderr: (d) => logStream.write(d) });

// Open permission prompts: key -> { title, shown }, shown being the promise of its card going out.
const permissions = new Map<string, { title: string | null; shown?: Promise<ToolCall> }>();
// Open form questions: key -> the question's own title.
const questions = new Map<string, string | null>();

/** `from`: the session of an update. */
function fromAgent(ev: AgentEvent, from?: string) {
  return onAgent(ev, from).catch((e) => log("handler failed", e));
}

async function onAgent(ev: AgentEvent, from?: string) {
  switch (ev.t) {
    case "update": {
      const update = await transformUpdate(ev.update);
      if (closed.has(from)) return;
      // The new session's first updates can come before the switch to it.
      if (clearing && from !== sessionId) early.push(update);
      else onUpdate(update);
      return;
    }
    case "permission": {
      const p: { title: string | null; shown?: Promise<ToolCall> } = { title: ev.toolCall.title ?? null };
      permissions.set(ev.id, p);
      report();
      p.shown = transformToolCall(ev.toolCall);
      emit({ t: "permission", id: ev.id, toolCall: await p.shown, options: ev.options });
      return;
    }
    // The agent withdrew a permission prompt. Its card goes out first: a view that got the end before the
    // card would show the card open for good.
    case "permit_done": {
      const p = permissions.get(ev.id);
      await p?.shown;
      if (permissions.delete(ev.id)) {
        emit(ev);
        settle();
      }
      return;
    }
    case "question":
      questions.set(ev.id, ev.message);
      report();
      emit({ t: "question", id: ev.id, toolCallId: ev.toolCallId, message: ev.message ?? "", schema: ev.schema });
      return;
    case "question_done":
      if (questions.delete(ev.id)) {
        emit(ev);
        settle();
      }
      return;
    case "session": {
      const old = sessionId;
      const { error } = ev; // (the SDK agent, at the end of clear()) not part of the message to the views
      delete ev.error;
      sessionId = ev.sessionId;
      mode = ev.modes?.currentModeId ?? null;
      if (clearing) {
        replaceSession(old, ev);
        if (error) {
          unsaid = error;
          emit({ t: "error", text: error }); // behind "cleared", so that it is in the new history
        }
        endClear(old);
        return;
      }
      // Without a clear(), another session is a new conversation that the agent's Claude started by itself.
      if (old && old !== sessionId) {
        renewals++;
        replaceSession(old, ev);
        emit({ t: "working", working: busy() });
      } else emit(ev);
      // Until now hc counts it as working (it never reported): sends wait for this. A view's message that waited for
      // the session goes now, with no idle before it.
      if (queue.some((m) => m.pane)) settle();
      else {
        report();
        drain();
      }
      return;
    }
    case "work": {
      const was = own;
      own = ev.work;
      if (ev.error) {
        unsaid = ev.error;
        emit({ t: "error", text: ev.error });
      } else if (own === "turn") unsaid = null;
      if (was !== own || ev.error) emit({ t: "working", working: busy() });
      // Also after one that changes nothing: it can be the last that was to come.
      if (sessionId) settle();
      return;
    }
    case "status":
    case "notice":
      emit(ev);
      return;
    case "exit":
      emit(ev);
      setTimeout(() => shutdown(0), 1500);
      return;
  }
}

// The conversation the views have gives way to the one of `ev`.
function replaceSession(old: string | null, ev: Unnumbered) {
  closed.add(old);
  history.length = 0;
  lastUsage = null;
  // Kept as the first event, so a view that connects later knows of it too.
  emit({ t: "cleared" });
  emit(ev);
  term?.title("Claude ACP");
}

// --- transforming agent payloads for the view ------------------------------------

function transformBlock(block: AgentBlock): Promise<Block>;
function transformBlock(block: AgentBlock | string): Promise<Block | string>;
async function transformBlock(block: AgentBlock | string): Promise<Block | string> {
  if (!block || typeof block !== "object") return block;
  if (block.type === "image" && block.data) {
    try {
      const a = await assets.save(Buffer.from(block.data, "base64"), block.mimeType ?? "");
      return { type: "image", mimeType: block.mimeType, ...a };
    } catch (e) {
      return { type: "text", text: `*(image could not be shown: ${(e as Error).message})*` };
    }
  }
  if (block.type === "resource" && block.resource?.blob && /^image\//.test(block.resource.mimeType ?? "")) {
    return transformBlock({ type: "image", data: block.resource.blob, mimeType: block.resource.mimeType! });
  }
  return block; // anything else stays as it came
}

async function transformToolCall<T extends AgentToolCall>(tc: T): Promise<Converted<T>> {
  const out: Omit<T, "content" | "rawOutput"> & { content?: unknown; rawOutput?: unknown } = { ...tc };
  // The view shows raw output only as text. Anything else (a picture Claude read,
  // as base64) is in `content` too, and would grow the replay past the 8 MB or so
  // the pane's WebSocket takes in one message: it could then never reconnect.
  if (typeof out.rawOutput !== "string") delete out.rawOutput;
  else if (out.rawOutput.length > 20000) out.rawOutput = out.rawOutput.slice(0, 20000) + "\n…";
  if (Array.isArray(out.content)) {
    out.content = await Promise.all(out.content.map(async (c: AgentToolContent): Promise<ToolContent> => {
      if (c.type === "content") return { ...c, content: await transformBlock(c.content) };
      if (c.type === "diff") {
        const patch = createTwoFilesPatch(c.path, c.path, c.oldText ?? "", c.newText ?? "", "", "", { context: 3 });
        const lines = patch.split("\n").slice(2);
        // Counted before clipping. The first two lines are the ---/+++ file header.
        const count = (sign: string) => lines.slice(2).filter((l) => l[0] === sign).length;
        const clipped = lines.length > 1500 ? [...lines.slice(0, 1500), `… ${lines.length - 1500} more lines`] : lines;
        return { type: "diff", path: c.path, isNew: c.oldText == null, added: count("+"), removed: count("-"), unified: clipped.join("\n") };
      }
      return c;
    }));
  }
  return out as Converted<T>;
}

function onUpdate(update: SessionUpdate) {
  if (update.sessionUpdate === "usage_update") return emit({ t: "usage", update });
  if (update.sessionUpdate === "current_mode_update") mode = update.currentModeId;
  if (update.sessionUpdate === "available_commands_update") {
    // The agent leaves /clear out and refuses it; the bridge does it (see clear).
    // A command of that name in the list is the person's own, and runs instead.
    const list = update.availableCommands ?? [];
    ownClear = list.some((c) => c.name === "clear");
    update = { sessionUpdate: "available_commands_update", availableCommands: ownClear ? list : [...list, CLEAR_COMMAND] };
  }
  emit({ t: "update", update });
}

async function transformUpdate(u: RawUpdate): Promise<SessionUpdate> {
  // A tool call that goes this way is an UncleanedToolCall.
  if (u.content && !Array.isArray(u.content)) return { ...u, content: await transformBlock(u.content) } as SessionUpdate;
  if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") return transformToolCall(u);
  return u as SessionUpdate;
}

// --- session lifecycle -----------------------------------------------------------

let sessionId: string | null = null;
let working = 0;
let mode: string | null = null;

const CLEAR_COMMAND: Command = { name: "clear", description: "Start a new session with empty context; this one stays in Sessions", input: null, kind: "claude" };
let ownClear = false;
let clearing: Promise<void> | null = null; // while a /clear is under way: a promise that endClear settles, for what waits for it
let clearEnded: (() => void) | null = null; // settles it
const early: SessionUpdate[] = []; // the new session's updates from before the switch to it
const closed = new Set<string | null | undefined>(); // sessions left by /clear: late updates are dropped
let renewals = 0; // sessions that took over without a /clear of the bridge's
// /clear, and what the agent says is another name for it.
const isClear = (text: string) => (!ownClear && /^\/clear\s*$/.test(text ?? "")) || !!agent.clears?.(text ?? "");

let starting: Promise<void> | null = null; // the start under way
let startAgain = false; // the last start failed, and the agent says that it can start again
let saving = 0; // messages whose pictures are being saved, their row not shown yet: no /clear starts meanwhile

// The session message of the agent is where it begins (see onAgent).
async function start() {
  emit({ t: "status", text: "Starting Claude…" });
  await agent.start({ resume: args.resume });
}

function startSession() {
  starting ??= start()
    .catch((e) => {
      log("start failed", e);
      startAgain = !!e.again;
      if (!startAgain) return emit({ t: "error", text: `Could not start Claude: ${e.message}` });
      const waited = busy();
      unsent();
      if (waited) emit({ t: "working", working: busy() });
      const text = `Could not start Claude: ${e.message.replace(/\.$/, "")}. Send a message to try again.`;
      emit({ t: "error", text });
      term?.status("error", { msg: text });
    })
    .finally(() => (starting = null));
  return starting;
}

// /clear: a new session in the same agent, in place of the current one.
// The bridge stays, and with it the hc address and the sub-agents. The old
// session's transcript is kept, so the pane's Sessions list can resume it.
// The switch to the new session is the agent's session message (see onAgent).
async function clear(text: string) {
  const old = sessionId;
  unsaid = null; // of what was before it
  working++;
  emit({ t: "working", working: busy() });
  report();
  try {
    await agent.clear({ mode: () => mode, text });
  } catch (e) {
    log("/clear failed", (e as Error).message);
    if ((e as Failure).again) unsent();
    const said = `Could not clear the session: ${(e as Error).message}`;
    emit({ t: "error", text: said });
    if ((e as Failure).failed) unsaid = said; // hc's error too
    endClear(old);
  }
}

function endClear(old: string | null) {
  // Taken first: drain() below can start a queued /clear, which makes a gate of its own.
  const release = clearEnded;
  clearEnded = null;
  clearing = null;
  try {
    // After a failed /clear these are from a session that isn't used.
    for (const u of early.splice(0)) if (sessionId !== old) onUpdate(u);
    working--;
    emit({ t: "working", working: busy() });
    settle();
  } finally {
    // Last: what waits for the clear goes on in the continuation that ends it, not in a later one (see prompt).
    // Also after a throw, or it would wait for good.
    release?.();
  }
}

const BUSY = "Claude is working. Stop the turn (or let it finish), then /clear.";
const NOT_STARTED = "Claude has not started, so there is nothing to clear. Send a message to start it.";

async function prompt(msg: Queued, { queued = false } = {}): Promise<void> {
  // Asked anew after a wait, which can bring another session's commands.
  const clears = () => isClear(msg.text) && !msg.images?.length;
  // A view's message that can't be shown yet: a start is to be tried again, or the agent is on its way to a new
  // conversation and would take the message there. It waits in the queue, in its place, and behind one that does.
  // What the queue gives goes on: it would else go back behind the next.
  if (msg.pane && !queued && (agent.switching?.() || (!sessionId && startAgain) || queue.some((m) => m.pane))) {
    if (clears()) return void emit({ t: "notice", text: sessionId ? BUSY : NOT_STARTED });
    queue.push(msg);
    if (!sessionId) {
      startSession();
      emit({ t: "working", working: busy() });
      report();
    }
    return;
  }
  if (clearing) await clearing;
  if (!sessionId) return;
  if (clears()) {
    if (busy() || asking() || saving) return void emit({ t: "notice", text: BUSY });
    clearing = new Promise((resolve) => (clearEnded = resolve));
    return clear(msg.text);
  }
  const blocks: PromptBlock[] = [];
  const shown: User["images"] = [];
  saving++;
  try {
    for (const p of msg.images ?? []) {
      try {
        const data = typeof p === "string" ? await readFile(p) : Buffer.from(p.data, "base64"); // from relay.ts: the file is on its machine
        const a = await assets.save(data, p.name ?? p);
        const mimeType = ({ png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" } as Partial<Record<string, string>>)[a.path.split(".").pop() as string];
        if (!mimeType) throw new Error("only PNG, JPEG, GIF and WebP can be sent");
        blocks.push({ type: "image", mimeType, data: data.toString("base64") });
        shown.push(a);
      } catch (e) {
        emit({ t: "notice", text: `Could not attach ${p.name ?? p}: ${(e as Error).message}` });
      }
    }
  } finally {
    saving--;
  }
  if (msg.text) blocks.push({ type: "text", text: msg.text });
  if (!blocks.length) return void settle(); // nothing to send, and what waited for it goes on
  emit({ t: "user", text: msg.text ?? "", images: shown });
  unsaid = null;
  working++;
  emit({ t: "working", working: busy() });
  report();
  const started = Date.now();
  const at = renewals;
  let failed: string | null = null;
  try {
    // A Stop came while it waited in the queue: shown, not sent.
    const r = msg.stopped ? { stopReason: "cancelled" } : await agent.prompt(blocks);
    // A turn that ran to its end and failed all the same, which the views show already.
    if (r?.failed) failed = r.failed;
    // Of a turn that started a new conversation the views have nothing left to end.
    if (renewals === at) emit({ t: "turn_end", stopReason: r?.stopReason ?? "end_turn", usage: r?.usage ?? null, ms: Date.now() - started });
  } catch (e) {
    failed = (e as Error).message;
    if ((e as Failure).again) unsent(); // before the text: what waited is shown above it
    // One Error for several messages is shown once.
    if (!((e as Failure).once && (e as Failure).shown)) emit({ t: "error", text: (e as Error).message });
    (e as Failure).shown = true;
  } finally {
    working--;
    emit({ t: "working", working: busy() });
    if (failed && !working) unsaid = failed;
    // Messages that came in during the turn go next, without an idle in between.
    settle();
  }
}

// What waited for a Claude Code that could not be started fails with that one try: shown, not sent.
function unsent() {
  for (const m of queue.splice(0)) emit({ t: "user", text: m.text ?? "", images: [] });
}

// Stops the turn and turns down open permission prompts and questions (Stop, Esc, Ctrl+C).
function cancel() {
  // What a view sent and still waits in the queue is not sent; typed text stays.
  for (const m of queue) if (m.pane) m.stopped = true;
  if (sessionId) agent.stop();
  for (const key of permissions.keys()) {
    agent.permit(key, null);
    permissions.delete(key);
    emit({ t: "permit_done", id: key, optionId: null });
  }
  for (const key of questions.keys()) {
    agent.answer(key, "cancel");
    questions.delete(key);
    emit({ t: "question_done", id: key, action: "cancel" });
  }
  settle(); // typed text may have waited for a request that no turn's end follows
}

async function onClientMessage(ws: ViewSocket, msg: FromView) {
  // Meant for the session the person will be in.
  if (clearing && (msg.t === "mode" || msg.t === "config")) await clearing;
  switch (msg.t) {
    case "prompt": return prompt({ text: msg.text, images: msg.images, pane: true });
    case "cancel": return cancel();
    case "permit": {
      const key = String(msg.id);
      if (!permissions.has(key)) return;
      permissions.delete(key);
      agent.permit(key, msg.optionId);
      emit({ t: "permit_done", id: key, optionId: msg.optionId ?? null });
      settle();
      return;
    }
    // An answer to a question: accept with the form's content, decline (Skip) or cancel.
    case "answer": {
      const key = String(msg.id);
      if (!questions.has(key)) return;
      questions.delete(key);
      const action = ["accept", "decline", "cancel"].includes(msg.action) ? msg.action : "cancel";
      const content = action === "accept" && msg.content && typeof msg.content === "object" ? msg.content : undefined;
      agent.answer(key, action, content);
      emit({ t: "question_done", id: key, action, ...(content ? { content } : {}) });
      settle();
      return;
    }
    case "mode":
      try {
        mode = (await agent.setMode(msg.modeId)) ?? msg.modeId;
        emit({ t: "update", update: { sessionUpdate: "current_mode_update", currentModeId: mode } });
      } catch (e) {
        emit({ t: "notice", text: `Could not switch mode: ${(e as Error).message}` });
      }
      return;
    // A session config option: model, effort (thought_level), Fast mode, …
    // The agent answers with every option, since one can change another
    // (a model switch changes the effort levels on offer).
    case "config":
      if (!sessionId) return;
      try {
        const options = await agent.setConfig(msg.configId, msg.value);
        if (Array.isArray(options)) emit({ t: "update", update: { sessionUpdate: "config_option_update", configOptions: options } });
      } catch (e) {
        emit({ t: "notice", text: `Could not change ${msg.configId}: ${(e as Error).message}` });
      }
      return;
    case "render": {
      try {
        const a = msg.kind === "mermaid" ? await assets.mermaid(msg.src, msg.colors) : await assets.file(msg.src);
        ws.send(JSON.stringify({ t: "asset", key: msg.key, ...a } satisfies Asset));
      } catch (e) {
        ws.send(JSON.stringify({ t: "asset", key: msg.key, error: String((e as Error).message ?? e) } satisfies Asset));
      }
      return;
    }
    case "shutdown": return shutdown(0);
    case "closing": ws.closing = true; return;
  }
}

// --- WebSocket server --------------------------------------------------------------

const token = randomBytes(18).toString("base64url");
const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: 32 * 1024 * 1024 });
// Node takes a timer that was never set (null), which its types leave out.
declare function clearTimeout(timer: NodeJS.Timeout | null): void;
let idleTimer: NodeJS.Timeout | null = null;
let closeTimer: NodeJS.Timeout | null = null;
const armIdle = (): void => {
  clearTimeout(idleTimer);
  clearTimeout(closeTimer);
  if (clients.size === 0) idleTimer = setTimeout(async () => {
    // Never walk away from a running turn, an unanswered permission prompt,
    // or subagents (hc ends a terminal's children with it).
    if (busy() || asking() || queue.length || (await liveChildren())) return armIdle();
    if (clients.size) return;
    log("no view for", IDLE_MS, "ms; exiting");
    shutdown(0);
  }, IDLE_MS);
};

const hello = () => JSON.stringify({ t: "hello", sessionId, cwd: CWD, history: lastUsage ? [...history, lastUsage] : history, working: busy(), terminal: term ? HC_ID : null } satisfies Hello);

wss.on("connection", (ws: ViewSocket, req) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.searchParams.get("token") !== token) { ws.close(1008, "bad token"); return; }
  // The same pane again: Herdr reloaded the mod, which stops the old build but
  // leaves its socket open. Drop that one, or it would count as a view forever
  // and the bridge would never end after the pane closes.
  ws.view = url.searchParams.get("view");
  if (ws.view) for (const c of clients) {
    if (c.view !== ws.view) continue;
    log("view reconnected; dropping its old connection");
    clients.delete(c);
    c.terminate();
  }
  clients.add(ws);
  log("view connected", ws.view ?? "(no id)", "views:", clients.size);
  armIdle();
  ws.send(hello());
  ws.on("message", (data) => {
    let msg: FromView;
    try { msg = JSON.parse(String(data)); } catch { return; }
    onClientMessage(ws, msg).catch((e) => log("client message failed", e));
  });
  ws.on("close", () => {
    clients.delete(ws);
    log("view disconnected", ws.view ?? "(no id)", ws.closing ? "(closing)" : "", "views:", clients.size);
    armIdle();
    if (ws.closing && clients.size === 0) {
      log("view closed; ending in", CLOSE_GRACE_MS, "ms unless a view returns");
      // A turn or a permission prompt still running falls back to the idle
      // timer, which waits for it (a pane hidden or closed mid-turn).
      closeTimer = setTimeout(async () => {
        if (clients.size) return;
        if (busy() || asking() || queue.length) { log("view gone mid-turn; waiting for it"); return armIdle(); }
        // App quit or a reload also closes the view: keep subagents alive.
        const kids = await liveChildren();
        if (kids) { log("view gone with", kids, "live subagents; waiting for them"); return armIdle(); }
        if (clients.size) return;
        shutdown(0);
      }, CLOSE_GRACE_MS);
    }
  });
});

wss.on("listening", async () => {
  const { port } = wss.address() as AddressInfo;
  const tmp = `${INFO}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ port, token, pid: process.pid, cwd: CWD, appHome: APP_HOME }));
  await rename(tmp, INFO);
  log("listening on", port, term ? `as hc terminal ${HC_ID}` : "without a terminal");
  if (term) {
    term.start();
    term.title("Claude ACP");
    term.print(`Claude over ACP, as hc terminal ${HC_ID}, in ${CWD}.\nThe rich view is the acp-view pane. Text typed or sent here (hc send ${HC_ID}) is a prompt; Esc stops a turn.`);
  }
  armIdle();
  startSession();
});

let stopping = false;
async function shutdown(code: number) {
  if (stopping) return;
  stopping = true;
  term?.stop();
  agent.close();
  releasePackages();
  for (const ws of clients) ws.close();
  wss.close();
  await unlink(INFO).catch(() => {});
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
process.on("SIGHUP", () => {});
