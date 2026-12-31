// The factory runs, shared by every mod that shows them. One mod, the leader, lists them, announces
// blocked agents and ends the orchestrators of runs that are over; every mod reads the result from one object on globalThis, because
// mods run in one VM and each has its own build of this file. The runs of other machines that have herdr-factory are listed there, over Herdr's
// connection, and everything about such a run is done there: its id is `jarvis/<id>` (see state.ts).
import { appHome, exec, home, machines, notify, terminals, watchFolder, window } from "herdr";
import type { ExecResult, FolderWatch } from "herdr";
import type { AsyncContext, Context } from "gpui-kit";
import { farList, listedRuns } from "./contract.ts";
import type { Answer, FarList, Run } from "./contract.ts";
import { askPlace } from "./machine.ts";
import type { Place } from "./machine.ts";
import { bareOf, currentStage, machineOf, runFrom, settled, toEnd, toTell } from "./state.ts";
import type { Terminal } from "./state.ts";

const FOLDER = () => home() + "/.local/state/herdr-factory/runs";
const TICK = 2000, LEADER_GONE = 6000; // ms: the leader's heartbeat, and how long the others wait for one
const LIST_EVERY = 60e3; // a folder watch can be reclaimed without a word
const MAX_WAITERS = 50;
const ANSWER_TIMEOUT = 115e3; // runs.mjs gives up before this
const END_AGAIN = 30e3; // before the helper is asked again to end an orchestrator
// ms between two lists of another machine, whose folders can't be watched: with a run that goes there, without
// one, while the window is hidden, after a failure, and of one without herdr-factory.
const FAR_GOING = 5e3, FAR_IDLE = 15e3, FAR_HIDDEN = 60e3, FAR_FAILED = 15e3, FAR_NONE = 300e3;
const FAR_TIMEOUT = 60e3, FAR_STUCK = 120e3; // how long such a list may take, and when a lost one is given up

/** What is known of another machine, see farOf. */
type Far = { runs: Run[] | null; error: string; none: boolean; stamp: string | null; seen: number; next: number; busy: number; place: Place | null };
// Optional: what a store made by an older copy lacks.
type Store = {
  rev: number; runs: Run[] | null; error: string; wanted: number; loadedAt: number; leader: object | null; beat: number;
  told: Record<string, string>; ending?: Record<string, number>; far?: Record<string, Far>; waiters: ((value?: unknown) => void)[];
  stage: Record<string, string>;
  answers?: Record<string, { asked: number | null | undefined; option: number; at: number; error: string }>;
  stops?: Record<string, string>;
  reviews?: Record<string, { answer: "approve" | "comment"; at: number; error: string }>;
};
/** One mod's part in the store, see `join`. */
type Me = { term: object | null; watch: FolderWatch | null; listing: object | null };

// Data only: builds of different versions share it. Another shape needs another name than v1.
const KEY = Symbol.for("herdr-factory.runs.v1");
const store = (): Store => ((globalThis as { [KEY]?: Store })[KEY] ??= {
  rev: 0, // goes up with every change
  runs: null, // null until the first list, then newest first
  error: "", // why the last list failed
  wanted: 0, loadedAt: 0, // when a list was last asked for, and which request the last one answered
  leader: null, beat: 0, // the leader's token and its last heartbeat
  told: {}, // terminal address -> run id: the blocked agents already announced
  ending: {}, // run id -> when the helper was asked to end its orchestrator
  far: {}, // another machine's name -> see farOf
  waiters: [], // wakes the mods that wait for a change
  stage: {}, // run id -> the stage the person selected
  answers: {}, // run id -> { asked, option, at, error }: the last answer pressed, see answerOf
  stops: {}, // run id -> why its Stop failed, see stopError
  reviews: {}, // run id/review id -> { answer, at, error }: the last answer pressed in the review window, see reviewOf
});

/** Why a run couldn't be stopped, or "": for every view, so that the one that has Stop now shows it. */
export const stopError = (id: string): string => store().stops?.[id] ?? "";
export function setStopError(id: string, text: string): void {
  (store().stops ??= {})[id] = text; // a store made by an older copy has none
  changed();
}

const allFar = () => (store().far ??= {}); // a store made by an older copy has none
/** What is known of another machine: its runs (null: not listed yet), why its last list failed, and `none`: it has no herdr-factory. */
const farOf = (machine: string): Far => (allFar()[machine] ??= { runs: null, error: "", none: false, stamp: null, seen: 0, next: 0, busy: 0, place: null });

/** The other machines Herdr knows: [{ name, layout }]. A `layout` that isn't "ready" can't be reached now, or not yet. */
export const otherMachines = () => (machines() ?? []).filter((m): m is typeof m & { name: string } => Boolean(m.name));
/** Whether a machine answers now; this computer always does. */
export const reached = (machine: string | null | undefined): boolean => !machine || otherMachines().some((m) => m.name === machine && m.layout === "ready");
/** Whether another machine is known to have herdr-factory. */
export const hasFactory = (machine: string): boolean => Boolean(allFar()[machine]?.runs);

const isTerminal = <T extends object>(t: T): t is T & Terminal => "address" in t && typeof t.address === "string";
/** `terminals()` as the views of a run read it: Herdr's types don't name its fields. */
export const listTerminals = (): Terminal[] => (terminals() ?? []).filter(isTerminal);

/** Every run, those of the other machines too, newest first; or null before this computer's first list. */
export function runsNow(): Run[] | null {
  const s = store();
  if (!s.runs) return null;
  const far = Object.entries(allFar()).flatMap(([name, m]) => {
    const there = m.runs ?? [];
    return reached(name) ? there : there.map((r) => ({ ...r, away: m.seen }));
  });
  return settled(far.length ? [...s.runs, ...far].sort((a, b) => b.created - a.created) : s.runs, listTerminals(), Date.now());
}
/** Whether the runs of a machine are known; without one, this computer's. */
export const runsKnown = (machine: string | null = null): boolean => (machine ? Boolean(allFar()[machine]?.runs || allFar()[machine]?.none) : Boolean(store().runs));
/** Why the last list of a machine failed, or "". Without a machine: this computer's. */
export const runsError = (machine: string | null = null): string => (machine ? allFar()[machine]?.error : store().error) || "";
/** The other machines whose last list failed: [[name, why], …]. */
export const farErrors = () => Object.entries(allFar()).filter(([name, m]) => m.error && reached(name)).map(([name, m]): [string, string] => [name, m.error]);

function want() { const s = store(); s.wanted = Math.max(Date.now(), s.loadedAt + 1); }
/** Asks the leader for fresh lists, of the other machines too; they come within its next tick. */
export function refresh(): void {
  want();
  for (const m of Object.values(allFar())) m.next = 0;
}

/** Selects a stage of a run in every view; null follows the run's current one again. */
export function selectStage(run: string, stage: string | null): void {
  if (stage) store().stage[run] = stage; else delete store().stage[run];
  changed();
}
/** The id of the stage to show for a run: the selected one, else the current one. */
export function selectedStage(run: Run): string | null {
  const id = store().stage[run.id];
  return run.stages.some((s) => s.id === id) ? id : currentStage(run)?.id ?? null;
}

function wake() { for (const go of store().waiters.splice(0)) go(); }
function changed() { store().rev++; wake(); }

// ---------- helper/runs.mjs ----------

/** What a thrown value says. Herdr's rejections weren't checked to be Errors, so the value is read as it is. */
export const messageOf = (e: unknown): string => (e as Error).message;

let node: string | null = null;
/** The full path of Node.js. Herdr's PATH may lack version managers (mise, nvm) that the shell rc adds: ask the shell once. */
export async function nodePath(): Promise<string> {
  if (node) return node;
  for (const [shell, flags] of [["/bin/sh", "-c"], ["/bin/zsh", "-lic"], ["/bin/bash", "-lic"]]) {
    const r = await exec(shell, [flags, "command -v node"], { timeout: 15000 }).catch(() => null);
    const p = r?.stdout.trim().split("\n").pop();
    if (r?.code === 0 && p?.startsWith("/")) return (node = p);
  }
  throw new Error("node not found on PATH or in your login shell");
}

/** Where things are on another machine: { node, path, app, home }. Asked once. */
export async function placeOn(machine: string): Promise<Place> {
  const m = farOf(machine);
  return (m.place ??= await askPlace(exec, machine));
}

/** What runs a script of the app's folder (`file`: its path in there) with node, here or on a machine: [program, …arguments]. */
export async function argvOf(machine: string | null, file: string): Promise<string[]> {
  if (!machine) return [await nodePath(), `${appHome()}/${file}`];
  const { node, path, app } = await placeOn(machine);
  // What starts it there may lack what the login shell adds to PATH: hc, git, gh.
  return ["env", "PATH=" + path, node, `${app}/${file}`];
}

/** Runs such a script → what exec gives. */
export async function script(machine: string | null, file: string, args: string[], timeout: number): Promise<ExecResult> {
  const [program, ...before] = await argvOf(machine, file);
  return exec(program, [...before, ...args], machine ? { on: machine, timeout } : { timeout });
}

const HELPER = "mods/runs/helper/runs.mjs";
/** Whether a script couldn't start because it isn't there. */
const absent = (r: ExecResult, file: string) => r.code !== 0 && r.stderr.includes("Cannot find module") && r.stderr.includes(file);
/** A failed command's own words, or what they mean when another machine has another version. */
function failure(machine: string | null, r: ExecResult) {
  const said = (r.stderr || r.stdout).trim().slice(0, 400);
  if (machine && absent(r, HELPER)) return `herdr-factory isn't installed on ${machine}`;
  if (machine && /^(there is no option|usage: runs\.mjs)/.test(said)) return `${machine} has an older herdr-factory: update it there`;
  return said || "runs.mjs failed";
}

const OF_A_RUN = ["viewer", "reap", "stop", "diff", "stages", "texts", "reviews", "answer", "review"]; // their first word is a run's id
/**
 * Runs a command of runs.mjs → its JSON, or null when it prints none. Throws its error. One about a run is
 * run on that run's machine, any other on `machine`; null: this computer.
 */
export async function command(args: string[], timeout = 60000, machine: string | null = null): Promise<unknown> {
  const [name, id, ...rest] = args, about = OF_A_RUN.includes(name);
  const on = about ? machineOf(id) : machine;
  const r = await script(on, HELPER, about ? [name, bareOf(id), ...rest] : args, timeout);
  if (r.code) throw new Error(failure(on, r));
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

/**
 * The answer the person pressed for a run's open question, or null: { option, sending, error }.
 * It is sending until it fails or the list brings it. The view that sent it can be closed or
 * reloaded meanwhile, so that ends by itself.
 */
export function answerOf(run: Run): { option: number; sending: boolean; error: string } | null {
  const a = store().answers?.[run.id];
  if (!a || a.asked !== run.asked) return null;
  // `claimed`: the list only knows that an answer was begun. While this one is on its way, that is it.
  if (run.answered && (a.error || !run.answered.claimed)) return null;
  return { option: a.option, sending: !a.error && Date.now() - a.at < ANSWER_TIMEOUT + LIST_EVERY, error: a.error };
}

/** Sends an option of a run's question to its orchestrator, unless one is on its way. */
export async function answer(run: Run, option: number): Promise<void> {
  if (answerOf(run)?.sending) return;
  const mine = { asked: run.asked, option, at: Date.now(), error: "" };
  (store().answers ??= {})[run.id] = mine;
  changed();
  try { await command(["answer", run.id, String(option), "--asked", String(run.asked)], ANSWER_TIMEOUT); }
  catch (e) { mine.error = messageOf(e); }
  refresh();
  changed();
}

/** What the list says was answered to a review of a run, or null: the open one's answer, else what its history kept. */
export const answeredOf = (run: Run, id: string | undefined): Answer | null => (run.review?.id === id && run.answered) || (run.reviews?.find((r) => r.id === id)?.answer ?? null);

/** Like answerOf, for the answer the person pressed for review `id`: { answer, sending, error }. */
export function reviewOf(run: Run, id: string | undefined = run.review?.id): { answer: "approve" | "comment"; sending: boolean; error: string } | null {
  const a = store().reviews?.[run.id + "/" + id], answered = a && answeredOf(run, id);
  if (!a || (answered && (a.error || !answered.claimed))) return null;
  return { answer: a.answer, sending: !a.error && Date.now() - a.at < ANSWER_TIMEOUT + LIST_EVERY, error: a.error };
}

/** Sends "approve", or "comment" with its text, for review `id` to the run's orchestrator, unless an answer is on its way. True when this call's command succeeded. */
export async function review(run: Run, id: string, answer: "approve" | "comment", text = ""): Promise<boolean> {
  if (reviewOf(run, id)?.sending) return false;
  const mine = { answer, at: Date.now(), error: "" };
  (store().reviews ??= {})[run.id + "/" + id] = mine; // a store made by an older copy has none
  changed();
  try { await command(["review", run.id, id, answer, ...(answer === "comment" ? ["--text", text] : [])], ANSWER_TIMEOUT); }
  catch (e) { mine.error = messageOf(e); }
  refresh();
  changed();
  return !mine.error;
}

// ---------- one copy's part ----------

/**
 * Call once in init, never while checking(). Redraws this copy after each change, and lets it lead
 * when no other copy does. `onChange(cx)` runs before each redraw.
 */
export function join(cx: Context, onChange: ((cx: AsyncContext) => void) | null = null): void {
  const me: Me = { term: null, watch: null, listing: null };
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

// No await between the check and the claim, so of two mods that tick together one leads.
function tick(cx: Context, me: Me) {
  const s = store(), now = Date.now();
  if (!me.term || s.leader !== me.term) {
    if (now - s.beat < LEADER_GONE) return;
    me.watch?.cancel(); // from an earlier term
    const term = (s.leader = me.term = {});
    want(); // the copy before may have ended in the middle of a list
    for (const m of Object.values(allFar())) m.busy = 0; // of another machine's too
    cx.spawn(async (cx) => watch(cx, me, term));
  }
  s.beat = now;
  announce(s);
  reap(s, now);
  // Closed mods leave their waiter behind until the next list: don't let them pile up without one.
  if (s.waiters.length > MAX_WAITERS) wake();
  if (now - s.loadedAt >= LIST_EVERY && window()?.visible) want();
  list(cx, me);
  listFar(cx, me, now);
}

/** The runs of all machines as they were listed. */
const everyRun = (s: Store): Run[] => [...(s.runs ?? []), ...Object.values(allFar()).flatMap((m) => m.runs ?? [])];

function announce(s: Store) {
  const runs = everyRun(s);
  if (!runs.length) return;
  const { notes, told } = toTell(runs, listTerminals(), s.told);
  s.told = told;
  for (const note of notes) notify(note);
}

// Over, and no viewer shows it: nobody would ever close it.
function reap(s: Store, now: number) {
  const runs = everyRun(s);
  if (!runs.length) return;
  const ending = (s.ending ??= {}); // a store made by an older copy has none
  for (const id of toEnd(runs, listTerminals(), now)) {
    if (now - (ending[id] ?? 0) < END_AGAIN) continue;
    ending[id] = now;
    command(["reap", id]).catch(() => {}); // the list can be old: the helper looks again
  }
}

// Lists until nothing newer is asked for, one list at a time.
function list(cx: Context, me: Me) {
  const s = store(), term = me.term;
  if (me.listing === term || s.wanted <= s.loadedAt) return;
  me.listing = term;
  cx.spawn(async (cx) => {
    while (s.leader === term && s.wanted > s.loadedAt) {
      const asked = s.wanted;
      let runs = s.runs, error = "";
      try { runs = listedRuns(await command(["list"])); } catch (e) { error = messageOf(e); }
      await cx.sleep(0);
      if (s.leader !== term) break; // the next leader lists by itself
      const same = error === s.error && JSON.stringify(runs) === JSON.stringify(s.runs);
      Object.assign(s, { runs, error, loadedAt: asked });
      if (same) wake(); else changed();
    }
    if (me.listing === term) me.listing = null;
  });
}

// Another machine's folders can't be watched: its runs are asked for again and again, one list at a time.
function listFar(cx: Context, me: Me, now: number) {
  const all = allFar(), here = otherMachines();
  for (const name of Object.keys(all)) if (!here.some((m) => m.name === name)) { delete all[name]; changed(); }
  for (const { name, layout } of here) {
    const m = farOf(name);
    if (layout !== "ready" || now < m.next || (m.busy && now - m.busy < FAR_STUCK)) continue;
    m.busy = now;
    m.next = now + FAR_FAILED; // refresh() can ask again while this one runs
    cx.spawn(async (cx) => askFar(cx, name, m, now));
  }
}

async function askFar(cx: AsyncContext, name: string, m: Far, asked: number) {
  let answer: FarList | null = null, none = false, error = "";
  try {
    const r = await script(name, HELPER, ["list", "--unless", m.stamp ?? "none"], FAR_TIMEOUT);
    none = absent(r, HELPER);
    if (r.code && !none) throw new Error(failure(name, r));
    if (!none) answer = farList(JSON.parse(r.stdout));
  } catch (e) {
    if (e instanceof Error && "missing" in e && e.missing && !m.runs) none = true; // herdr-factory needs both: it was never there
    else error = messageOf(e);
  }
  await cx.sleep(0);
  if (m.busy !== asked || allFar()[name] !== m) return; // given up, or the machine is gone
  m.busy = 0;
  if (error || none) m.place = null; // it can have been installed or moved: look again
  const known = Boolean(m.runs || m.none), before = JSON.stringify(answer?.same ? null : m.runs);
  if (answer) m.seen = Date.now();
  if (answer && !answer.same) Object.assign(m, { runs: answer.runs.map((r) => runFrom(name, r)), stamp: answer.stamp ?? null });
  if (none) Object.assign(m, { runs: null, stamp: null });
  const same = error === m.error && none === m.none && known === Boolean(m.runs || none) && (!answer || answer.same || JSON.stringify(m.runs) === before);
  Object.assign(m, { error, none });
  const going = m.runs?.some((r) => r.status === "running" || r.status === "needs-you");
  if (m.next) m.next = Date.now() + (error ? FAR_FAILED : none ? FAR_NONE : !window()?.visible ? FAR_HIDDEN : going ? FAR_GOING : FAR_IDLE);
  if (!same) changed();
}

// Agents write scratch files under a run's agents/ folder: only a run's own files matter.
function matters(path: string) {
  const root = FOLDER() + "/";
  return !path.startsWith(root) || /^[^/]+(\/(run\.json|events\.jsonl|report\.md))?$/.test(path.slice(root.length));
}

async function watch(cx: AsyncContext, me: Me, term: object) {
  await exec("mkdir", ["-p", "-m", "700", FOLDER()]).catch(() => null); // a missing folder can't be watched
  for (;;) {
    await cx.sleep(0);
    if (store().leader !== term) return;
    me.watch = watchFolder(FOLDER());
    const paths = await me.watch.catch(() => []);
    if (!paths.length) await cx.sleep(LIST_EVERY); // it can't be watched: look now and then
    else if (!paths.some(matters)) continue;
    if (store().leader !== term) return;
    want();
    list(cx, me);
  }
}
