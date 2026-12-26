// The rules of the Dashboard: which group a run is in, which project it belongs to, what the filters
// keep and in which order, and what the screen says. Pure, tested by node.

import { age } from "./issues.js";
import { condition, currentStage, duration, refOf, titleOf } from "./run-state.js";

export const GROUPS = [["needs", "Needs you"], ["working", "Working"], ["ended", "Ended"]];
export const OTHER = ""; // the project choice for runs that match none: no project's id is empty

/** When a run ended, as far as anyone knows: what an ended row shows and is ordered by. */
const endOf = (run) => run.ended ?? run.events?.at(-1)?.at ?? run.created;

/**
 * The project whose root is in the same repository as the run's `repo`, or null. `keyOf(folder)`: the
 * folder's repository, null when git didn't say. Then the path counts: a bare repository, which runs
 * made from its worktrees name, is its own key and git says nothing inside it.
 */
export function projectOf(run, projects, keyOf) {
  const key = keyOf(run.repo) ?? run.repo;
  return projects.find((p) => p.root === run.repo) ?? (key && projects.find((p) => keyOf(p.root) === key)) ?? null;
}

/** The name of a repository that is no project's. A bare one's folder is .bare inside it. */
const folderName = (path) => path?.replace(/\/\.(bare|git)\/?$/, "").split("/").filter(Boolean).at(-1) ?? "";

/** Every run with what the screen needs of it: [{ run, c: its condition, group, project, place: the project's name }]. */
export const entries = (runs, { terminals, now, projects, keyOf }) => runs.map((run) => {
  const c = condition(run, terminals, now), project = projectOf(run, projects, keyOf);
  return { run, c, group: c.kind === "needs" || c.kind === "working" ? c.kind : "ended", project, place: project?.name ?? folderName(run.repo) };
});

export const needing = (list) => list.filter((e) => e.group === "needs").length;

/** Those of the chosen project (null: all) that have every word in their title, reference or project. */
export function matching(list, { project = null, words = "" }) {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((e) => {
    if (project !== null && (e.project?.id ?? OTHER) !== project) return false;
    const text = [titleOf(e.run), refOf(e.run), e.place].join(" ").toLowerCase();
    return wanted.every((w) => text.includes(w));
  });
}

export function counts(list) {
  const of = (group) => list.filter((e) => e.group === group).length;
  return { all: list.length, needs: of("needs"), working: of("working"), ended: of("ended") };
}

/** The groups that have runs, only `state`'s when one is chosen: [{ id, name, entries }], newest first. */
export function grouped(list, state = null) {
  const newest = (group) => (a, b) => (group === "ended" ? endOf(b.run) - endOf(a.run) : b.run.created - a.run.created);
  return GROUPS.filter(([id]) => !state || id === state)
    .map(([id, name]) => ({ id, name, entries: list.filter((e) => e.group === id).sort(newest(id)) }))
    .filter((g) => g.entries.length);
}

/** What the list is made of, in order, to draw and to scroll to: { group }, { cards: [entry, …] } or { row: entry }. */
export const blocks = (groups, columns) => groups.flatMap((group) => [{ group }, ...(group.id === "needs"
  ? Array.from({ length: Math.ceil(group.entries.length / columns) }, (_, i) => ({ cards: group.entries.slice(i * columns, (i + 1) * columns) }))
  : group.entries.map((row) => ({ row })))]);

/** Where a run is in those, or -1. */
export const blockOf = (list, id) => list.findIndex((b) => b.row?.run.id === id || !!b.cards?.some((e) => e.run.id === id));

/**
 * A working or ended run's state: the sidebar's word for it and the text behind that. The word is
 * run-state.js's `word()`, from the condition at hand instead of a second one.
 */
export function stateOf({ run, c }) {
  const word = c.kind === "done" ? (run.stages.some((s) => s.id === "deliver") ? "ready to push" : "done")
    : c.kind === "working" ? currentStage(run)?.id ?? "working" : c.kind;
  return c.text.toLowerCase() === word ? word : `${word} · ${c.text}`;
}

/** A working run: how long it has been going. An ended one: how long ago it ended. */
export const timeOf = (e, now) => (e.group === "working" ? duration(now - e.run.created) : age(endOf(e.run), now));

/** Why the list has no runs. `total`: all of them, null before the first list; `project`: the chosen one's name. */
export function emptyText({ total, error, state = null, project = null, words = "" }) {
  if (total === null) return error ? "" : "Loading…"; // the error has its own line
  if (!total) return "No runs yet. Start one with Start work… on a project's issue, or with Hand to the factory… in a space.";
  const where = (project === null ? "" : ` in ${project}`) + (words.trim() ? ` matching “${words.trim()}”` : "");
  return { needs: `No run${where} needs you.`, working: `No run${where} is working.`, ended: `No run${where} has ended.` }[state] ?? `No runs${where}.`;
}
