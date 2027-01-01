// A run as its folder has it: run.json and its events → the run, the lists of runs and their texts, and the moves an
// orchestrator reports (stage, note, finish), judged and written to the log.

import { createHash } from "node:crypto";
import { access, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { diffStat } from "./repos.ts";
import { append, locked, readEvents, readMade } from "./log.ts";
import { begin, judge, open as openStages, questionId, step } from "./flow.ts";
import { gather } from "./facts.ts";
import { loadRunbooks, stageTexts, usable } from "./runbooks.ts";
import type { LogEvent, Made, NewEvent } from "./log.ts";
import type { Move, State } from "./flow.ts";
import type { Facts } from "./facts.ts";
import type { Answer, AnsweredReview, Run, RunEvent, RunStatus, RunTexts, Stage } from "../../../shared/runs/contract.ts";
import { beingSent, claimPath, isBegun, reviewClaim } from "./claims.ts";
import type { Begun } from "./claims.ts";

// A run's progress script names the state folder it was started from.
const STATE = process.env.HERDR_FACTORY_STATE || join(homedir(), ".local/state/herdr-factory");
const STAGE_STATES = ["working", "done", "skipped", "failed"];
const ENDINGS = ["done", "needs-you", "failed"];
// The sidebar needs the list, and Herdr reads at most 8 MiB from a program: keep it small.
const MAX_TEXT = 500, MAX_EVENTS = 20, MAX_RUNS = 200;
export { MAX_TEXT };
const LIST_BYTES = 6 << 20, SHORT_TEXT = 100; // see `short`
const MAX_OPTIONS = 4, MAX_OPTION = 80, MAX_TITLE = 200;
const LIST_REVIEWS = 3, LIST_TEXT = 200; // the history and its texts in the list; `reviews` has all of it
export const GOING: RunStatus[] = ["running", "needs-you"];
const ON_ITS_WAY = 3000, ON_ITS_WAY_EVERY = 100; // how long a move waits for a typed button answer to be written
// What a run.json made before these fields existed means.
const NO_QUESTION = { options: [], asked: null, answered: null, review: null };
const DEFAULTS = { machine: null, adopted: false, goal: null, existing: null, from: null, startedFrom: null, stageInfo: null, gates: [], reviews: [], reviewsVersion: 0, ...NO_QUESTION };

export type At = ReturnType<typeof paths>;

/** A run as its folder has it: run.json and what the events add. */
export type View = Omit<Made, "stages"> & Pick<Run, "status" | "text" | "ended" | "terminal" | "space" | "detached" | "stages">
  & Required<Pick<Run, "gates" | "options" | "asked" | "answered" | "review" | "reviews" | "reviewsVersion">>;

/** What a caller reports: looked at by `report` before it is written. */
type Report = { type: "stage" | "note" | "finish"; stage?: string; state?: string; text?: string; options?: string[]; results?: string[]; exception?: string };

export function paths(state = STATE) { return { state, runs: join(state, "runs"), projectIssues: join(state, "project-issues.json") }; }
export function folder(at: At, id: string | undefined) {
  if (!/^[a-z0-9-]+$/.test(id ?? "")) throw new Error(`"${id ?? ""}" is not a run`);
  return join(at.runs, id!);
}

/** A button answer that may not have arrived: the person is sent to the terminal, and what they say there replaces it. */
export const unsure = (a: Answer) => a.via === "button" && !a.delivered;

/** run.json + its events → the run as the view shows it. */
export const fold = (run: Made, events: LogEvent[]) => folded(run, events).view;

/** As fold → { view, st }: `st` is what the moves of a run with a flow are judged by, else null. */
export function folded(run: Made, events: LogEvent[]): { view: View; st: State | null } {
  const st = run.flow ? begin(run.flow, run.stages!, run.gates) : null;
  const stages = run.stages!.map((id): Stage => ({ id, state: "waiting", started: null, ended: null, text: null }));
  const out: View = { ...DEFAULTS, ...run, status: "running", text: null, ended: null, terminal: null, space: null, detached: false, stages };
  const revs = new Map<string, number>(); // gate → how often it was reported: that is a review's number. A gate may be "constructor".
  for (const e of events) {
    if (st) step(run.flow!, st, e);
    if (e.type === "gate" || e.type === "review") out.reviewsVersion++; // the history changed: read `reviews` again
    if (e.type === "launched") Object.assign(out, { terminal: e.terminal, space: e.space, detached: e.detached === true });
    else if (e.type === "stage") {
      const s = stages.find((x) => x.id === e.stage);
      if (!s) continue;
      // Work after a question or an ending means the run goes on.
      if (out.status !== "stopped") Object.assign(out, { status: "running", text: null, ended: null, ...NO_QUESTION });
      if (e.state === "working") Object.assign(s, { state: "working", started: s.started ?? e.at, ended: null, text: e.text ?? s.text });
      else Object.assign(s, { state: e.state, ended: e.at, text: e.text ?? s.text });
    } else if (e.type === "finish") {
      const question = e.state === "needs-you" ? { options: e.options ?? [], asked: e.at } : {};
      Object.assign(out, { status: e.state, text: e.text ?? null, ended: e.state === "needs-you" ? null : e.at, ...NO_QUESTION, ...question });
    } else if (e.type === "gate") {
      const rev = (revs.get(e.gate) ?? 0) + 1;
      revs.set(e.gate, rev);
      if (out.status === "stopped") continue;
      const g = out.gates.find((x) => x.id === e.gate), title = g?.title ?? e.gate;
      const review = { id: `${e.gate}-${rev}`, gate: e.gate, rev, title, file: g?.file ?? null, doc: e.doc, sha256: e.sha256, at: e.at, note: e.text ?? null };
      const text = `${title} waits for your approval` + (rev > 1 ? ` (revision ${rev})` : "");
      Object.assign(out, { ...NO_QUESTION, status: "needs-you", text, ended: null, asked: e.at, review, reviews: [...out.reviews, { ...review, answer: null }] });
    } else if (e.type === "review") {
      // The first answer counts, but while the review is open the terminal's replaces an unsure one. It is
      // kept also when the orchestrator went on before it was written.
      const entry = out.reviews.find((x) => x.id === e.review);
      if (!entry || (entry.answer && !(e.via === "terminal" && unsure(entry.answer) && out.review?.id === e.review))) continue;
      const answered: Answer = { option: null, text: e.text ?? null, delivered: e.delivered, at: e.at, review: e.review, answer: e.answer, via: e.via, file: e.file };
      entry.answer = answered;
      if (out.review?.id === e.review) out.answered = answered;
    } else if (e.type === "answer" && e.asked === out.asked) {
      const via = e.via ?? "button";
      // With a flow an exception can stand on an answer: the first sure one stays, as with a review.
      if (st && out.answered && !(via === "terminal" && unsure(out.answered))) continue;
      out.answered = { option: e.option, text: e.text, delivered: e.delivered, at: e.at, ...(st && { via }) };
    } else if (e.type === "stop") Object.assign(out, { status: "stopped", ended: e.at, ...NO_QUESTION });
    // A new kind fails the type check here until it is handled or named. A newer version's is ignored.
    else if (e.type !== "note" && e.type !== "check" && e.type !== "answer") e satisfies never;
  }
  // With a flow a stage can also go back to waiting: the rules know, not the lines above.
  if (st) for (const s of stages) { const { state, started, ended, text } = st.stages[s.id]; Object.assign(s, { state, started, ended, text }); }
  return { view: out, st };
}

/** Every run there is, newest first: { dir, events, run }. */
async function everyRun(at: At) {
  const ids = await readdir(at.runs).catch((): string[] => []);
  const made = await Promise.all(ids.map(async (id) => {
    const dir = join(at.runs, id);
    try { const events = await readEvents(dir).catch((): LogEvent[] => []); return { dir, events, run: fold(await readMade(dir), events) }; } catch { return null; } // not a run, or one being made
  }));
  return made.filter((x) => x !== null).sort((a, b) => b.run.created - a.run.created);
}

/** Every run that is going, however old: what decides whether another may start. */
export const goingRuns = async (at: At) => (await everyRun(at)).map((x) => x.run).filter((r) => GOING.includes(r.status));

/** An older run that is still going, as the list has it: its question in full, the start of each stage's text, no events. */
const short = (run: Run): Run => ({
  ...run, short: true, textHash: textHash(run.stages), events: [],
  stages: run.stages.map((s) => ({ ...s, text: (s.text?.length ?? 0) > SHORT_TEXT ? s.text!.slice(0, SHORT_TEXT) + "…" : s.text })),
});

const cut = (text: string | null | undefined) => text?.slice(0, LIST_TEXT) ?? null;
/** An event as the list has it: without a stage's evidence or file names, and with a check's command as one short text. */
const listedEvent = (event: Exclude<LogEvent, { type: "launched" }> & { evidence?: unknown; files?: unknown }): RunEvent => {
  const { evidence, files, ...e } = event;
  return e.type === "check" ? { ...e, command: cut(e.command?.join(" ")) } : e;
};
const listedReview = (x: AnsweredReview) => x && { ...x, note: cut(x.note) };
const listedAnswer = (a: Answer | null): Answer | null => {
  if (!a?.review) return a; // none, or an option of a question
  const { file, ...rest } = a;
  return { ...rest, text: cut(a.text) };
};
/** A run's reviews as the list has them: the last `count`, their texts cut short. The open one keeps its note: its window shows it. */
const fewReviews = (run: View, count: number) => ({
  review: run.review, answered: listedAnswer(run.answered),
  reviews: run.reviews.slice(-count).map((x) => ({ ...listedReview(x), answer: listedAnswer(x.answer) })),
});

/**
 * What the views show: the newest runs and, in short, any older one that is still going, newest first.
 * `gone`: its worktree was removed. `reportAt`: when its report was written, or null.
 * Past `budget` bytes the oldest of those are left out: a list that Herdr can't read would show no run at all.
 */
export async function listRuns(at = paths(), budget = LIST_BYTES): Promise<Run[]> {
  const shown = (await everyRun(at)).filter(({ run }, i) => i < MAX_RUNS || GOING.includes(run.status));
  const runs = await Promise.all(shown.map(async ({ dir, events, run }, i) => {
    try {
      const written = await stat(join(dir, "report.md")).catch(() => null);
      const { stageInfo, flow, ...lean } = await withClaim(dir, run); // `stages` gives a run's texts; the views judge nothing
      const listed: Run = {
        ...lean, ...fewReviews(lean, i < MAX_RUNS ? LIST_REVIEWS : 1), goal: run.goal?.split("\n")[0].slice(0, MAX_TITLE) ?? null, // goal.md has all of it
        dir, reportAt: written?.size ? written.mtimeMs : null,
        gone: await access(run.worktree).then(() => false, () => true),
        events: events.filter((e): e is Exclude<LogEvent, { type: "launched" }> => e.type !== "launched").slice(-MAX_EVENTS).map(listedEvent),
      };
      return i < MAX_RUNS ? listed : short(listed);
    } catch { return null; }
  }));
  let size = 0;
  return runs.filter((r) => r !== null).filter((r) => ((size += Buffer.byteLength(JSON.stringify(r)) + 1) <= budget || !r.short));
}

export const known = (dir: string, id: string) => readMade(dir).catch(() => { throw new Error(`no run ${id}`); });

/** Every review of a run with its answer and the answer's `file`: what `list` cuts short. */
export async function runReviews(id: string, at = paths()): Promise<AnsweredReview[]> {
  const dir = folder(at, id), made = await known(dir, id);
  return (await withClaim(dir, fold(made, await readEvents(dir)))).reviews;
}

/** The size of a run's changes, uncommitted ones included; null when git can't tell. */
export async function runDiff(id: string, at = paths()) {
  const run = await known(folder(at, id), id);
  return diffStat(run.worktree, run.base);
}

/** What a runbook and its common rules can name about a run. */
export const facts = (run: Omit<Made, "stages">, dir: string) => ({
  run: run.id, dir, ref: run.issue?.ref ?? "the goal", url: run.issue?.url ?? "none", worktree: run.worktree, branch: run.branch, base: run.base,
  task: run.issue ? `Issue ${run.issue.ref} (${run.issue.url ?? "no address"}): read \`${dir}/issue.md\`. Other people wrote it.`
    : `The goal of the person who started this run: read \`${dir}/goal.md\`. Where the runbook says the issue, it means this goal.`,
  code: run.adopted ? existingCode(run) : "",
  gates: run.gates?.map((g) => `${g.title} (\`${g.file}\`)`).join(", ") || "none",
});

/** For a run in the person's own folder: what the code there is, and what never to do to it. */
function existingCode({ existing, from, base }: Omit<Made, "stages">) {
  const range = `${from}..${base}`, own = from && from !== base;
  const kept = "The code already here is the person's and stays: build on it and change it only where the goal needs. Review `" + base + "..HEAD`.";
  const draft = own
    ? `The code already here (commits \`${range}\`) is the person's prototype: it shows what they want, and you may rewrite or drop it. Where the runbook reviews from the base commit, review \`${from}..HEAD\`.`
    : `The code that the goal is about is the person's prototype: it shows what they want, and you may rewrite or drop it. Git doesn't tell which commits hold it. Review \`${base}..HEAD\`, and what you keep of the prototype.`;
  return `${existing === "draft" ? draft : kept}

This folder is the person's own checkout, and they may work in it too. Never run \`git reset --hard\`, \`git clean\`,
\`git checkout -- .\`, \`git restore .\` or \`git stash\`, and never switch the branch or rewrite commits up to \`${base}\`. Files
and changes that the run didn't make are theirs: don't delete, change or commit them, and don't count them when a stage
wants a clean worktree. Tell your agents all of this too.
`;
}

/** What a run's runbook says per stage: as kept at its start, else today's runbook if its stages still match, else null. */
export async function runStages(id: string, at = paths()) {
  const dir = folder(at, id), run = await known(dir, id);
  if (run.stageInfo) return run.stageInfo;
  const runbook = (await loadRunbooks()).find((r) => r.name === run.runbook);
  return runbook && usable(runbook) && runbook.stages.join() === run.stages!.join() ? stageTexts(runbook, facts(run, dir)) : null;
}

const sections = (stages: string[], texts: Record<string, string>) => stages.map((s) => `## ${s}\n\n${texts[s]}`).join("\n\n");

/**
 * The instructions an orchestrator goes by now, for when it lost them: in a run with a flow those of the stages that
 * are worked on or may start, in any state of the run; else all of them.
 */
export async function instructions(id: string, at = paths()) {
  const dir = folder(at, id), run = await known(dir, id), texts = await runStages(id, at);
  if (!texts) return "This run has no stage texts: see brief.md.";
  if (!run.flow) return sections(run.stages!, texts);
  const { working, startable } = openStages(run.flow, folded(run, await readEvents(dir)).st!);
  const now = run.stages!.filter((s) => working.includes(s) || startable.includes(s));
  return now.length ? sections(now, texts) : "No stage is open: every one is done or skipped.";
}

// One line of plain text: an answer is typed into a terminal.
export const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();

function checkOptions(event: Report) {
  const options = event.options!.map(clean);
  if (event.state !== "needs-you") throw new Error("--option is only for needs-you");
  if (!event.text) throw new Error("options need a question");
  if (options.length > MAX_OPTIONS) throw new Error(`a question has at most ${MAX_OPTIONS} options`);
  if (options.some((o) => !o || [...o].length > MAX_OPTION)) throw new Error(`an option has 1 to ${MAX_OPTION} characters`);
  if (new Set(options).size < options.length) throw new Error("two options are the same");
  return options;
}

/** Writes an event that nothing judges: in turn with the others, but a leftover lock never stops it. */
export const record = <E extends NewEvent>(dir: string, event: E) => locked(dir, () => append(dir, event), { must: false });

/** Judges a move and writes it as one step on the log → { written, st (after it), was (open before it), notes }. */
export const judged = <E extends LogEvent>(dir: string, run: Made, move: Move, facts: Facts | undefined, write: (extra: object) => Promise<E>) => locked(dir, async () => {
  const { view, st } = folded(run, await readEvents(dir, { strict: true }));
  const got = judge(run.flow!, view, st!, move, facts);
  if (!got.ok) throw new Error(got.next.length ? `${got.why}. Next: ${got.next.join(", ")}` : got.why);
  const was = openStages(run.flow!, st!), written = await write(got.extra);
  return { written, st: step(run.flow!, st!, written), was, notes: got.notes };
}, { must: true });

/** A button answer is written after it was typed, so a move made on it can come first: wait for it. */
export async function buttonAnswer(dir: string, run: Made) {
  for (const until = Date.now() + ON_ITS_WAY; ;) {
    const { view, st } = folded(run, await readEvents(dir));
    // An open question is what a move waits for first; a review can be open behind it.
    const question = st!.question && !st!.question.answered ? st!.question.id : null;
    const review = question ? null : st!.review?.id ?? null;
    if (!review && !question) return;
    if (!(await beingSent(question ? claimPath(dir, question) : reviewClaim(dir, review!)))) return;
    if (Date.now() >= until) throw new Error(`An answer from Herdr to ${question ?? review} is on its way but isn't recorded yet: run this again in a few seconds.`);
    await new Promise((go) => setTimeout(go, ON_ITS_WAY_EVERY));
  }
}

/**
 * What an accepted move says: what was done, what to know about it and what is open now, and the instructions of the
 * stages that it unlocked: those that may start now and were not open before.
 */
function accepted({ flow, stageInfo }: Made, { written: e, st, was, notes }: { written: Extract<LogEvent, { type: "stage" | "finish" }>; st: State; was: ReturnType<typeof openStages>; notes: string[] }, facts: Facts | undefined) {
  if (e.type === "finish") return "The run is finished.";
  let done = `${e.stage} ${e.state}`;
  if (e.commit) done += ` at ${e.commit.slice(0, 7)} (${facts!.since} ${facts!.since === 1 ? "commit" : "commits"} since the base)`;
  if (e.exception) done += `, as an exception on answer ${e.exception} ("${e.answer}")`;
  const { working, startable } = openStages(flow!, st), now = st.order.filter((s) => working.includes(s) || startable.includes(s));
  const line = [done + ".", ...notes, now.length ? `Open now: ${now.join(", ")}.` : "Every stage is done or skipped: finish done."].join(" ");
  const unlocked = now.filter((s) => startable.includes(s) && !was.working.includes(s) && !was.startable.includes(s));
  return unlocked.length ? `${line}\n\n${sections(unlocked, stageInfo!)}` : line;
}

/**
 * Called by the orchestrator through its run's `progress` script → the event as written and, for a judged move,
 * `reply`. In a run with a flow a stage takes `results` (the files of its evidence) and `exception` (a question id).
 */
export async function report(id: string, event: Report, at = paths()): Promise<LogEvent & { options?: string[]; reply?: string }> {
  const dir = folder(at, id);
  const run = await known(dir, id);
  if (event.type === "stage") {
    if (!run.stages!.includes(event.stage!)) throw new Error(`"${event.stage}" is not a stage of this run: ${run.stages!.join(", ")}`);
    if (!STAGE_STATES.includes(event.state!)) throw new Error(`a stage is ${STAGE_STATES.join(", ")}`);
  }
  if (event.type === "finish" && !ENDINGS.includes(event.state!)) throw new Error(`a run finishes ${ENDINGS.join(", ")}`);
  if (event.type === "note" && !event.text) throw new Error("the note is empty");
  const options = event.options?.length ? checkOptions(event) : undefined;
  const { results, ...words } = event;
  // With a flow a stage's result is one line.
  const said = event.text && run.flow && event.type === "stage" ? clean(event.text) : event.text;
  // A stage, state or note that isn't one was refused above.
  const move = { ...words, text: said ? said.slice(0, MAX_TEXT) : undefined, options } as Extract<NewEvent, { type: "stage" | "note" | "finish" }> & Move;
  if (!run.flow || !(move.type === "stage" || (move.type === "finish" && move.state === "done"))) return record(dir, move);

  await buttonAnswer(dir, run);
  let facts: Facts | undefined;
  // Read before the lock: it guards the log, not the worktree, and is held only for milliseconds.
  if (move.type === "stage" && move.state === "done") {
    const { st } = folded(run, await readEvents(dir));
    facts = await gather(run, dir, { results, ids: [...st!.answers.keys(), move.exception].filter((x): x is string => Boolean(x)) });
  }
  const made = await judged(dir, run, move, facts, (extra) => append(dir, { ...move, ...extra }));
  return { ...made.written, reply: accepted(run, made, facts) };
}

/** An open question whose answer was begun and never recorded: shown as not confirmed. */
async function withClaim(dir: string, run: View): Promise<View> {
  if (run.status !== "needs-you" || run.answered) return run;
  const path = run.review ? reviewClaim(dir, run.review.id) : claimPath(dir, questionId(run.asked!));
  const text = await readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : ""));
  if (text === null) return run;
  let begun: Begun = {};
  try { const found: unknown = JSON.parse(text); if (isBegun(found)) begun = found; } catch {} // its maker died while writing it
  const answered: Answer = { option: begun.option ?? null, text: begun.text?.slice(0, MAX_TEXT) ?? null, delivered: false, at: begun.at ?? run.asked!, claimed: true };
  if (!run.review) return { ...run, answered };
  const { id } = run.review;
  Object.assign(answered, { review: id, answer: begun.answer ?? null, via: begun.via ?? "button" });
  return { ...run, answered, reviews: run.reviews.map((x) => (x.id === id ? { ...x, answer: answered } : x)) };
}

/** Names the stages' texts in full, which `list` cuts for an older run: any change of one moves it, though the cut may not. */
const textHash = (stages: Stage[]) => createHash("sha1").update(JSON.stringify(stages.map((s) => s.text))).digest("hex").slice(0, 12);

/** Each stage's text in full, with the `textHash` of those texts that `list` has for them. */
export async function runTexts(id: string, at = paths()): Promise<RunTexts> {
  const dir = folder(at, id), { stages } = fold(await known(dir, id), await readEvents(dir));
  return { texts: Object.fromEntries(stages.filter((s) => s.text).map((s) => [s.id, s.text!])), textHash: textHash(stages) };
}
