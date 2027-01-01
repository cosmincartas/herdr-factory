// What a run looks like right now and what it is about. Pure, no Herdr: also mods/factory's logic/ imports it.
// state.ts exports what other files take from here.

import type { Run, Stage } from "./contract.ts";
import { bareOf, machineOf } from "./machine.ts";

export const STARTING_MS = 45e3; // an agent reports no status until it has started
const ANSWER_MS = 120e3; // how long an orchestrator may take to go on after an answer
export const LOST = "The orchestrator's terminal ended before the run did";

/** A terminal of `terminals()`, as far as the views of a run read it. */
export type Terminal = {
  address: string; state?: string; status?: string | null; name?: string | null; template?: string | null;
  created_ms?: number; labels?: Record<string, string>; program?: { name?: string };
};
/** What a run looks like now, see `condition`. */
export type Condition = { kind: "working" | "needs" | "done" | "failed" | "stopped" | "away"; text: string; terminal?: string | null; review?: string };
/** Whether a terminal has the run's id in a label. The same id can also exist on another machine. */
export const labelled = (t: Terminal, name: string, run: Run) => t.labels?.[name] === bareOf(run.id) && machineOf(t.address) === machineOf(run.id);

/** A run's live agents (started by shepherd with its label), oldest first. */
export const agentsOf = (run: Run, terminals: Terminal[]): Terminal[] => terminals
  .filter((t) => labelled(t, "shepherd", run))
  .sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));

export const orchestratorOf = (run: Run, terminals: Terminal[]): Terminal | null =>
  terminals.find((t) => labelled(t, "factory.run", run)) ?? terminals.find((t) => run.terminal && t.address === run.terminal) ?? null;

export const live = (t: Terminal | null | undefined): t is Terminal => t?.state === "live";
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

/** The stage a run is at: the one being worked on, else the last one that started. */
export const currentStage = (run: Run): Stage | null =>
  run.stages.find((s) => s.state === "working") ?? run.stages.findLast((s) => s.state !== "waiting") ?? run.stages[0] ?? null;
