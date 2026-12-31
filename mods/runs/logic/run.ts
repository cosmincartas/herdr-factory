// What the Run tab lists of a run's stages and agents.

const FINISHED: readonly string[] = ["done", "skipped", "failed"];

/** What an agent does, from the status Herdr reports. */
export const doing = (x: { status?: string | null }): string =>
  (({ blocked: "needs you", working: "working", error: "error", done: "done" }) as Record<string, string>)[x.status!] ?? (x.status ? "waiting" : "starting");

/** The finished stages, newest first: a stage that has no end yet ended with the run, at `over` (null: it is going). */
export function finishedStages<S extends { state: string; ended: number | null }>(stages: S[], over: number | null, now: number): S[] {
  const ended = (s: S) => s.ended ?? over ?? now;
  return stages.filter((s) => FINISHED.includes(s.state)).reverse().sort((a, b) => ended(b) - ended(a));
}

/**
 * Whether the selected stage has a row of its own, as nothing else shows it: one not started, or one whose text the box
 * doesn't say as its own (a question, "Answer sent", a stopped run, another working stage). `at`: the run's current
 * stage; `said`: the box's text.
 */
export function ownRow(selected: { id: string; state: string; text: string | null } | undefined, at: { id: string } | null, said: string): boolean {
  return Boolean(selected && !FINISHED.includes(selected.state) && (selected.state === "waiting" || (selected.text && !(selected.id === at?.id && selected.text === said))));
}
