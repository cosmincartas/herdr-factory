// What a run looks like right now: what its orchestrator reported, checked against
// the terminals Herdr sees, and which space it belongs to. Pure, so node can test it.
// Edit it in mods/runs. mods/factory, mods/factory-side and mods/factory-tabs hold exact copies,
// because a mod can't import another mod's files; test/copies.test.mjs compares them.

const STARTING_MS = 45e3; // an agent reports no status until it has started
const ANSWER_MS = 120e3; // how long an orchestrator may take to go on after an answer
const END_MS = 10e3; // how long the orchestrator of a run that is over stays without a viewer
const GOING = ["running", "needs-you"];
const LOST = "The orchestrator's terminal ended before the run did";

/** A run's live agents (started by shepherd with its label), oldest first. */
export const agentsOf = (run, terminals) => terminals
  .filter((t) => t.labels?.shepherd === run.id)
  .sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));

export const orchestratorOf = (run, terminals) =>
  terminals.find((t) => t.labels?.["factory.run"] === run.id) ?? terminals.find((t) => run.terminal && t.address === run.terminal) ?? null;

const live = (t) => t?.state === "live";
export const label = (t) => t.name || t.template || t.address;

/**
 * { kind, text, terminal?, review? }: kind is working | needs | done | failed | stopped.
 * `terminal` is where the person can act; `review` is the review that waits for their approval.
 */
export function condition(run, terminals, now) {
  if (run.status === "done") return { kind: "done", text: run.text ?? "Finished" };
  if (run.status === "failed") return { kind: "failed", text: run.text ?? "Failed" };
  if (run.status === "stopped") return { kind: "stopped", text: "Stopped" };
  const lead = orchestratorOf(run, terminals);
  if (run.status === "needs-you") {
    const needs = (text) => ({ kind: "needs", text, terminal: live(lead) ? lead.address : null }), { answered } = run;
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

export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + " s";
  if (s < 3600) return Math.floor(s / 60) + " min";
  return Math.floor(s / 3600) + " h " + Math.floor((s % 3600) / 60) + " min";
}

const firstLine = (s) => (s ?? "").trim().split("\n")[0];
/** What a run is about: its issue, or the goal a person wrote. */
export const titleOf = (run) => run.issue?.title ?? firstLine(run.goal);
export const refOf = (run) => run.issue?.ref ?? "Goal";

/** Whole path segments: /a/bc is not inside /a/b. */
const inside = (folder, root) => {
  const parts = (p) => (p ?? "").split("/").filter(Boolean);
  const f = parts(folder), r = parts(root);
  return r.length > 0 && r.every((x, i) => x === f[i]);
};

/**
 * The run a space shows, or null. A run belongs to the space it was launched in; once that space is
 * closed, to a space on this computer that is open in its worktree. The newest run decides: when that
 * is a stopped one the space was handed over for, it is a plain space again, whatever ran there before.
 * `spaces`: every open space.
 */
export function runOf(space, runs, spaces) {
  const mine = (runs ?? []).filter((r) => {
    if (r.space === space.id) return true;
    return !space.machine && !spaces.some((s) => s.id === r.space) && inside(space.folder, r.worktree);
  });
  const newest = mine.reduce((best, r) => (!best || r.created > best.created ? r : best), null);
  return newest?.adopted && newest.status === "stopped" ? null : newest;
}

/** Where a space is now: its first terminal's live folder, else where it was made. */
export function placeOf(space, panes) {
  const tabs = new Set((space.tabs ?? []).map((t) => t.id));
  return panes.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder || null;
}

/** Whether the factory can take over a space, apart from what git says about its folder. Not before the runs are known. */
export function canHandOver(space, runs, spaces) {
  if (!space || space.machine || !runs) return false;
  return !GOING.includes(runOf(space, runs, spaces)?.status);
}

/** How the dialog for that opens. A window: the person can commit in the Changes tab beside it. */
export const handOverWindow = (space) => ({ mod: "runs", kind: "window", key: "handover", width: 620, height: 640, props: { part: "handover", space } });

/** How the review window of a run opens: a dialog, so that it lies over the Factory's screen. `under`: the overlay it was opened from. */
export const reviewWindow = (id, under) => ({ mod: "runs", kind: "dialog", modal: true, width: 0.7, height: 0.85, props: { part: "review", run: id, ...(under ? { under } : {}) } });

/** What a dialog that starts a run says about the approval gates of a runbook from `options`; "" for one without any. */
export function gatesText(runbook) {
  if (runbook?.gatesError) return runbook.gatesError;
  if (!runbook?.gates?.length) return "";
  const on = runbook.gates.filter((g) => g.on).map((g) => g.title);
  return on.length ? `Stops for your approval at: ${on.join(", ")}.` : "No approval gate is on.";
}

/** The open space of a run: the one it started in, else one on this computer in its worktree. */
export const openSpace = (run, spaces) => spaces.find((s) => s.id === run.space) ?? spaces.find((s) => !s.machine && inside(s.folder, run.worktree)) ?? null;

/** The command that goes to a run's space: an open one, else its worktree as a new space. null when that is gone too. */
export function goTo(run, spaces) {
  const open = openSpace(run, spaces);
  if (open) return { name: "space.select", args: { id: open.id } };
  return run.gone ? null : { name: "space.new", args: { folder: run.worktree, machine: "" } };
}

/** The stage a run is at: the one being worked on, else the last one that started. */
export const currentStage = (run) =>
  run.stages.find((s) => s.state === "working") ?? run.stages.findLast((s) => s.state !== "waiting") ?? run.stages[0] ?? null;

/** A run's state in a word or two, for the sidebar. */
export function word(run, terminals, now) {
  const { kind } = condition(run, terminals, now);
  if (kind === "needs") return "asks you";
  // Only a runbook that ends with commits has a "deliver" stage: investigate has nothing to push.
  if (kind === "done") return run.stages.some((s) => s.id === "deliver") ? "ready to push" : "done";
  return kind === "working" ? currentStage(run)?.id ?? "working" : kind;
}

/** One bar per stage. The stage being worked on takes the run's `kind`: nobody works on it while the run waits or after it ended. */
export const bars = (run, kind = "working") => run.stages.map((s) => ({ id: s.id, state: s.state === "working" ? kind : s.state }));

/** How many of `some` spaces have a run that waits for the person. `spaces`: every open space. */
export const asking = (some, runs, terminals, now, spaces = some) => some.filter((s) => {
  const run = runOf(s, runs, spaces);
  return run && condition(run, terminals, now).kind === "needs";
}).length;

/**
 * The runs as they are: a going one whose orchestrator ended without a finish event has failed. helper/runs.mjs
 * decides the same before a start (`leadAlive`). Only this computer's terminals count (another machine's are
 * `machine/t7`): with none of them Herdr can't tell. One that isn't listed at all may still be starting.
 */
export function settled(runs, terminals, now) {
  const here = terminals?.filter((t) => !t.address.includes("/"));
  if (!runs || !here?.length) return runs;
  return runs.map((r) => {
    if (!GOING.includes(r.status) || !r.terminal) return r;
    const its = here.filter((t) => t.labels?.["factory.run"] === r.id || t.address === r.terminal);
    if (its.some(live) || (!its.length && now - r.created < STARTING_MS)) return r;
    return { ...r, status: "failed", text: LOST };
  });
}

/**
 * The runs whose orchestrator may be ended: over for 10 s, idle and shown by no viewer. One that has a pane
 * of its own (herdr.space), as before viewers, is the person's to close. helper/runs.mjs `reap` decides.
 */
export function toEnd(runs, terminals, now) {
  return runs.flatMap((run) => {
    if (GOING.includes(run.status) || now - run.ended <= END_MS) return [];
    if (terminals.some((t) => live(t) && t.labels?.["factory.view"] === run.id)) return [];
    return terminals.some((t) => live(t) && t.labels?.["factory.run"] === run.id && !t.labels["herdr.space"] && t.status !== "working") ? [run.id] : [];
  });
}

/** Viewer's address -> the address of the orchestrator it shows. */
export function viewed(terminals) {
  const leads = new Map(terminals.filter((t) => live(t) && t.labels?.["factory.run"]).map((t) => [t.labels["factory.run"], t.address]));
  return new Map(terminals.filter((t) => live(t) && leads.has(t.labels?.["factory.view"])).map((t) => [t.address, leads.get(t.labels["factory.view"])]));
}

/**
 * Notifications for a run's agents that just got blocked: Herdr announces the orchestrator, which
 * a pane shows, but not its agents. `told`: terminal address -> run id, the blocked agents already
 * announced. The new `told` drops those that went on, so that they are announced when they block again.
 */
export function toTell(runs, terminals, told) {
  const notes = [], next = {};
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
export function helpersFolded({ choice, option, active, forced }) {
  if (forced) return false;
  return choice ?? (option === "folded" || !active);
}
