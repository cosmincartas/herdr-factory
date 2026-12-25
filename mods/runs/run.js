// The Run tab: the active space's run, stage by stage. With an id it shows that run instead: a Runs
// pane that was opened before the tab existed.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, panes, run, spaces, terminals } from "herdr";
import { condition, currentStage, duration, orchestratorOf, refOf, runOf, titleOf } from "./run-state.js";
import { command, runsError, runsNow, selectStage, selectedStage } from "./run-store.js";
import { Stopper, button, color, dot, heading, markdown, readRunFile, stageRow } from "./ui.js";

const STATES = { waiting: "not started", working: "in progress", done: "done", skipped: "skipped", failed: "failed" };

/** The run of the space that is shown, or null. */
export function activeRun() {
  const all = spaces(), space = all.find((s) => s.active);
  return space ? runOf(space, runsNow(), all) : null;
}

// A terminal without a pane opens over the tab.
const openTerminal = (address) => run(panes().some((p) => p.terminal === address) ? "pane.focus" : "terminal.peek", { terminal: address });

export class RunView {
  constructor(id = null) {
    this.id = id;
    this.stopper = new Stopper();
    this.read = {}; // the shown run's { id, stages, problem, report, reportAt }
  }

  run() { return this.id ? runsNow()?.find((r) => r.id === this.id) ?? null : activeRun(); }

  /** What the list of runs leaves out: the runbook's text per stage, once, and the report when it changes. */
  load(r, cx) {
    if (checking()) return;
    if (this.read.id !== r.id) {
      const read = (this.read = { id: r.id, stages: undefined, problem: "", report: "", reportAt: null });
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

  stage(t, r) {
    const s = r.stages.find((x) => x.id === selectedStage(r)), { stages, problem } = this.read;
    if (!s) return div();
    const text = stages?.[s.id];
    const none = stages === undefined ? "Loading…" : problem || "The runbook's text wasn't kept for this run.";
    return v_flex().gap(8)
      .child(h_flex().gap(8).items_center().child(div().font_semibold().child(s.id))
        .child(div().text_size(12).text_color(color(t, s.state)).child(STATES[s.state] ?? s.state)))
      .when(!!s.text, (el) => el.child(v_flex().gap(3).child(heading(t, s.state === "working" ? "Now" : "Result")).child(div().text_size(12.5).child(s.text))))
      .child(v_flex().gap(3).child(heading(t, "Runbook"))
        .child(text ? markdown(`runbook-${r.id}-${s.id}`, text) : div().text_size(12).text_color(t.dim).child(none)));
  }

  render(t, cx) {
    const r = this.run(), error = this.stopper.error || runsError();
    const root = div().id("run-tab").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).overflow_y_scrollbar();
    const failure = div().text_size(12).text_color(t.blocked).child(error);
    if (!r) return root.child(v_flex().p(12).gap(10).when(!!error, (el) => el.child(failure))
      .child(div().text_color(t.muted).child(!runsNow() ? "Loading…" : this.id ? "This run isn't in the list any more." : "This space has no factory run.")));
    this.load(r, cx);
    const now = Date.now(), all = terminals(), c = condition(r, all, now), lead = orchestratorOf(r, all);
    const over = r.ended ?? (["failed", "stopped"].includes(c.kind) ? now : null);
    const going = ["running", "needs-you"].includes(r.status), { report } = this.read;
    const leadOpens = lead?.state === "live" && lead.address !== c.terminal;
    // Selecting the current stage again follows the run.
    const select = (s) => selectStage(r.id, s.id === currentStage(r)?.id ? null : s.id);
    return root.child(v_flex().p(12).gap(14)
      .when(!!error, (el) => el.child(failure))
      .when(!!this.id, (el) => el.child(div().text_size(12).text_color(t.muted).child("Runs now show in their space's Run tab. You can close this pane.")))
      .child(v_flex().gap(3)
        .child(div().text_size(15).font_semibold().child(titleOf(r)))
        .child(div().text_size(12).text_color(t.muted).child(`${refOf(r)} · ${r.runbookTitle} · ${duration((r.ended ?? now) - r.created)}`)))
      .child(v_flex().gap(9).px(10).py(9).rounded(7).border(1).border_color(color(t, c.kind)).bg(t.surface)
        .child(h_flex().gap(9).items_start().child(dot(t, c.kind).mt(5)).child(div().flex_1().min_w(0).child(c.text)))
        .when(!!c.terminal || leadOpens || going, (el) => el.child(h_flex().flex_wrap().gap(8)
          .when(!!c.terminal, (x) => x.child(button("answer", "Answer", () => openTerminal(c.terminal), t, true)))
          .when(leadOpens, (x) => x.child(button("lead", "Orchestrator", () => openTerminal(lead.address), t).tooltip("Open the orchestrator's terminal")))
          .when(going, (x) => x.child(this.stopper.button(r, t))))))
      .child(v_flex().gap(1).child(heading(t, "Stages").mb(4)).children(r.stages.map((s) => stageRow(t, r, s, over, true)
        .px(6).py(4).mx(-6).rounded(5).cursor_pointer().bg(s.id === selectedStage(r) ? t.selected : t.background)
        .hover((x) => x.bg(t.hover)).on_click(() => select(s)))))
      .child(this.stage(t, r))
      .when(!!report, (el) => el.child(v_flex().gap(6).child(heading(t, "Report")).child(markdown("run-report-" + r.id, report)))));
  }
}
