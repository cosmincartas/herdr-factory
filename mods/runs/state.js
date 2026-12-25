// What a run looks like right now: what its orchestrator reported, checked against
// the terminals Herdr sees. Pure, so node can test it.

const STARTING_MS = 45e3; // an agent reports no status until it has started

/** A run's live agents (started by shepherd with its label), oldest first. */
export const agentsOf = (run, terminals) => terminals
  .filter((t) => t.labels?.shepherd === run.id)
  .sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));

export const orchestratorOf = (run, terminals) =>
  terminals.find((t) => t.labels?.["factory.run"] === run.id) ?? terminals.find((t) => run.terminal && t.address === run.terminal) ?? null;

const live = (t) => t?.state === "live";
export const label = (t) => t.name || t.template || t.address;

/**
 * { kind, text, terminal? }: kind is working | needs | done | failed | stopped.
 * `terminal` is where the person can act.
 */
export function condition(run, terminals, now) {
  if (run.status === "done") return { kind: "done", text: run.text ?? "Finished" };
  if (run.status === "failed") return { kind: "failed", text: run.text ?? "Failed" };
  if (run.status === "stopped") return { kind: "stopped", text: "Stopped" };
  const lead = orchestratorOf(run, terminals);
  if (run.status === "needs-you") return { kind: "needs", text: run.text ?? "It has a question for you", terminal: live(lead) ? lead.address : null };
  const agents = agentsOf(run, terminals).filter(live);
  const blocked = [lead, ...agents].find((t) => live(t) && t.status === "blocked");
  if (blocked) return { kind: "needs", text: (blocked === lead ? "The orchestrator" : label(blocked)) + " is waiting for your answer", terminal: blocked.address };
  if (!live(lead)) return now - run.created < STARTING_MS ? { kind: "working", text: "Starting" } : { kind: "failed", text: "The orchestrator's terminal ended before the run did" };
  if (!lead.status) return now - run.created < STARTING_MS ? { kind: "working", text: "Starting" } : { kind: "needs", text: "The orchestrator isn't running: look at its terminal", terminal: lead.address };
  if (lead.status !== "working" && !agents.some((t) => t.status === "working"))
    return { kind: "needs", text: lead.status === "error" ? "The orchestrator hit an error" : "The orchestrator stopped without finishing the run", terminal: lead.address };
  const stage = run.stages.find((s) => s.state === "working");
  return { kind: "working", text: stage?.text || (stage ? "Working on " + stage.id : "Working") };
}

export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + " s";
  if (s < 3600) return Math.floor(s / 60) + " min";
  return Math.floor(s / 3600) + " h " + Math.floor((s % 3600) / 60) + " min";
}
