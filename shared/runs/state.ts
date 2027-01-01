// What a run looks like right now: what its orchestrator reported, checked against
// the terminals Herdr sees, and which space it belongs to. Pure, so node can test it.
// Several mods import it from shared/runs/.

import type { OverlaySpec, PaneInfo, SpaceInfo, notify } from "herdr";
import type { Run, RunStatus, Stage, StageState } from "./contract.ts";
import { bareOf, idOn, machineOf } from "./machine.ts";

export { bareOf, idOn, machineOf };

const STARTING_MS = 45e3; // an agent reports no status until it has started
const ANSWER_MS = 120e3; // how long an orchestrator may take to go on after an answer
const END_MS = 10e3; // how long the orchestrator of a run that is over stays without a viewer
const GOING: readonly RunStatus[] = ["running", "needs-you"];
const LOST = "The orchestrator's terminal ended before the run did";

/** A terminal of `terminals()`, as far as the views of a run read it. */
export type Terminal = {
  address: string; state?: string; status?: string | null; name?: string | null; template?: string | null;
  created_ms?: number; labels?: Record<string, string>; program?: { name?: string };
};
/** What a run looks like now, see `condition`. */
export type Condition = { kind: "working" | "needs" | "done" | "failed" | "stopped" | "away"; text: string; terminal?: string | null; review?: string };
/** A stage's state as a view shows it: its own, or the run's kind, see `bars`. */
export type ShownState = StageState | Condition["kind"];

// A run of another machine is `jarvis/<its id there>`, as Herdr names that machine's spaces and terminals.
// What is stored on a machine, such as a terminal's labels, has the id without it.

/** A run from another machine's list, as this computer names it. */
export const runFrom = (machine: string, run: Run): Run => ({ ...run, id: idOn(machine, run.id), machine, space: idOn(machine, run.space), terminal: idOn(machine, run.terminal) });

const sameMachine = (a: { machine?: string | null }, b: { machine?: string | null }) => (a.machine ?? null) === (b.machine ?? null);
/** Whether a terminal has the run's id in a label. The same id can also exist on another machine. */
const labelled = (t: Terminal, name: string, run: Run) => t.labels?.[name] === bareOf(run.id) && machineOf(t.address) === machineOf(run.id);

/** A run's live agents (started by shepherd with its label), oldest first. */
export const agentsOf = (run: Run, terminals: Terminal[]): Terminal[] => terminals
  .filter((t) => labelled(t, "shepherd", run))
  .sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));

export const orchestratorOf = (run: Run, terminals: Terminal[]): Terminal | null =>
  terminals.find((t) => labelled(t, "factory.run", run)) ?? terminals.find((t) => run.terminal && t.address === run.terminal) ?? null;

const live = (t: Terminal | null | undefined): t is Terminal => t?.state === "live";
export const label = (t: Terminal): string => t.name || t.template || t.address;

/**
 * { kind, text, terminal?, review? }: kind is working | needs | done | failed | stopped, or away: it was going
 * when its machine was last reached (`run.away`: when that was).
 * `terminal` is where the person can act; `review` is the review that waits for their approval.
 */
export function condition(run: Run, terminals: Terminal[], now: number): Condition {
  if (run.status === "done") return { kind: "done", text: run.text ?? "Finished" };
  if (run.status === "failed") return { kind: "failed", text: run.text ?? "Failed" };
  if (run.status === "stopped") return { kind: "stopped", text: "Stopped" };
  if (run.away !== undefined) {
    const at = currentStage(run)?.id;
    return { kind: "away", text: `Can't reach ${run.machine}. Last seen ${duration(now - run.away)} ago${at ? `, in ${at}` : ""}. The run may still be going.` };
  }
  const lead = orchestratorOf(run, terminals);
  if (run.status === "needs-you") {
    const needs = (text: string): Condition => ({ kind: "needs", text, terminal: live(lead) ? lead.address : null }), { answered } = run;
    if (!answered) return { ...needs(run.text ?? "It has a question for you"), ...(run.review ? { review: run.review.id } : {}) };
    if (!answered.delivered) return needs("Not sure that your answer arrived: look at the orchestrator's terminal");
    if (!live(lead)) return { kind: "failed", text: LOST };
    if (lead.status === "blocked") return needs("The orchestrator is waiting for your answer");
    if (lead.status !== "working" && now - answered.at > ANSWER_MS) return needs("The orchestrator hasn't gone on: look at its terminal");
    return { kind: "working", text: "Answer sent" };
  }
  const agents = agentsOf(run, terminals).filter(live);
  const blocked = [lead, ...agents].find((t) => live(t) && t.status === "blocked");
  if (blocked) return { kind: "needs", text: (blocked === lead ? "The orchestrator" : label(blocked)) + " is waiting for your answer", terminal: blocked.address };
  if (!live(lead)) return now - run.created < STARTING_MS ? { kind: "working", text: "Starting" } : { kind: "failed", text: LOST };
  if (!lead.status) return now - run.created < STARTING_MS ? { kind: "working", text: "Starting" } : { kind: "needs", text: "The orchestrator isn't running: look at its terminal", terminal: lead.address };
  if (lead.status !== "working" && !agents.some((t) => t.status === "working"))
    return { kind: "needs", text: lead.status === "error" ? "The orchestrator hit an error" : "The orchestrator stopped without finishing the run", terminal: lead.address };
  const stage = run.stages.find((s) => s.state === "working");
  return { kind: "working", text: stage?.text || (stage ? "Working on " + stage.id : "Working") };
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + " s";
  if (s < 3600) return Math.floor(s / 60) + " min";
  return Math.floor(s / 3600) + " h " + Math.floor((s % 3600) / 60) + " min";
}

const firstLine = (s: string | null | undefined) => (s ?? "").trim().split("\n")[0];
/** What a run is about: its issue, or the goal a person wrote. */
export const titleOf = (run: Run): string => run.issue?.title ?? firstLine(run.goal);
export const refOf = (run: Run): string => run.issue?.ref ?? "Goal";

/** Whole path segments: /a/bc is not inside /a/b. */
const inside = (folder: string | null | undefined, root: string | null | undefined) => {
  const parts = (p: string | null | undefined) => (p ?? "").split("/").filter(Boolean);
  const f = parts(folder), r = parts(root);
  return r.length > 0 && r.every((x, i) => x === f[i]);
};

/**
 * The run a space shows, or null. A run belongs to the space it was launched in; once that space is
 * closed, to a space of the same machine that is open in its worktree. The newest run decides: when that
 * is a stopped one the space was handed over for, it is a plain space again, whatever ran there before.
 * `spaces`: every open space.
 */
export function runOf(space: SpaceInfo, runs: Run[] | null | undefined, spaces: SpaceInfo[]): Run | null {
  const mine = (runs ?? []).filter((r) => {
    if (r.space === space.id) return true;
    return sameMachine(space, r) && !spaces.some((s) => s.id === r.space) && inside(space.folder, r.worktree);
  });
  const newest = mine.reduce<Run | null>((best, r) => (!best || r.created > best.created ? r : best), null);
  return newest?.adopted && newest.status === "stopped" ? null : newest;
}

/** Where a space is now: its first terminal's live folder, else where it was made. */
export function placeOf(space: SpaceInfo, panes: PaneInfo[]): string | null {
  const tabs = new Set((space.tabs ?? []).map((t) => t.id));
  return panes.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder || null;
}

/** Whether the factory can take over a space, apart from what git says about its folder. Not before the runs are known. */
export function canHandOver(space: SpaceInfo | null | undefined, runs: Run[] | null | undefined, spaces: SpaceInfo[]): boolean {
  if (!space || space.machine || !runs) return false;
  const status = runOf(space, runs, spaces)?.status;
  return !status || !GOING.includes(status);
}

/** How the dialog for that opens. A window: the person can commit in the Changes tab beside it. */
export const handOverWindow = (space: SpaceInfo["id"]): OverlaySpec => ({ mod: "runs", kind: "window", key: "handover", width: 620, height: 640, props: { part: "handover", space } });

/** How the review window of a run opens: a dialog, so that it lies over the Factory's screen. `under`: the overlay it was opened from. */
export const reviewWindow = (id: string, under?: string): OverlaySpec => ({ mod: "runs", kind: "dialog", modal: true, width: 0.7, height: 0.85, props: { part: "review", run: id, ...(under ? { under } : {}) } });

/** What a dialog that starts a run says about the approval gates of a runbook from `options`; "" for one without any. */
export function gatesText(runbook: { gatesError?: string | null; gates?: { on?: boolean | null; title: string }[] } | null | undefined): string {
  if (runbook?.gatesError) return runbook.gatesError;
  if (!runbook?.gates?.length) return "";
  const on = runbook.gates.filter((g) => g.on).map((g) => g.title);
  return on.length ? `Stops for your approval at: ${on.join(", ")}.` : "No approval gate is on.";
}

/** The open space of a run: the one it started in, else one of its machine in its worktree. */
export const openSpace = (run: Run, spaces: SpaceInfo[]): SpaceInfo | null => spaces.find((s) => s.id === run.space) ?? spaces.find((s) => sameMachine(s, run) && inside(s.folder, run.worktree)) ?? null;

/** The command that goes to a run's space: an open one, else its worktree as a new space. null when that is gone too, or its machine can't be reached. */
export function goTo(run: Run, spaces: SpaceInfo[]) {
  const open = openSpace(run, spaces);
  if (open) return { name: "space.select", args: { id: open.id } };
  return run.gone || run.away !== undefined ? null : { name: "space.new", args: { folder: run.worktree, machine: run.machine ?? "" } };
}

/** The stage a run is at: the one being worked on, else the last one that started. */
export const currentStage = (run: Run): Stage | null =>
  run.stages.find((s) => s.state === "working") ?? run.stages.findLast((s) => s.state !== "waiting") ?? run.stages[0] ?? null;

/** A run's state in a word or two, for the sidebar. */
export function word(run: Run, terminals: Terminal[], now: number): string {
  const { kind } = condition(run, terminals, now);
  if (kind === "needs") return "asks you";
  // Only a runbook that ends with commits has a "deliver" stage: investigate has nothing to push.
  if (kind === "done") return run.stages.some((s) => s.id === "deliver") ? "ready to push" : "done";
  if (kind === "away") return "not reached";
  return kind === "working" ? currentStage(run)?.id ?? "working" : kind;
}

/** One bar per stage. The stage being worked on takes the run's `kind`: nobody works on it while the run waits or after it ended. */
export const bars = (run: Run, kind: Condition["kind"] = "working") => run.stages.map((s): { id: string; state: ShownState } => ({ id: s.id, state: s.state === "working" ? kind : s.state }));

/** How many of `some` spaces have a run that waits for the person. `spaces`: every open space. */
export const asking = (some: SpaceInfo[], runs: Run[] | null | undefined, terminals: Terminal[], now: number, spaces: SpaceInfo[] = some): number => some.filter((s) => {
  const run = runOf(s, runs, spaces);
  return run && condition(run, terminals, now).kind === "needs";
}).length;

/**
 * The runs as they are: a going one whose orchestrator ended without a finish event has failed. helper/lifecycle.ts
 * decides the same before a start (`leadAlive`). Only the terminals of the run's own machine count (another
 * one's are `machine/t7`): with none of them Herdr can't tell. One that isn't listed at all may still be starting.
 */
export function settled<R extends Run[] | null | undefined>(runs: R, terminals: Terminal[] | null | undefined, now: number): R | Run[] {
  if (!runs || !terminals?.length) return runs;
  const seen = new Set(terminals.map((t) => machineOf(t.address)));
  return runs.map((r): Run => {
    if (!GOING.includes(r.status) || !r.terminal || r.away !== undefined || !seen.has(machineOf(r.id))) return r;
    const its = terminals.filter((t) => labelled(t, "factory.run", r) || t.address === r.terminal);
    if (its.some(live) || (!its.length && now - r.created < STARTING_MS)) return r;
    return { ...r, status: "failed", text: LOST };
  });
}

/**
 * The runs whose orchestrator may be ended: over for 10 s, idle and shown by no viewer. One that has a pane
 * of its own (herdr.space), as before viewers, is the person's to close. helper/lifecycle.ts `reap` decides.
 */
export function toEnd(runs: Run[], terminals: Terminal[], now: number): string[] {
  return runs.flatMap((run) => {
    if (GOING.includes(run.status) || now - (run.ended ?? 0) <= END_MS) return [];
    if (terminals.some((t) => live(t) && labelled(t, "factory.view", run))) return [];
    return terminals.some((t) => live(t) && labelled(t, "factory.run", run) && !t.labels?.["herdr.space"] && t.status !== "working") ? [run.id] : [];
  });
}

/** Viewer's address -> the address of the orchestrator it shows. */
export function viewed(terminals: Terminal[]) {
  const shows = (t: Terminal, name: string) => (live(t) && t.labels?.[name] ? idOn(machineOf(t.address), t.labels[name]) : null);
  const leads = new Map(terminals.filter((t) => shows(t, "factory.run")).map((t): [string | null, string] => [shows(t, "factory.run"), t.address]));
  return new Map(terminals.filter((t) => leads.has(shows(t, "factory.view"))).map((t) => [t.address, leads.get(shows(t, "factory.view"))]));
}

/**
 * Notifications for a run's agents that just got blocked: Herdr announces the orchestrator, which
 * a pane shows, but not its agents. `told`: terminal address -> run id, the blocked agents already
 * announced. The new `told` drops those that went on, so that they are announced when they block again.
 */
export function toTell(runs: Run[], terminals: Terminal[], told: Record<string, string>) {
  const notes: Parameters<typeof notify>[0][] = [], next: Record<string, string> = {};
  for (const run of runs) {
    const going = GOING.includes(run.status);
    for (const t of agentsOf(run, terminals)) {
      if (!live(t) || t.status !== "blocked" || !(going || t.address in told)) continue;
      next[t.address] = run.id;
      if (!(t.address in told)) notes.push({
        title: `${label(t)} needs you`, body: `${refOf(run)}: ${titleOf(run)}`, level: "warning",
        action: { name: "terminal.peek", args: { terminal: t.address } },
      });
    }
  }
  return { notes, told: next };
}

/**
 * Whether an agent's helpers are folded in the agents list. `forced`: one of them needs the person.
 * `choice`: the person's own fold, if any. `option`: the layout's. `active`: the agent is in the shown space.
 */
export function helpersFolded({ choice, option, active, forced }: { choice?: boolean; option?: unknown; active: boolean; forced: boolean }): boolean {
  if (forced) return false;
  return choice ?? (option === "folded" || !active);
}
