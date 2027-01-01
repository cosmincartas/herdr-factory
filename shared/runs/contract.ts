// What mods/runs/helper/runs.ts prints and the views read. The helper of another machine can be older or newer than
// these views, so its JSON is `unknown` until listedRuns has looked at it.

// A newer version can write a value that isn't in these unions. It is kept and shown as it is: never take a union
// here as complete.
export type StageState = "waiting" | "working" | "done" | "skipped" | "failed";
export type RunStatus = "running" | "needs-you" | "done" | "failed" | "stopped";

export type Stage = { id: string; state: StageState; started: number | null; ended: number | null; text: string | null };
type Issue = { key: string; ref: string; title: string; url?: string | null };
type Gate = { id: string; title: string; stage: string; file: string };

/** The answer to a question (`option`) or to a review (`review`, `answer`). `claimed`: begun, and not recorded yet. */
export type Answer = {
  option: number | null; text?: string | null; delivered: boolean; at: number; via?: "button" | "terminal";
  review?: string; answer?: "approved" | "comment" | null; file?: string; claimed?: true;
};
type Review = { id: string; gate: string; rev: number; title: string; file: string | null; doc: string; sha256: string; at: number; note: string | null };
export type AnsweredReview = Review & { answer: Answer | null };

// One type per kind. `launched` is not listed.
type Event<Kind extends string, More = unknown> = { type: Kind; at: number; text?: string } & More;
export type RunEvent =
  | Event<"stage", { stage: string; state: Exclude<StageState, "waiting">; commit?: string; exception?: string; answer?: string }>
  | Event<"finish", { state: "done" | "needs-you" | "failed"; options?: string[] }>
  | Event<"note">
  | Event<"gate", { gate: string; doc: string; sha256: string }>
  | Event<"review", {
      review: string; gate: string; rev: number; answer: "approved" | "comment"; file: string; sha256: string;
      via: "button" | "terminal"; delivered: boolean; typed?: string | null;
    }>
  | Event<"answer", { asked: number; option: number | null; delivered: boolean; via?: "button" | "terminal" }>
  | Event<"check", {
      command: string | null; code: number | null; signal?: string; commit: string; moved?: true;
      output: string; bytes: number; cut?: true; changed?: number;
    }>
  | Event<"stop">;

/** A run as `list` has it. Optional: what an older version doesn't print (DEFAULTS in state.ts), or only some runs have. */
export type Run = {
  id: string; created: number; runbook: string; runbookTitle: string;
  status: RunStatus; text: string | null; ended: number | null;
  stages: Stage[]; events: RunEvent[];
  issue?: Issue | null; goal?: string | null;
  repo: string; worktree: string; branch: string; base: string;
  from?: string | null; startedFrom?: string | null; adopted?: boolean; existing?: "draft" | "keep" | null;
  machine?: string | null; terminal: string | null; space: string | null; detached?: boolean;
  gates?: Gate[]; options?: string[]; asked?: number | null; answered?: Answer | null;
  review?: Review | null; reviews?: AnsweredReview[]; reviewsVersion?: number;
  dir: string; reportAt: number | null; gone: boolean;
  /** An older run that is still going: its stages' texts are cut, `textHash` names the whole ones (not before #47). */
  short?: true; textHash?: string;
  /** Not from the helper: the store sets it on a run whose machine isn't reached, to when it last was. */
  away?: number;
};
/** `list --unless <stamp>`. */
export type FarList = { same: true } | { same?: undefined; stamp: string | null; runs: Run[] };

/** Whether JSON read from a helper is an object. */
export const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
/** `reviews <run>`: every review, its texts whole. */
export type RunReviews = { reviews: AnsweredReview[] };
/** `diff <run>`; null: git can't tell. */
export type RunDiff = { diff: string | null };
/** `viewer <run>`: the tab that shows the orchestrator. */
export type RunViewer = { folder: string; argv: string[] };
/** `texts <run>`: each stage's whole text, by stage id. */
export type RunTexts = { texts: Record<string, string>; textHash: string };
/** `stages <run>`: what the runbook told the agent, by stage id; null: it wasn't kept for this run. */
export type RunStages = { stages: Record<string, string> | null };

/** A runbook as `options` offers it. One that failed to load has `error`, why, and no title, description or stages. */
export type OfferedRunbook = {
  name: string;
  gates: { id: string; title: string; on: boolean | null }[]; gatesError?: string | null; // `on` null: the gate settings can't be used
} & (
  | { title: string; description: string; stages: string[]; error?: undefined }
  | { title?: undefined; description?: undefined; stages?: undefined; error: string }
);
/** A folder as git has it. `files`: the first of the `changed` ones. */
type Tree = {
  top: string; repo: string; branch: string | null; head: string | null; isDefault: boolean; from: string | null; busy: string | null;
  changed: number; files: string[]; conflicted: number;
};
/** `options --worktree …`: what a hand-over of a space's folder would find. */
export type HandOptions = { runbooks: OfferedRunbook[]; suggested: string | null; missing: string[]; tree: Tree | null; problem?: string | null };

/** A branch `options --root` offers; `at`: its last commit, in seconds. `kind`: "local" or "remote". */
export type Branch = { ref: string; name: string; kind: string; at: number };
/** `options … --root …`: what a start in a project would use. `root.problem`: why it can't start there. */
export type ProjectOptions = {
  issue: { key?: string; ref?: string; title?: string } | null; root: { folder: string; problem: string | null };
  missing: string[]; branches: readonly Branch[]; defaultBase: { ref: string; name: string } | null;
  going: string | null; suggested?: string | null;
  runbooks: (OfferedRunbook & { branch: string | null; folder: string | null })[];
};
/** `gates` and `gates set`: the runbooks that have gates. `error`: why the file can't be used; `on` null: then. */
export type GateSettings = {
  file: string; error: string | null;
  runbooks: { name: string; title?: string; gates: (Gate & { on: boolean | null })[]; error: string | null }[];
};
/** `start`: the run that was made, as far as a view reads it. `viewer`: only with `--no-view`. */
export type Started = { id: string; worktree: string; viewer?: RunViewer };

/**
 * Whether a list entry is a run: an object with an id. The rest is taken as the helper wrote it, also a status or a
 * stage's state of a newer version: a stricter look would stop showing what shows today (and the fixtures of the
 * existing tests, some of which have no `stages` or `events`).
 */
const isRun = (x: unknown): x is Run => record(x) && typeof x.id === "string";

/** The runs of what `list` printed, without the entries that aren't runs. Throws when it printed no list. */
export function listedRuns(printed: unknown): Run[] {
  if (!record(printed) || !Array.isArray(printed.runs)) throw new Error("runs.mjs printed no list of runs");
  return printed.runs.filter(isRun);
}
/** As listedRuns, for `list --unless`. */
export function farList(printed: unknown): FarList {
  if (record(printed) && printed.same === true) return { same: true };
  return { stamp: record(printed) && typeof printed.stamp === "string" ? printed.stamp : null, runs: listedRuns(printed) };
}
