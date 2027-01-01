// The Run tab: the active space's run, stage by stage. With an id it shows that run instead: a Runs
// pane that was opened before the tab existed.

import { div } from "gpui-kit";
import type { Context, NativeElement } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, layout, layoutOptions, openOverlay } from "herdr";
import { showing } from "../logic/layout.ts";
import type { LayoutNode } from "../logic/layout.ts";
import { doing, finishedStages, ownRow } from "../logic/run.ts";
import type { Run, RunStages } from "../../../shared/runs/contract.ts";
import { agentsOf, condition, currentStage, duration, label, orchestratorOf, refOf, titleOf } from "../../../shared/runs/state.ts";
import type { ShownState, Terminal } from "../../../shared/runs/state.ts";
import { command, listTerminals, runsError, runsKnown, runsNow, selectedStage } from "../../../shared/runs/store.ts";
import { stageButton } from "./strip.ts";
import { FullTexts, Stopper, activeMachine, activeRun, answerButton, mark, openTerminal, pickStage, readRunFile, reviewButton, stageRow, stagesNow, stateBox, stateText } from "../../../shared/runs/ui.ts";
import { button, errorLine, heading, quiet, markdown } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";
import { messageOf } from "../../../shared/ui/text.ts";

// A plain button's hover is see-through: over the filled panel it needs the page behind it.
const backed = (b: NativeElement, t: Theme) => div().flex_none().rounded(6).bg(t.background).child(b);

const pastRuns = (t: Theme) => div().id("past-runs").text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
  .on_click(() => openOverlay({ mod: "runs", kind: "dialog", width: 0.8, height: 0.8, props: { part: "list" } })).child("Past runs…");

/** What `load` reads of the shown run; `stages` is undefined until it is read. */
type Read = { id?: string; stages?: RunStages["stages"]; problem?: string; goal?: string; report?: string; reportAt?: number | null };
type Shown = ReturnType<typeof stagesNow>[number];

export class RunView {
  declare id: string | null;
  declare stopper: Stopper;
  declare read: Read;
  declare texts: FullTexts;
  declare unfolded: Set<string>;

  constructor(id: string | null = null) {
    this.id = id;
    this.stopper = new Stopper();
    this.read = {}; // the shown run's { id, stages, problem, goal, report, reportAt }
    this.texts = new FullTexts(); // an older run's list entry cuts its stages' texts
    this.unfolded = new Set<string>(); // "<run id>/<fold>": the folds that were opened stay open while the run is updated
  }

  run() { return this.id ? runsNow()?.find((r) => r.id === this.id) ?? null : activeRun(); }

  /** What the list of runs leaves out: the runbook's text per stage and the goal, once, and the report when it changes. */
  load(r: Run, cx: Context) {
    this.texts.load(r, cx);
    if (checking()) return;
    if (this.read.id !== r.id) {
      const read: Read = (this.read = { id: r.id, stages: undefined, problem: "", goal: "", report: "", reportAt: null });
      if (!r.issue) cx.spawn(async (cx) => { read.goal = await readRunFile(r, "goal.md"); cx.notify(); });
      cx.spawn(async (cx) => {
        // Asserted, not checked: an answer of another shape shows as it did.
        try { read.stages = (await command(["stages", r.id]) as RunStages).stages; } catch (e) { read.stages = null; read.problem = messageOf(e); }
        cx.notify();
      });
    }
    const read = this.read;
    if (read.reportAt === r.reportAt) return;
    read.reportAt = r.reportAt;
    cx.spawn(async (cx) => { read.report = r.reportAt ? await readRunFile(r, "report.md") : ""; cx.notify(); });
  }

  /** A fold under its title, shut until it is opened. */
  fold(t: Theme, r: Run, name: string, title: string, body: NativeElement) {
    const key = `${r.id}/${name}`, open = this.unfolded.has(key);
    return v_flex().gap(6)
      .child(h_flex().id("fold-" + name).gap(6).items_center().cursor_pointer()
        .on_click((_e, cx) => { if (open) this.unfolded.delete(key); else this.unfolded.add(key); cx.notify(); })
        .child(div().flex_none().w(14).text_color(t.muted).child(open ? "▾" : "▸"))
        .child(div().flex_1().min_w(0).font_semibold().text_color(t.muted).child(title)))
      .when(open, (el) => el.child(body));
  }

  /** What the runbook told the agent for a stage. */
  told(t: Theme, r: Run, s: { id: string }) {
    const text = this.read.stages?.[s.id], { stages, problem } = this.read;
    if (text) return markdown(`runbook-${r.id}-${s.id}`, text);
    return problem ? errorLine(t, problem).text_size(12)
      : div().text_size(12).text_color(t.muted).child(stages === undefined ? "Loading…" : "The runbook's text wasn't kept for this run.");
  }

  agent(t: Theme, x: Terminal, name: string) {
    return h_flex().gap(8).items_center()
      .child(mark(t, x.status ?? "starting"))
      .child(v_flex().flex_1().min_w(0).child(div().child(name)).child(div().text_size(12).text_color(t.muted).child(doing(x))))
      .child(button("open-" + x.address, "Open terminal", () => openTerminal(x.address), t));
  }

  render(t: Theme, cx: Context) {
    const shown = this.run(), error = this.stopper.error(shown) || runsError(shown ? shown.machine : activeMachine());
    const root = div().id("run-tab").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).overflow_y_scrollbar();
    const failure = errorLine(t, error).text_size(12);
    if (!shown) return root.child(v_flex().p(12).gap(10).when(!!error, (el) => el.child(failure))
      .child(quiet(t, !runsNow() || (!this.id && !runsKnown(activeMachine())) ? "Loading…" : this.id ? "This run isn't in the list any more." : "This space has no factory run."))
      .child(pastRuns(t)));
    this.load(shown, cx);
    const r = this.texts.apply(shown);
    const goal = r.issue ? "" : this.read.goal?.trim();
    const now = Date.now(), all = listTerminals(), c = condition(r, all, now);
    const over = r.ended ?? (["failed", "stopped"].includes(c.kind) ? now : null);
    const going = ["running", "needs-you"].includes(r.status) && c.kind !== "away", { report } = this.read, needs = c.kind === "needs";
    // With the strip above the terminals the tab leaves out what the strip has: the title, the stages and Stop.
    const full = !!this.id || layoutOptions().run_strip === "tab" || !showing(layout() as LayoutNode | null, "run-strip");
    const answer = reviewButton(t, r, c) ?? answerButton(t, c), sign = mark(t, c.kind);
    const stages = stagesNow(r, c.kind), at = currentStage(r), selected = stages.find((s) => s.id === selectedStage(r));
    const place = (needs || c.kind === "working") && at ? [at.id, at.started && duration((at.ended ?? now) - at.started)].filter(Boolean).join(" · ") : "";
    const reportView = report && v_flex().gap(6).child(heading(t, "Report")).child(markdown("run-report-" + r.id, report));
    const finished = finishedStages(stages, over, now);
    const next = stages.filter((s) => s.state === "waiting");
    const own = ownRow(selected, at, c.text);
    // Only the stage that the box takes its text from doesn't say it again.
    const said = (s: Shown) => (s.id === at?.id && c.kind !== "stopped" ? c.text : null);
    const row = (s: Shown, shows: Shown = s) => stageRow(t, r, shows, over, said(s))
      .px(6).py(4).mx(-6).rounded(5).cursor_pointer().bg(s === selected ? t.selected : t.background)
      .hover((x) => x.bg(t.hover)).on_click(() => pickStage(r, s));
    const live = [...agentsOf(r, all).map((x): [Terminal, string] => [x, label(x)]), [orchestratorOf(r, all), "orchestrator"] as [Terminal | null, string]].filter(([x]) => x?.state === "live");
    return root.child(v_flex().p(12).gap(14)
      .when(!!this.id, (el) => el.child(div().text_size(12).text_color(t.muted).child("Runs now show in their space's Run tab. You can close this pane.")))
      .when(full, (el) => el.child(v_flex().gap(8)
        .child(v_flex().gap(3)
          .child(div().text_size(20).font_semibold().child(titleOf(r)))
          .child(div().text_size(12).text_color(t.muted).child(`${refOf(r)} · ${r.runbookTitle} · ${duration((r.ended ?? now) - r.created)}`)))
        .child(h_flex().gap(6).children(stages.map((s) => stageButton(t, r, s, s.state, true))))))
      .child(v_flex().gap(6)
        .child(stateBox(v_flex().gap(9).px(10).py(9), t, needs)
          .child(h_flex().gap(9).items_start().line_height(needs ? "22px" : "20px").child((needs ? sign.text_size(15) : sign).mt(needs ? 4 : 3))
            .child(v_flex().flex_1().min_w(0).when(needs, (el) => el.text_size(15)).when(c.kind === "stopped", (el) => el.text_color(t.muted))
              .child(div().child(c.kind === "stopped" ? `Stopped${at ? " at " + at.id : ""}` : stateText(c)))
              .when(!!place, (el) => el.child(div().text_size(12).line_height("18px").when(!needs, (x) => x.text_color(t.muted)).child(place)))))
          .when(!!answer || (full && going), (el) => el.child(h_flex().flex_wrap().gap(8).when(!!answer, (x) => x.child(answer))
            .when(full && going, (x) => x.child(needs ? backed(this.stopper.button(r, t), t) : this.stopper.button(r, t))))))
        .when(full && !!error, (el) => el.child(failure)))
      .when(c.kind === "done" && !!report, (el) => el.child(reportView))
      .when(live.length > 0, (el) => el.child(v_flex().gap(7).child(heading(t, "Agents")).children(live.map(([x, name]) => this.agent(t, x, name)))))
      .when(finished.length > 0, (el) => el.child(v_flex().gap(1).child(heading(t, "Finished").mb(4)).children(finished.map((s) => row(s)))))
      .when(next.length > 0, (el) => el.child(quiet(t, "Next: " + next.map((s) => s.id).join(", "))))
      .when(!!own, (el) => el.child(row(selected, selected.state === "waiting" ? { ...selected, text: "not started" } : selected)))
      .when(!!selected, (el) => el.child(v_flex().gap(8).pt(10).border_t(1).border_color(t.border)
        .child(this.fold(t, r, "told", "What the agent was told for " + selected.id, this.told(t, r, selected)))
        .child(this.fold(t, r, "branch", "Branch and start point", v_flex().gap(3).text_size(12).text_color(t.muted)
          .when(!!r.branch, (x) => x.child(div().child(r.branch)))
          .when(!!r.startedFrom, (x) => x.child(div().child(`Started from ${r.startedFrom}`)))
          .when(r.adopted, (x) => x.child(div().child(`Works in your own folder, on ${r.branch}. It started at commit ${r.base.slice(0, 8)}.`)))))))
      .when(!!goal, (el) => el.child(v_flex().gap(3).child(heading(t, "Goal")).child(div().text_size(13).child(goal))))
      .when(c.kind !== "done" && !!report, (el) => el.child(reportView))
      .child(pastRuns(t)));
  }
}
