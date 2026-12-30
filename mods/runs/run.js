// The Run tab: the active space's run, stage by stage. With an id it shows that run instead: a Runs
// pane that was opened before the tab existed.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, openOverlay, terminals } from "herdr";
import { condition, duration, orchestratorOf, refOf, titleOf } from "./run-state.js";
import { command, runsError, runsKnown, runsNow, selectedStage } from "./run-store.js";
import { Stopper, activeMachine, activeRun, answerButton, button, errorLine, heading, mark, markdown, openTerminal, pickStage, readRunFile, reviewButton, stageRow, stagesNow, stateBox, stateText } from "./run-ui.js";

const STATES = { waiting: "not started", working: "in progress", needs: "asks you", done: "done", skipped: "skipped", failed: "failed", stopped: "stopped" };

// A plain button's hover is see-through: over the filled panel it needs the page behind it.
const backed = (b, t) => div().flex_none().rounded(6).bg(t.background).child(b);

const pastRuns = (t) => div().id("past-runs").text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
  .on_click(() => openOverlay({ mod: "runs", kind: "dialog", width: 0.8, height: 0.8, props: { part: "list" } })).child("Past runs…");

export class RunView {
  constructor(id = null) {
    this.id = id;
    this.stopper = new Stopper();
    this.read = {}; // the shown run's { id, stages, problem, goal, report, reportAt }
  }

  run() { return this.id ? runsNow()?.find((r) => r.id === this.id) ?? null : activeRun(); }

  /** What the list of runs leaves out: the runbook's text per stage and the goal, once, and the report when it changes. */
  load(r, cx) {
    if (checking()) return;
    if (this.read.id !== r.id) {
      const read = (this.read = { id: r.id, stages: undefined, problem: "", goal: "", report: "", reportAt: null });
      if (!r.issue) cx.spawn(async (cx) => { read.goal = await readRunFile(r, "goal.md"); cx.notify(); });
      cx.spawn(async (cx) => {
        try { read.stages = (await command(["stages", r.id])).stages; } catch (e) { read.stages = null; read.problem = e.message; }
        cx.notify();
      });
    }
    const read = this.read;
    if (read.reportAt === r.reportAt) return;
    read.reportAt = r.reportAt;
    cx.spawn(async (cx) => { read.report = r.reportAt ? await readRunFile(r, "report.md") : ""; cx.notify(); });
  }

  /** The selected one of `now`, the run's stages as they show. */
  stage(t, r, now) {
    const s = now.find((x) => x.id === selectedStage(r)), { stages, problem } = this.read;
    if (!s) return div();
    const text = stages?.[s.id];
    const none = problem ? errorLine(t, problem).text_size(12)
      : div().text_size(12).text_color(t.muted).child(stages === undefined ? "Loading…" : "The runbook's text wasn't kept for this run.");
    return v_flex().gap(8)
      .child(h_flex().gap(8).items_center().child(mark(t, s.state)).child(div().font_semibold().child(s.id))
        .child(div().text_size(12).text_color(t.muted).child(STATES[s.state] ?? s.state)))
      .when(!!s.text, (el) => el.child(v_flex().gap(3).child(heading(t, s.state === "working" || s.state === "needs" ? "Now" : "Result")).child(div().text_size(13).child(s.text))))
      .child(v_flex().gap(3).child(heading(t, "Runbook"))
        .child(text ? markdown(`runbook-${r.id}-${s.id}`, text) : none));
  }

  render(t, cx) {
    const r = this.run(), error = this.stopper.error(r) || runsError(r ? r.machine : activeMachine());
    const root = div().id("run-tab").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).overflow_y_scrollbar();
    const failure = errorLine(t, error).text_size(12);
    if (!r) return root.child(v_flex().p(12).gap(10).when(!!error, (el) => el.child(failure))
      .child(div().text_color(t.muted).child(!runsNow() || (!this.id && !runsKnown(activeMachine())) ? "Loading…" : this.id ? "This run isn't in the list any more." : "This space has no factory run."))
      .child(pastRuns(t)));
    this.load(r, cx);
    const goal = r.issue ? "" : this.read.goal?.trim();
    const now = Date.now(), all = terminals(), c = condition(r, all, now), lead = orchestratorOf(r, all);
    const over = r.ended ?? (["failed", "stopped"].includes(c.kind) ? now : null);
    const going = ["running", "needs-you"].includes(r.status) && c.kind !== "away", { report } = this.read;
    const leadOpens = lead?.state === "live" && (!!c.review || lead.address !== c.terminal);
    const answer = reviewButton(t, r, c) ?? answerButton(t, c), needs = c.kind === "needs";
    const plain = (b) => (needs ? backed(b, t) : b);
    const stages = stagesNow(r, c.kind), sign = mark(t, c.kind);
    return root.child(v_flex().p(12).gap(14)
      .when(!!error, (el) => el.child(failure))
      .when(!!this.id, (el) => el.child(div().text_size(12).text_color(t.muted).child("Runs now show in their space's Run tab. You can close this pane.")))
      .child(v_flex().gap(3)
        .child(div().text_size(20).font_semibold().child(titleOf(r)))
        .child(div().text_size(12).text_color(t.muted).child(`${refOf(r)} · ${r.runbookTitle} · ${duration((r.ended ?? now) - r.created)}`))
        .when(!!r.startedFrom, (el) => el.child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`Started from ${r.startedFrom}`))))
      .when(!!goal, (el) => el.child(v_flex().gap(3).child(heading(t, "Goal")).child(div().text_size(13).child(goal))))
      .when(r.adopted, (el) => el.child(div().text_size(12).text_color(t.muted).child(`Works in your own folder, on ${r.branch}. It started at commit ${r.base.slice(0, 8)}.`)))
      .child(stateBox(v_flex().gap(9).px(10).py(9), t, needs)
        .child(h_flex().gap(9).items_start().line_height(needs ? "22px" : "20px").child((needs ? sign.text_size(15) : sign).mt(needs ? 4 : 3))
          .child(div().flex_1().min_w(0).when(needs, (el) => el.text_size(15)).when(c.kind === "stopped", (el) => el.text_color(t.muted)).child(stateText(c))))
        .when(!!answer || leadOpens || going, (el) => el.child(h_flex().flex_wrap().gap(8).when(!!answer, (x) => x.child(answer))
          .when(leadOpens, (x) => x.child(plain(button("lead", "Orchestrator", () => openTerminal(lead.address), t).tooltip("Open the orchestrator's terminal"))))
          .when(going, (x) => x.child(plain(this.stopper.button(r, t)))))))
      .child(v_flex().gap(1).child(heading(t, "Stages").mb(4)).children(stages.map((s) => stageRow(t, r, s, over, true)
        .px(6).py(4).mx(-6).rounded(5).cursor_pointer().bg(s.id === selectedStage(r) ? t.selected : t.background)
        .hover((x) => x.bg(t.hover)).on_click(() => pickStage(r, s)))))
      .child(this.stage(t, r, stages))
      .when(!!report, (el) => el.child(v_flex().gap(6).child(heading(t, "Report")).child(markdown("run-report-" + r.id, report))))
      .child(pastRuns(t)));
  }
}
