// The rules of the Dashboard: which column a run is in, which project it belongs to, what the filters
// keep and in which order, and what the screen says. Pure, tested by node.

import { age } from "./issues.ts";
import type { Project } from "./projects.ts";
import { condition, currentStage, duration, refOf, titleOf } from "../../../shared/runs/condition.ts";
import type { Condition, Terminal } from "../../../shared/runs/condition.ts";
import type { Run } from "../../../shared/runs/contract.ts";

/** A column of the board. */
type Group = "needs" | "working" | "ready" | "ended";
/** A run with what the screen needs of it. */
export type Entry = { run: Run; c: Condition; group: Group; project: Project | null; place: string };
/** The git repository of a folder of a machine, as far as git said. */
type KeyOf = (folder: string, machine: string | null) => string | null | undefined;

/** The board's columns, left to right: [id, name, what an empty one says]. */
const COLUMNS: [Group, string, string][] = [["needs", "Needs you", "No run needs you."], ["working", "Working", "No run is working."],
  ["ready", "Ready to push", "No run is ready to push."], ["ended", "Ended", "No run has ended."]];
const ENDED_SHOWN = 10;
export const OTHER = ""; // the project choice for runs that match none: no project's id is empty
export const HERE = ""; // the machine choice for this computer: no machine's name is empty

/** When a run ended, as far as anyone knows: what a card that is over shows and is ordered by. */
const endOf = (run: Run) => run.ended ?? run.events?.at(-1)?.at ?? run.created;

/**
 * The project whose root is in the same repository as the run's `repo`, or null. `keyOf(folder, machine)`: the
 * folder's repository, null when git didn't say. Then the path counts: a bare repository, which runs
 * made from its worktrees name, is its own key and git says nothing inside it. A run and its project are on
 * the same machine.
 */
export function projectOf(run: Run, all: Project[], keyOf: KeyOf) {
  const projects = all.filter((p) => (p.machine ?? null) === (run.machine ?? null));
  const key = keyOf(run.repo, run.machine ?? null) ?? run.repo;
  return projects.find((p) => p.root === run.repo) ?? (key ? projects.find((p) => keyOf(p.root, run.machine ?? null) === key) : null) ?? null;
}

/** The name of a repository that is no project's. A bare one's folder is .bare inside it. */
const folderName = (path: string | undefined) => path?.replace(/\/\.(bare|git)\/?$/, "").split("/").filter(Boolean).at(-1) ?? "";

/** Done with commits to push, which only a runbook with a "deliver" stage makes, and still there to push from. */
const ready = (run: Run, c: Condition) => c.kind === "done" && !run.gone && run.stages.some((s) => s.id === "deliver");

/** Every run with what the screen needs of it: [{ run, c: its condition, group: its column, project, place: the project's name }]. */
export const entries = (runs: Run[], { terminals, now, projects, keyOf }: { terminals: Terminal[]; now: number; projects: Project[]; keyOf: KeyOf }) => runs.map((run): Entry => {
  const c = condition(run, terminals, now), project = projectOf(run, projects, keyOf);
  const group = c.kind === "needs" || c.kind === "working" ? c.kind : c.kind === "away" ? "working" : ready(run, c) ? "ready" : "ended";
  return { run, c, group, project, place: project?.name ?? folderName(run.repo) };
});

export const needing = (list: Entry[]) => list.filter((e) => e.group === "needs").length;

/** Those of the chosen machine, project and runbook (null: all) that have every word in their title, reference or project. */
/** What is chosen above the board; null: all. */
export type Chosen = { machine?: string | null; project?: string | null; runbook?: string | null; words?: string };
export function matching(list: Entry[], { machine = null, project = null, runbook = null, words = "" }: Chosen) {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((e) => {
    if (machine !== null && (e.run.machine ?? HERE) !== machine) return false;
    if (project !== null && (e.project?.id ?? OTHER) !== project) return false;
    if (runbook !== null && e.run.runbook !== runbook) return false;
    const text = [titleOf(e.run), refOf(e.run), e.place, e.run.machine].join(" ").toLowerCase();
    return wanted.every((w) => text.includes(w));
  });
}

/** The runbooks that the runs have, each with its newest run's title, by that title: [[name, title], …]. */
export function runbooksOf(list: Entry[]) {
  const titles = new Map<string, string>();
  for (const { run } of [...list].sort((a, b) => a.run.created - b.run.created))
    if (run.runbook) titles.set(run.runbook, run.runbookTitle || run.runbook);
  return [...titles].sort((a, b) => a[1].localeCompare(b[1]));
}

/** The four columns, also the empty ones: [{ id, name, none, entries: all of its runs, cards: those it shows }]. */
export const columns = (list: Entry[], showAll = false) => COLUMNS.map(([id, name, none]) => {
  const over = id === "ready" || id === "ended";
  const mine = list.filter((e) => e.group === id).sort((a, b) => (over ? endOf(b.run) - endOf(a.run) : b.run.created - a.run.created));
  return { id, name, none, entries: mine, cards: id === "ended" && !showAll ? mine.slice(0, ENDED_SHOWN) : mine };
});

/**
 * A run's state: a word and the text behind that. The word is the sidebar's (shared/runs/state.ts's `word()`),
 * but for one that needs the person the stage says more than "asks you": the card has the question.
 */
export function stateOf({ run, c, group }: Pick<Entry, "run" | "c" | "group">) {
  if (c.kind === "away") return c.text;
  const word = c.kind === "done" ? (group === "ready" ? "ready to push" : "done")
    : c.kind === "working" || c.kind === "needs" ? currentStage(run)?.id ?? c.kind : c.kind;
  return c.text.toLowerCase() === word ? word : `${word} · ${c.text}`;
}

/** A run that goes: how long it has been doing so. One that is over: how long ago it ended. */
export const timeOf = (e: Pick<Entry, "run" | "group">, now: number) => (e.group === "needs" || e.group === "working" ? duration(now - e.run.created) : age(endOf(e.run), now));

/** Why the board has no card. `total`: all runs, null before the first list; `machine`, `project`, `runbook`: the chosen ones' names. */
export function emptyText({ total, error, machine = null, project = null, runbook = null, words = "" }: Chosen & { total: number | null; error?: string | null }) {
  if (total === null) return error ? "" : "Loading…"; // the error has its own line
  if (!total) return "No runs yet. Start one with Start work… on a project's issue, or with Hand to the factory… in a space.";
  const where = (project === null ? "" : ` in ${project}`) + (machine === null ? "" : ` on ${machine}`) + (runbook === null ? "" : ` with the runbook “${runbook}”`)
    + (words.trim() ? ` matching “${words.trim()}”` : "");
  return `No runs${where}.`;
}
