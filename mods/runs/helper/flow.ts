// The rules of a run with a flow: what its runbook's header declares, the state its events give, and which move
// is accepted next. Pure: no file, git or clock. A move is judged when it is reported and only an accepted one is
// written, so `step` trusts every event.
//
//   flow   { version: 1, needs: { stage: [stage] }, optional: [stage], retry: { stage: n },
//            evidence: { stage: [{ kind: "file", file } | { kind: "commit" | "no-commit" | "clean" | "check" }
//              | { kind: "result", role, after?: { commit: true } | { stage } } | { kind: "current", stage }] } }
//   st     from begin(flow, run.stages, run.gates): { order: [stage], gates, stages: { stage: { state, started, ended, text, doneAt, commit } },
//            returns: { stage: n }, question: { id, answered } | null, answers: Map(id → { text, via, delivered, at }),
//            review: { id, gate } | null (the unanswered one, whatever the view shows), revs: Map(gate → reports),
//            used: Map(id → stage), checks: [{ key, command, code, signal, commit, moved, at, output }], stopped }
//   view   what `fold` of state.ts gives; read here: status, review, reviews, gates (those that are on)
//   facts  { head, headTime (seconds), since, changed, files, adopted, docs: { file: { size, mentions: [id] } | null },
//            results: [{ file, role, mtime } | { file, error }], error }; only `done` reads them
//   move   the event as it would be written: { type: "stage", stage, state, text, exception } | { type: "gate", gate }
//            | { type: "finish", state }
// judge → { ok: true, extra, used, notes } or { ok: false, why, next }: `extra` are the event's further fields,
// `used` the id of the exception that this move takes, `notes` sentences for the reply. A refusal reads `why. Next: next`.

import type { Run, StageState } from "../../../shared/runs/contract.ts";
import type { Facts } from "./facts.ts";
import type { Gate } from "./gates.ts";
import type { LogEvent } from "./log.ts";

type Item =
  | { kind: "file"; file: string } | { kind: "commit" | "no-commit" | "clean" | "check" }
  | { kind: "result"; role: string; after?: { commit?: true; stage?: string } } | { kind: "current"; stage: string };
export type Flow = { version: 1; needs: Record<string, string[]>; optional: string[]; retry: Record<string, number>; evidence: Record<string, Item[]> };

type CheckEvent = Extract<LogEvent, { type: "check" }>;
type Check = Pick<CheckEvent, "command" | "code" | "signal" | "commit" | "moved" | "at" | "output"> & { key: string };
type StageRules = { state: StageState; started: number | null; ended: number | null; text: string | null; doneAt: number | null; commit: string | null };
export type State = {
  order: string[]; gates: Gate[]; stages: Record<string, StageRules>; returns: Record<string, number>;
  question: { id: string; answered: boolean } | null; answers: Map<string, { text?: string; via: "button" | "terminal"; delivered: boolean; at: number }>;
  used: Map<string, string>; checks: Check[]; stopped: boolean; review: { id: string; gate: string } | null; revs: Map<string, number>;
};
type View = Pick<Run, "status" | "review"> & Required<Pick<Run, "gates" | "reviews">>;
export type Move = { type: LogEvent["type"]; stage?: string; state?: string; text?: string; exception?: string; gate?: string };
/** The further fields of an accepted move's event. */
type Extra = { exception?: string; commit?: string; evidence?: object[]; answer?: string };
type Judged = { ok: false; why: string; next: string[] } | { ok: true; extra: Extra; used: string | null; notes: string[] };
type Proof =
  | { held: object[]; note?: string; what?: undefined; detail?: undefined; remedy?: undefined }
  | { held?: undefined; note?: undefined; what: string; detail: (it: string) => string; remedy: string };
// Only `done` reads the facts, and it is given them.
const NO_FACTS: Facts = { head: null, headTime: null, since: null, changed: null, files: [], adopted: false, docs: {}, results: [], error: null };

const KEYS = ["needs", "optional", "retry", "evidence"];
const ROLES = ["scout", "oracle", "worker", "reviewer", "tester", "agent"];
const PLAIN = ["commit", "no-commit", "clean", "check"] as const;
const isPlain = (x: string): x is (typeof PLAIN)[number] => PLAIN.some((p) => p === x);
const HEADER = ["name", "title", "description", "match", "branch", "issue", "stages", "default", ...KEYS];

// ---------- the header ----------

/** Every stage that `stage` needs, directly or not. */
function allNeeds(needs: Flow["needs"], stage: string, found = new Set<string>()) {
  for (const s of needs[stage]) if (!found.has(s)) { found.add(s); allNeeds(needs, s, found); }
  return found;
}

function cycle(needs: Flow["needs"], stages: string[]) {
  const clear = new Set<string>();
  const walk = (s: string, path: string[]): string[] | null => {
    if (path.includes(s)) return [...path.slice(path.indexOf(s)), s];
    if (clear.has(s)) return null;
    for (const n of needs[s]) { const found = walk(n, [...path, s]); if (found) return found; }
    clear.add(s);
    return null;
  };
  for (const s of stages) { const found = walk(s, []); if (found) return found; }
  return null;
}

/** One letter off: missing, added, changed, or two swapped. */
function near(a: string, b: string) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const x = a.slice(i), y = b.slice(i);
  const odd = [...a].flatMap((c, n) => (c === b[n] ? [] : [n]));
  const swapped = a.length === b.length && odd.length === 2 && a[odd[0]] === b[odd[1]] && a[odd[1]] === b[odd[0]];
  return swapped || (x !== y && (x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1)));
}

/** The header parser keeps the last of two equal keys and drops a line without a colon: a rule would be lost unseen. */
function checkLines(raw: string) {
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  const keys = lines.filter((l) => l.includes(":")).map((l) => l.slice(0, l.indexOf(":")).trim());
  const flowing = keys.some((k) => KEYS.includes(k.toLowerCase()));
  for (const key of KEYS) {
    const odd = keys.find((k) => k !== key && k.toLowerCase() === key);
    if (odd) throw new Error(`"${odd}" must be written "${key}"`);
    if (keys.filter((k) => k === key).length > 1) throw new Error(`"${key}" is in the header twice`);
  }
  const lost = lines.find((l) => !l.includes(":") && (flowing || /^(needs|optional|retry|evidence)\b/i.test(l)));
  if (lost) throw new Error(`the header line "${lost}" has no colon (a key and its value are one line)`);
  // A misspelled key would drop its rules just as silently. Without a flow, other keys stay as they were.
  const unknown = keys.find((k) => !HEADER.includes(k) && (flowing || KEYS.some((key) => near(k.toLowerCase(), key))));
  if (unknown !== undefined) throw new Error(`"${unknown}" isn't a key of the header: ${HEADER.join(", ")}`);
}

/** A runbook's header → its flow, with every default filled in; null when it declares none. Throws what is wrong. */
export function parseFlow(head: Record<string, string>, stages: string[], raw = ""): Flow | null {
  checkLines(raw);
  if (!KEYS.some((k) => Object.hasOwn(head, k))) return null;
  const entries = (key: string) => {
    if (!head[key]) return [];
    const all = head[key].split(",").map((x) => x.trim());
    if (all.includes("")) throw new Error(`"${key}" has an empty entry: a comma too many, or a line that goes on below`);
    return all;
  };
  const known = (key: string, name: string) => { if (!stages.includes(name)) throw new Error(`"${key}" names "${name}", which isn't a stage`); };
  const once = (key: string, seen: Set<string>, name: string) => { known(key, name); if (seen.has(name)) throw new Error(`"${key}" has "${name}" twice`); seen.add(name); };

  const declared: Flow["needs"] = {}, seen = new Set<string>();
  for (const entry of entries("needs")) {
    const m = /^([a-z0-9-]+)\s*<\s*([a-z0-9-]+(?:\s*\+\s*[a-z0-9-]+)*)$/.exec(entry);
    if (!m) throw new Error(`"needs" must be like "review < build, deliver < review + verify": "${entry}"`);
    once("needs", seen, m[1]);
    const right = m[2].split("+").map((x) => x.trim()), mine = new Set<string>();
    for (const s of right) once("needs", mine, s);
    declared[m[1]] = right;
  }
  const needs = Object.fromEntries(stages.map((s, i) => [s, Object.hasOwn(declared, s) ? declared[s] : i ? [stages[i - 1]] : []]));
  const loop = cycle(needs, stages);
  if (loop) throw new Error(`"needs" has a cycle: ${loop.join(" < ")}`);

  const optional = new Set<string>();
  for (const s of entries("optional")) once("optional", optional, s);

  const retry: Flow["retry"] = {}, retried = new Set<string>();
  for (const entry of entries("retry")) {
    const m = /^([a-z0-9-]+)\s+([0-9])$/.exec(entry);
    if (!m) throw new Error(`"retry" must be like "build 1", with a number from 0 to 9: "${entry}"`);
    once("retry", retried, m[1]);
    retry[m[1]] = Number(m[2]);
  }

  const evidence: Flow["evidence"] = {}, proven = new Set<string>();
  for (const entry of entries("evidence")) {
    const m = /^([a-z0-9-]+)\s+(.+)$/.exec(entry), items = m?.[2].split("+").map((x) => x.trim());
    if (!items || items.includes("")) throw new Error(`"evidence" must be like "verify tester after build + check": "${entry}"`);
    const stage = m![1];
    once("evidence", proven, stage);
    const needed = (other: string, what: string) => {
      known("evidence", other);
      if (!allNeeds(needs, stage).has(other)) throw new Error(`"evidence": ${stage} can't use "${what}": ${stage} doesn't need ${other}`);
    };
    evidence[stage] = items.map((item): Item => {
      if (/^[a-z0-9][a-z0-9-]*\.md$/.test(item)) return { kind: "file", file: item };
      if (isPlain(item)) return { kind: item };
      const current = /^current\s+([a-z0-9-]+)$/.exec(item);
      if (current) { needed(current[1], item); return { kind: "current", stage: current[1] }; }
      const [, role, after] = /^([a-z]+)(?:\s+after\s+([a-z0-9-]+))?$/.exec(item) ?? [];
      if (!role || !ROLES.includes(role)) throw new Error(`"evidence": "${item}" isn't evidence: a file like criteria.md, commit, no-commit, clean, check, current <stage>, or ${ROLES.slice(0, -1).join(", ")}, ${ROLES.at(-1)} [after commit | after <stage>]`);
      if (!after) return { kind: "result", role };
      if (after === "commit") return { kind: "result", role, after: { commit: true } };
      needed(after, `after ${after}`);
      return { kind: "result", role, after: { stage: after } };
    });
  }
  return { version: 1, needs, optional: [...optional], retry, evidence };
}

// ---------- the state ----------

/** What a question is called in its answer. */
export const questionId = (asked: number) => "q" + asked.toString(36);

const WAITING: StageRules = { state: "waiting", started: null, ended: null, text: null, doneAt: null, commit: null };

/** The state of a run before its first event. `gates`: those of the run that are on. */
export function begin(flow: Flow, stages: string[], gates: Gate[] = []): State {
  return {
    order: [...stages], gates, stages: Object.fromEntries(stages.map((s) => [s, { ...WAITING }])), returns: Object.fromEntries(stages.map((s) => [s, 0])),
    question: null, answers: new Map(), used: new Map(), checks: [], stopped: false, review: null, revs: new Map(),
  };
}

const finished = (s: StageRules) => s.state === "done" || s.state === "skipped";

/** `stage` is worked on (again). Reopening a finished one takes back every stage that builds on it. */
function work(flow: Flow, st: State, stage: string, at: number) {
  const s = st.stages[stage];
  if (s.state === "working") return;
  if (finished(s)) for (const other of st.order) if (allNeeds(flow.needs, other).has(stage)) {
    Object.assign(st.stages[other], { state: "waiting", started: null, ended: null, doneAt: null, commit: null });
    st.returns[other] = Math.max(st.returns[other], 0); // done once more, its next return counts again
  }
  Object.assign(s, { state: "working", started: s.started ?? at, ended: null, doneAt: null, commit: null });
}

/** One event of the log into the state → the same state, changed. */
export function step(flow: Flow, st: State, e: LogEvent): State {
  if (e.type === "stage") {
    if (!Object.hasOwn(st.stages, e.stage)) return st;
    const s = st.stages[e.stage];
    if (e.exception) st.used.set(e.exception, e.stage);
    if (e.state === "working") {
      if (s.state === "done") st.returns[e.stage]++;
      work(flow, st, e.stage, e.at);
      s.text = e.text ?? s.text;
    } else {
      const done = e.state === "done";
      Object.assign(s, { state: e.state, ended: e.at, text: e.text ?? s.text, doneAt: done ? e.at : null, commit: done ? e.commit ?? null : null });
    }
  } else if (e.type === "gate") {
    const gate = st.gates.find((g) => g.id === e.gate);
    const rev = (st.revs.get(e.gate) ?? 0) + 1; // as `fold` numbers them
    st.revs.set(e.gate, rev);
    if (gate && !st.stopped) {
      work(flow, st, gate.stage, e.at);
      st.review = { id: `${e.gate}-${rev}`, gate: e.gate };
    }
  } else if (e.type === "review") {
    if (st.review?.id === e.review) st.review = null;
  } else if (e.type === "finish") {
    if (e.state === "needs-you") st.question = { id: questionId(e.at), answered: false };
    // A new round: the first return after this one doesn't count.
    else if (e.state === "done") for (const s of st.order) st.returns[s] = -1;
  } else if (e.type === "answer") {
    const id = questionId(e.asked), had = st.answers.get(id), via = e.via ?? "button";
    // The first sure answer counts; the terminal's replaces a button's that may not have arrived.
    if (!had || (via === "terminal" && had.via === "button" && !had.delivered)) st.answers.set(id, { text: e.text, via, delivered: e.delivered, at: e.at });
    if (st.question?.id === id) st.question.answered = true;
  } else if (e.type === "check") {
    const { command, code, signal, commit, moved, at, output } = e;
    st.checks.push({ key: JSON.stringify(command), command, code, signal, commit, moved, at, output });
  } else if (e.type === "stop") st.stopped = true;
  // A new kind fails the type check here until it is handled or named. A newer version's is ignored.
  else if (e.type !== "launched" && e.type !== "note") e satisfies never;
  return st;
}

// ---------- what is next ----------

/** → { working, startable }: the stages that are being worked on, and those that may start. */
export function open(flow: Flow, st: State) {
  const met = (s: string) => flow.needs[s].every((n) => finished(st.stages[n]));
  return {
    working: st.order.filter((s) => st.stages[s].state === "working"),
    startable: st.order.filter((s) => !finished(st.stages[s]) && st.stages[s].state !== "working" && met(s)),
  };
}

const isStopped = (view: View, st: State) => st.stopped || view.status === "stopped";
const asking = (st: State) => st.question && !st.question.answered;
const newest = (view: View, gate: string) => view.reviews.findLast((r) => r.gate === gate);
/** The gate of `stage` that isn't approved, or null. */
const unapproved = (view: View, stage: string) => view.gates.find((g) => g.stage === stage && newest(view, g.id)?.answer?.answer !== "approved") ?? null;

const ANSWER_QUESTION = "wait for the person, then question-answer '<their words>'";
const answerReview = (review: { gate: string }) => `wait for the person, then gate-answer ${review.gate} approved|comment '<their words>'`;

/** [stage or null, move] */
function moves(flow: Flow, view: View, st: State): [string | null, string][] {
  if (isStopped(view, st)) return [];
  if (asking(st)) return [[null, ANSWER_QUESTION]];
  // After another finish the view shows the review no more: reporting the gate again replaces it.
  if (st.review) return [[null, view.review?.id === st.review.id ? answerReview(st.review) : `gate ${st.review.gate}`]];
  const { working, startable } = open(flow, st);
  if (st.order.every((s) => finished(st.stages[s]))) return [[null, "finish done"]];
  return [
    ...working.map((s): [string, string] => { const gate = unapproved(view, s); return [s, gate ? `gate ${gate.id}` : `${s} done`]; }),
    ...startable.map((s): [string, string] => [s, `${s} working`]),
  ];
}

export const nextMoves = (flow: Flow, view: View, st: State) => moves(flow, view, st).map(([, move]) => move);

// ---------- judging ----------

const and = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]);
const short = (commit: string) => commit.slice(0, 7);
const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
const a = (role: string) => (/^[ao]/.test(role) ? "an " : "a ") + role;
const commands = (check: Check) => `"${check.command.join(" ")}"`;
const how = (check: Check) => (check.signal ? `was ended there by ${check.signal} (${check.output})` : `failed there (exit ${check.code}, ${check.output})`);
const NAMED = 20; // files that a reply names; the log has more
export const listed = ({ files, changed }: { files: string[]; changed: number }) => files.slice(0, NAMED).join(", ") + (changed > Math.min(files.length, NAMED) ? ` and ${changed - Math.min(files.length, NAMED)} more` : "");

/**
 * One item of a stage's evidence → { held: [entry], note? } or { what, detail, remedy }. `detail(it)` says
 * why it is missing; `it` names the subject, which is "it" when nothing else is missing.
 */
function proof(item: Item, stage: string, st: State, facts: Facts): Proof {
  const again = `${stage} done`;
  const missing = (what: string, detail: string | ((it: string) => string), remedy = `${what}, then ${again}`) => ({ what, detail: typeof detail === "function" ? detail : () => detail, remedy });
  const head = facts.head;
  switch (item.kind) {
    case "file": {
      const found = facts.docs[item.file];
      return found ? { held: [{ ...item, size: found.size }] }
        : missing(item.file, (it) => `${it} isn't in the run folder, or is empty`, `write ${item.file} in the run folder, then ${again}`);
    }
    case "commit":
      return facts.since! > 0 ? { held: [{ ...item, since: facts.since }] } : missing("a commit", "there is no commit since the base", `commit, then ${again}`);
    case "no-commit":
      return facts.since === 0 ? { held: [item] }
        : missing("no commits since the base", `there ${facts.since === 1 ? "is 1 commit" : `are ${facts.since} commits`} since the base`, 'finish needs-you "<your question>"');
    case "clean": {
      if (!facts.changed) return { held: [item] };
      // What is uncommitted in the person's own checkout is theirs.
      const dirty = { changed: facts.changed, files: facts.files };
      if (facts.adopted) return { held: [{ ...item, ...dirty }], note: `Uncommitted in this handed-over space, left as it is: ${listed(dirty)}.` };
      return missing("a clean worktree", `${facts.changed === 1 ? "1 file is" : `${facts.changed} files are`} uncommitted (${listed(dirty)})`, `commit them, then ${again}`);
    }
    case "result": {
      const { role, after } = item, done = after?.stage ? st.stages[after.stage].doneAt : null;
      // A commit at any point of second t has the time t: only a later second proves "after".
      const late = (r: Facts["results"][number]) => (after?.commit ? Math.floor(r.mtime! / 1000) > facts.headTime! : !done || r.mtime! > done);
      const fits = (r: Facts["results"][number]) => !r.error && (role === "agent" || r.role === role);
      const held = facts.results.filter((r) => fits(r) && late(r));
      if (held.length) return { held: held.map((r) => ({ kind: "result", role: r.role, file: r.file, mtime: r.mtime })) };
      const since = after?.commit ? ` written after the last commit ${short(head!)} (${clock(facts.headTime! * 1000)})`
        : done ? ` written after ${after!.stage} was done (${clock(done)})` : "";
      const why = facts.results.map((r) => r.error ?? (fits(r) ? `${r.file} is from ${clock(r.mtime!)}` : `${r.file} is ${a(r.role!)}'s`));
      return missing(`${a(role)}'s result${since}`, why.join("; ") || "none is named", `${again} --result agents/<name>/<file>`);
    }
    case "check": {
      const latest = new Map(st.checks.filter((c) => c.commit === head).map((c) => [c.key, c]));
      const runs = [...latest.values()], good = (c: Check) => c.code === 0 && !c.signal && !c.moved, passed = runs.filter(good).at(-1);
      if (passed) {
        const others = runs.filter((c) => !good(c) && !c.moved).map((c) => `${commands(c)} ${how(c)}`);
        return { held: [{ kind: "check", command: passed.command, at: passed.at, output: passed.output }], note: others.length ? `Not needed, but look: ${others.join("; ")}.` : undefined };
      }
      const earlier = st.checks.findLast((c) => c.commit !== head && good(c));
      const why = runs.map((c) => (c.moved ? `${commands(c)} doesn't count, as the commit or the files changed while it ran` : `${commands(c)} ${how(c)}`));
      return missing(`a passed check at the last commit ${short(head!)}`, why.join("; ") || "none has run there" + (earlier ? `; the last one that passed was at ${short(earlier.commit)}` : ""),
        `run check <command> in the run folder again after a fix, then ${again}; or finish needs-you`);
    }
    case "current": {
      const other = st.stages[item.stage];
      if (other.state === "skipped" || (other.state === "done" && other.commit === head)) return { held: [{ ...item, commit: other.commit }] };
      return missing(item.stage, (it) => (other.commit ? `${it} was for ${short(other.commit)}, the last commit is ${short(head!)}` : `${it} is ${other.state}`), `${item.stage} working`);
    }
    default: throw new Error(`unknown evidence "${(item as { kind: string }).kind}"`);
  }
}

/** Why the answer to `id` can't be an exception now, or null. */
function noException(st: State, id: string) {
  if (st.used.has(id)) return `its answer was used for ${st.used.get(id)} already`;
  if (!st.answers.has(id)) return "there is no recorded answer to it";
  return st.question?.id === id ? null : `only the answer to the last question, ${st.question?.id}, can be named`;
}

/** Whether `move` is accepted now. Changes nothing. */
export function judge(flow: Flow, view: View, st: State, move: Move, facts: Facts = NO_FACTS): Judged {
  const { type, stage, state } = move;
  // Refused: the remedy first, then other moves, but none on the stage that was just refused.
  const no = (why: string, remedy: string[] = [], about: string | null = null): Judged => {
    const other = moves(flow, view, st).filter(([s]) => s === null || s !== about).map(([, m]) => m).filter((m) => !remedy.includes(m));
    return { ok: false, why, next: [...remedy, ...other.slice(0, 3)] };
  };
  const yes = (extra: Extra = {}, used: string | null = null, notes: string[] = []): Judged => ({ ok: true, extra, used, notes });
  const finishing = type === "finish" && state === "done";
  if (type !== "stage" && type !== "gate" && !finishing) return yes();

  // What nothing gets past: the run waits for the person.
  if (isStopped(view, st)) return no("The run is stopped");
  if (asking(st)) {
    const what = type === "stage" ? "No stage moves" : type === "gate" ? "No gate is reported" : "The run can't finish done";
    return no(`${what} while question ${st.question!.id} has no answer`, [ANSWER_QUESTION]);
  }
  const review = st.review;
  if (review && !(type === "gate" && move.gate === review.gate)) {
    const what = type === "stage" ? "No stage moves" : type === "gate" ? "No other gate is reported" : "The run can't finish done";
    if (view.review?.id === review.id) return no(`${what} while ${review.id} waits for approval`, [answerReview(review)]);
    return no(`${what} while ${review.id} has no answer: report that gate again`, [`gate ${review.gate}`]);
  }

  if (finishing) {
    const left = st.order.filter((s) => !finished(st.stages[s]));
    return left.length ? no(`finish done needs every stage done or skipped: ${left.map((s) => `${s} is ${st.stages[s].state}`).join(", ")}`) : yes();
  }

  const gate = type === "gate" ? view.gates.find((g) => g.id === move.gate) : null;
  const name = (gate ? gate.stage : stage)!, s = st.stages[name];
  const unmet = flow.needs[name].filter((n) => !finished(st.stages[n]));
  if (unmet.length) {
    const states = unmet.map((n) => st.stages[n].state), same = states.every((x) => x === states[0]);
    const detail = unmet.length === 1 ? `it is ${states[0]}` : same ? `${unmet.length === 2 ? "both" : "all"} are ${states[0]}` : unmet.map((n, i) => `${n} is ${states[i]}`).join(", ");
    return no(`${gate ? `gate ${gate.id}` : name} needs ${and(unmet)}: ${detail}`, [], name);
  }
  if (gate) return yes();

  if (state !== "working" && finished(s)) return no(`${name} is ${s.state} already: only working moves a finished stage`, [`${name} working`], name);
  if (state === "skipped") {
    const on = view.gates.find((g) => g.stage === name);
    if (on) return no(`${name} can't be skipped: it has the approval gate ${on.title}`, [], name);
    if (!flow.optional.includes(name)) return no(`${name} can't be skipped: this runbook doesn't make it optional`, [], name);
  }
  const items = (state === "done" && Object.hasOwn(flow.evidence, name) && flow.evidence[name]) || [];
  const reported = items.some((i) => i.kind === "file" && i.file === "report.md");
  /** The exceptions that report.md doesn't name. */
  const unnamed = (ids: string[]) => (reported ? ids.filter((id) => !facts.docs["report.md"]?.mentions.includes(id)) : []);
  const mention = (ids: string[]) => no(`${name} needs report.md to name ${ids.length === 1 ? "the exception" : "the exceptions"} ${and(ids)}`, [`write it into report.md, then ${name} done`], name);
  if (state === "done") {
    if (!move.text?.trim()) return no(`${name} done needs its result in one line`, [`${name} done "<the result in one line>"`], name);
    const pending = unapproved(view, name);
    if (pending) {
      const last = newest(view, pending.id);
      const detail = !last ? "it hasn't been reported" : `${last.id} has ${last.answer?.answer === "comment" ? "a comment" : "no answer"}`;
      return no(`${name} needs the approval of ${pending.title}: ${detail}`, [last?.answer ? `${name} working, then gate ${pending.id}` : `gate ${pending.id}`], name);
    }
    if (facts.error) return no(facts.error, [], name);
    const lacking = unnamed([...st.used.keys()]);
    if (lacking.length) return mention(lacking);
  }

  // What an exception can pass: the retry limit and missing evidence.
  const proofs = items.map((item) => ({ item, ...proof(item, name, st, facts) }));
  const gaps = proofs.filter((p) => !p.held);
  const limit = Object.hasOwn(flow.retry, name) ? flow.retry[name] : null;
  const spent = state === "working" && s.state === "done" && limit !== null && st.returns[name] >= limit;
  let why: string | null = null, remedy: string[] = [];
  if (spent) {
    why = `${name} can't start again: it went back ${st.returns[name]} ${st.returns[name] === 1 ? "time" : "times"}, and this runbook allows ${limit}`;
    remedy = [`finish needs-you "<your question>"; with the answer recorded, stage ${name} working --exception <question id>`];
  } else if (gaps.length) {
    why = `${name} needs ${and(gaps.map((g) => g.what!))}: ${gaps.map((g) => g.detail!(gaps.length === 1 ? "it" : g.what!)).join("; ")}`;
    remedy = [...new Set(gaps.map((g) => g.remedy!))];
  }
  const id = why ? move.exception || null : null;
  if (why) {
    if (!id) return no(why, remedy, name);
    const bad = noException(st, id);
    if (bad) return no(`${why}. The exception ${id} doesn't count: ${bad}`, remedy, name);
    if (unnamed([id]).length) return mention([id]);
  }

  const extra: Extra = {}, notes = proofs.flatMap((p) => (p.note ? [p.note] : []));
  if (move.exception) extra.exception = undefined; // one that isn't needed isn't written, so it isn't used up
  if (state === "done") {
    extra.commit = facts.head!;
    extra.evidence = proofs.flatMap((p) => p.held ?? [{ ...p.item, missing: p.detail!("it") }]);
  }
  if (id) {
    Object.assign(extra, { exception: id, answer: (st.answers.get(id)!.text ?? "").slice(0, 200) });
    if (gaps.length) notes.push(`Missing: ${and(gaps.map((g) => g.what!))}.`);
    const later = st.order.find((x) => Object.hasOwn(flow.evidence, x) && flow.evidence[x].some((i) => "file" in i && i.file === "report.md"));
    if (later && !facts.docs?.["report.md"]?.mentions.includes(id)) notes.push(`Name ${id} in report.md: ${later} needs it.`);
  }
  return yes(extra, id, notes);
}
