// Factory runs. The props say what a copy shows:
//   { part: "run" }      the Run tab: the active space's run (views/run.ts)
//   { part: "issue" }    the Issue tab: the issue that run works on (views/issue.ts)
//   { part: "strip" }    the strip above the terminals: that run's stages and question (views/strip.ts)
//   { part: "hand" }     the band above the Changes tab, with Hand to the factory… (views/hand.ts)
//   { part: "handover", space }    what that opens: a goal for the agents to work on in the space's folder (views/handover.ts)
//   { part: "review", run }    what Review opens: the document a run waits to have approved (views/review.ts)
//   { run: id }          one run, in a pane that a start used to open beside its orchestrator
//   { part: "list" }, or none    Past runs: every run, in a dialog. The Run tab and the Factory
//                        (mods/factory) open it (views/list.ts; what is selected stays here)
// helper/lifecycle.ts starts the runs, helper/state.ts reads them and shared/runs/store.ts shares them with the sidebar
// and the tab row; agents' live status comes from Herdr itself. logic/ has the rules of the views that draw nothing.

import { View } from "gpui-kit";
import type { AsyncContext, Context, FocusHandle } from "gpui-kit";
import { checking, closeOverlay, nextCommand, props, run, theme, window } from "herdr";
import { HandView } from "./views/hand.ts";
import { HandOver } from "./views/handover.ts";
import { IssueView } from "./views/issue.ts";
import { ReviewView } from "./views/review.ts";
import { drawPastRuns } from "./views/list.ts";
import type { Run } from "../../shared/runs/contract.ts";
import { RunDetail, goes } from "../../shared/runs/detail.ts";
import { join, refresh, runsNow } from "../../shared/runs/store.ts";
import { RunView } from "./views/run.ts";
import { StripView } from "./views/strip.ts";
import { openTerminal } from "../../shared/runs/ui.ts";
import type { Theme } from "../../shared/ui/elements.ts";

/** What a copy is opened with, see above. */
type Props = { part?: string; run?: string; space?: string; under?: string; overlay?: string };

export default class Runs extends View {
  declare focus: FocusHandle;
  declare view: RunView | StripView | IssueView | HandView | HandOver | ReviewView;
  declare selected: string | null;
  declare detail: RunDetail;

  init(_props: unknown, cx: AsyncContext) {
    const p: Props = props() ?? {};
    const part = p.part ?? (p.run ? "run" : "list");
    this.focus = cx.focus_handle();
    if (part === "run" || part === "issue" || part === "strip") {
      this.view = part === "run" ? new RunView(p.run) : part === "strip" ? new StripView() : new IssueView();
      if (checking()) return;
      join(cx);
      // Elapsed times change without an event.
      if (part !== "issue") cx.timer.every(30e3, (cx) => { const r = (this.view as RunView | StripView).run(); if (r && goes(r) && window()?.visible) cx.notify(); });
      return;
    }
    if (part === "hand") { this.view = new HandView(); return; }
    if (part === "handover") {
      this.view = new HandOver(p.space, this.focus, () => this.close());
      if (!checking()) (this.view as HandOver).open(cx);
      return;
    }
    if (part === "review") {
      this.view = new ReviewView(p.run, p.under, this.focus, () => this.close());
      if (!checking()) (this.view as ReviewView).open(cx);
      return;
    }
    this.selected = null;
    this.detail = new RunDetail(
      (terminal) => { openTerminal(terminal); this.close(); },
      (to) => { run(to.name, to.args); this.close(); });
    if (checking()) return;
    this.focus.focus();
    // "runs.refresh", from keys.json or herdr-app do.
    cx.spawn(async (cx) => { for (;;) if ((await nextCommand()) === "refresh") { refresh(); this.load(cx); } });
    join(cx, (cx) => this.load(cx));
    this.load(cx);
    // Elapsed times and the diff size change without an event.
    cx.timer.every(30e3, (cx) => { if (window()?.visible && (runsNow() ?? []).some(goes)) { this.load(cx); cx.notify(); } });
  }

  shown() { const list = runsNow() ?? []; return list.find((r) => r.id === this.selected) ?? list[0]; }

  load(cx: Context) { const r = this.shown(); if (r) this.detail.load(r, cx); }

  select(r: Run, cx: Context) { this.selected = r.id; this.detail.stopper.asked = null; this.load(cx); cx.notify(); }

  close() { const id = (props() as Props | null)?.overlay; if (id) closeOverlay(id); }

  render(cx: Context) {
    const t = theme() as Theme; // Herdr's types call its colors strings
    if (this.view) return this.view.render(t, cx);
    return drawPastRuns(t, {
      focus: this.focus, detail: this.detail, selected: this.selected, shown: () => this.shown(),
      select: (r, cx) => this.select(r, cx), close: () => this.close(),
    });
  }
}
