// The factory runs, shared by every mod that shows them. One copy, the leader, lists them, announces
// blocked agents and ends the orchestrators of runs that are over; all copies read the result from one object on globalThis, because
// mods run in one VM. Edit it in mods/runs: other mods hold exact copies (see run-state.js).

import { appHome, exec, home, notify, terminals, watchFolder, window } from "herdr";
import { currentStage, settled, toEnd, toTell } from "./run-state.js";

const FOLDER = () => home() + "/.local/state/herdr-factory/runs";
const TICK = 2000, LEADER_GONE = 6000; // ms: the leader's heartbeat, and how long the others wait for one
const LIST_EVERY = 60e3; // a folder watch can be reclaimed without a word
const MAX_WAITERS = 50;
const ANSWER_TIMEOUT = 115e3; // runs.mjs gives up before this
const END_AGAIN = 30e3; // before the helper is asked again to end an orchestrator

// Data only: copies built from different versions share it. Another shape needs another name than v1.
const store = () => (globalThis[Symbol.for("herdr-factory.runs.v1")] ??= {
  rev: 0, // goes up with every change
  runs: null, // null until the first list, then newest first
  error: "", // why the last list failed
  wanted: 0, loadedAt: 0, // when a list was last asked for, and which request the last one answered
  leader: null, beat: 0, // the leader's token and its last heartbeat
  told: {}, // terminal address -> run id: the blocked agents already announced
  ending: {}, // run id -> when the helper was asked to end its orchestrator
  waiters: [], // wakes the copies that wait for a change
  stage: {}, // run id -> the stage the person selected
  answers: {}, // run id -> { asked, option, at, error }: the last answer pressed, see answerOf
  stops: {}, // run id -> why its Stop failed, see stopError
  reviews: {}, // run id/review id -> { answer, at, error }: the last answer pressed in the review window, see reviewOf
});

/** Why a run couldn't be stopped, or "": for every view, so that the one that has Stop now shows it. */
export const stopError = (id) => store().stops?.[id] ?? "";
export function setStopError(id, text) {
  (store().stops ??= {})[id] = text; // a store made by an older copy has none
  changed();
}

/** Every run, or null before the first list. */
export const runsNow = () => settled(store().runs, store().runs && terminals(), Date.now());
/** Why the last list failed, or "". */
export const runsError = () => store().error;

/** Asks the leader for a fresh list; it comes within its next tick. */
export function refresh() { const s = store(); s.wanted = Math.max(Date.now(), s.loadedAt + 1); }

/** Selects a stage of a run in every view; null follows the run's current one again. */
export function selectStage(run, stage) {
  if (stage) store().stage[run] = stage; else delete store().stage[run];
  changed();
}
/** The id of the stage to show for a run: the selected one, else the current one. */
export function selectedStage(run) {
  const id = store().stage[run.id];
  return run.stages.some((s) => s.id === id) ? id : currentStage(run)?.id ?? null;
}

function wake() { for (const go of store().waiters.splice(0)) go(); }
function changed() { store().rev++; wake(); }

// ---------- helper/runs.mjs ----------

let node = null;
/** The full path of Node.js. Herdr's PATH may lack version managers (mise, nvm) that the shell rc adds: ask the shell once. */
export async function nodePath() {
  if (node) return node;
  for (const [shell, flags] of [["/bin/sh", "-c"], ["/bin/zsh", "-lic"], ["/bin/bash", "-lic"]]) {
    const r = await exec(shell, [flags, "command -v node"], { timeout: 15000 }).catch(() => null);
    const p = r?.stdout.trim().split("\n").pop();
    if (r?.code === 0 && p?.startsWith("/")) return (node = p);
  }
  throw new Error("node not found on PATH or in your login shell");
}

/** Runs a command of runs.mjs → its JSON, or null when it prints none. Throws its error. */
export async function command(args, timeout = 60000) {
  const r = await exec(await nodePath(), [appHome() + "/mods/runs/helper/runs.mjs", ...args], { timeout });
  if (r.code) throw new Error((r.stderr || r.stdout).trim().slice(0, 400) || "runs.mjs failed");
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

/**
 * The answer the person pressed for a run's open question, or null: { option, sending, error }.
 * It is sending until it fails or the list brings it. The view that sent it can be closed or
 * reloaded meanwhile, so that ends by itself.
 */
export function answerOf(run) {
  const a = store().answers?.[run.id];
  if (!a || a.asked !== run.asked) return null;
  // `claimed`: the list only knows that an answer was begun. While this one is on its way, that is it.
  if (run.answered && (a.error || !run.answered.claimed)) return null;
  return { option: a.option, sending: !a.error && Date.now() - a.at < ANSWER_TIMEOUT + LIST_EVERY, error: a.error };
}

/** Sends an option of a run's question to its orchestrator, unless one is on its way. */
export async function answer(run, option) {
  if (answerOf(run)?.sending) return;
  const mine = { asked: run.asked, option, at: Date.now(), error: "" };
  (store().answers ??= {})[run.id] = mine;
  changed();
  try { await command(["answer", run.id, String(option), "--asked", String(run.asked)], ANSWER_TIMEOUT); }
  catch (e) { mine.error = e.message; }
  refresh();
  changed();
}

/** What the list says was answered to a review of a run, or null: the open one's answer, else what its history kept. */
export const answeredOf = (run, id) => (run.review?.id === id && run.answered) || (run.reviews?.find((r) => r.id === id)?.answer ?? null);

/** Like answerOf, for the answer the person pressed for review `id`: { answer, sending, error }. */
export function reviewOf(run, id = run.review?.id) {
  const a = store().reviews?.[run.id + "/" + id], answered = a && answeredOf(run, id);
  if (!a || (answered && (a.error || !answered.claimed))) return null;
  return { answer: a.answer, sending: !a.error && Date.now() - a.at < ANSWER_TIMEOUT + LIST_EVERY, error: a.error };
}

/** Sends "approve", or "comment" with its text, for review `id` to the run's orchestrator, unless an answer is on its way. True when this call's command succeeded. */
export async function review(run, id, answer, text = "") {
  if (reviewOf(run, id)?.sending) return false;
  const mine = { answer, at: Date.now(), error: "" };
  (store().reviews ??= {})[run.id + "/" + id] = mine; // a store made by an older copy has none
  changed();
  try { await command(["review", run.id, id, answer, ...(answer === "comment" ? ["--text", text] : [])], ANSWER_TIMEOUT); }
  catch (e) { mine.error = e.message; }
  refresh();
  changed();
  return !mine.error;
}

// ---------- one copy's part ----------

/**
 * Call once in init, never while checking(). Redraws this copy after each change, and lets it lead
 * when no other copy does. `onChange(cx)` runs before each redraw.
 */
export function join(cx, onChange = null) {
  const me = { term: null, watch: null, listing: null };
  cx.spawn(async (cx) => {
    for (let seen = store().rev; ;) {
      while (store().rev === seen) {
        await new Promise((go) => store().waiters.push(go));
        await cx.sleep(0); // a closed or reloaded copy's loop ends here, instead of waiting again
      }
      seen = store().rev;
      onChange?.(cx);
      cx.notify();
    }
  });
  cx.spawn(async (cx) => tick(cx, me)); // the first list shouldn't wait for the timer
  cx.timer.every(TICK, (cx) => tick(cx, me));
}

// No await between the check and the claim, so of two copies that tick together one leads.
function tick(cx, me) {
  const s = store(), now = Date.now();
  if (!me.term || s.leader !== me.term) {
    if (now - s.beat < LEADER_GONE) return;
    me.watch?.cancel(); // from an earlier term
    const term = (s.leader = me.term = {});
    refresh(); // the copy before may have ended in the middle of a list
    cx.spawn(async (cx) => watch(cx, me, term));
  }
  s.beat = now;
  announce(s);
  reap(s, now);
  // Closed copies leave their waiter behind until the next list: don't let them pile up without one.
  if (s.waiters.length > MAX_WAITERS) wake();
  if (now - s.loadedAt >= LIST_EVERY && window()?.visible) refresh();
  list(cx, me);
}

function announce(s) {
  if (!s.runs?.length) return;
  const { notes, told } = toTell(s.runs, terminals(), s.told);
  s.told = told;
  for (const note of notes) notify(note);
}

// Over, and no viewer shows it: nobody would ever close it.
function reap(s, now) {
  if (!s.runs?.length) return;
  const ending = (s.ending ??= {}); // a store made by an older copy has none
  for (const id of toEnd(s.runs, terminals() ?? [], now)) {
    if (now - (ending[id] ?? 0) < END_AGAIN) continue;
    ending[id] = now;
    command(["reap", id]).catch(() => {}); // the list can be old: the helper looks again
  }
}

// Lists until nothing newer is asked for, one list at a time.
function list(cx, me) {
  const s = store(), term = me.term;
  if (me.listing === term || s.wanted <= s.loadedAt) return;
  me.listing = term;
  cx.spawn(async (cx) => {
    while (s.leader === term && s.wanted > s.loadedAt) {
      const asked = s.wanted;
      let runs = s.runs, error = "";
      try { runs = (await command(["list"])).runs; } catch (e) { error = e.message; }
      await cx.sleep(0);
      if (s.leader !== term) break; // the next leader lists by itself
      const same = error === s.error && JSON.stringify(runs) === JSON.stringify(s.runs);
      Object.assign(s, { runs, error, loadedAt: asked });
      if (same) wake(); else changed();
    }
    if (me.listing === term) me.listing = null;
  });
}

// Agents write scratch files under a run's agents/ folder: only a run's own files matter.
function matters(path) {
  const root = FOLDER() + "/";
  return !path.startsWith(root) || /^[^/]+(\/(run\.json|events\.jsonl|report\.md))?$/.test(path.slice(root.length));
}

async function watch(cx, me, term) {
  await exec("mkdir", ["-p", "-m", "700", FOLDER()]).catch(() => null); // a missing folder can't be watched
  for (;;) {
    await cx.sleep(0);
    if (store().leader !== term) return;
    me.watch = watchFolder(FOLDER());
    const paths = await me.watch.catch(() => []);
    if (!paths.length) await cx.sleep(LIST_EVERY); // it can't be watched: look now and then
    else if (!paths.some(matters)) continue;
    if (store().leader !== term) return;
    refresh();
    list(cx, me);
  }
}
