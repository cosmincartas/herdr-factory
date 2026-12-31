// Factory runs. The props say what a copy shows:
//   { part: "run" }      the Run tab: the active space's run (run.js)
//   { part: "issue" }    the Issue tab: the issue that run works on (issue.js)
//   { part: "strip" }    the strip above the terminals: that run's stages and question (strip.js)
//   { part: "hand" }     the band above the Changes tab, with Hand to the factory… (hand.js)
//   { part: "handover", space }    what that opens: a goal for the agents to work on in the space's folder (handover.js)
//   { part: "review", run }    what Review opens: the document a run waits to have approved (review.js)
//   { run: id }          one run, in a pane that a start used to open beside its orchestrator
//   { part: "list" }, or none    Past runs: every run, in a dialog. The Run tab and the Factory
//                        (mods/factory) open it
// helper/runs.mjs keeps the runs and shared/runs/store.ts shares them with the sidebar and the tab row;
// agents' live status comes from Herdr itself.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, closeOverlay, nextCommand, props, run, terminals, theme, window } from "herdr";
import { HandView } from "./hand.js";
import { HandOver } from "./handover.js";
import { IssueView } from "./issue.js";
import { ReviewView } from "./review.js";
import { RunDetail, goes } from "../../shared/runs/detail.ts";
import { condition, refOf, titleOf } from "../../shared/runs/state.ts";
import { join, refresh, runsError, runsNow } from "../../shared/runs/store.ts";
import { RunView } from "./run.js";
import { StripView } from "./strip.js";
import { button, errorLine, hold, mark, openTerminal, stateText } from "../../shared/runs/ui.ts";

export default class Runs extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const part = p.part ?? (p.run ? "run" : "list");
    this.focus = cx.focus_handle();
    if (part === "run" || part === "issue" || part === "strip") {
      this.view = part === "run" ? new RunView(p.run) : part === "strip" ? new StripView() : new IssueView();
      if (checking()) return;
      join(cx);
      // Elapsed times change without an event.
      if (part !== "issue") cx.timer.every(30e3, (cx) => { const r = this.view.run(); if (r && goes(r) && window()?.visible) cx.notify(); });
      return;
    }
    if (part === "hand") { this.view = new HandView(); return; }
    if (part === "handover") {
      this.view = new HandOver(p.space, this.focus, () => this.close());
      if (!checking()) this.view.open(cx);
      return;
    }
    if (part === "review") {
      this.view = new ReviewView(p.run, p.under, this.focus, () => this.close());
      if (!checking()) this.view.open(cx);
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

  load(cx) { const r = this.shown(); if (r) this.detail.load(r, cx); }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  // ---------- pieces ----------

  row(t, r, all) {
    const c = condition(r, all, Date.now()), on = r.id === this.selected;
    return v_flex().id("run-" + r.id).flex_none().gap(3).px(12).py(9).border_b(1).border_color(t.border).cursor_pointer()
      .bg(on ? t.selected : t.surface).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.selected = r.id; this.detail.stopper.asked = null; this.load(cx); cx.notify(); })
      .child(h_flex().gap(8).items_center().child(mark(t, c.kind)).child(div().flex_1().min_w(0).truncate().child(titleOf(r))))
      .child(div().truncate().text_size(12).text_color(c.kind === "needs" || c.kind === "failed" ? t.foreground : t.muted).child([refOf(r), r.machine, stateText(c)].filter(Boolean).join(" · ")));
  }

  render(cx) {
    const t = theme();
    if (this.view) return this.view.render(t, cx);
    const root = v_flex().id("root").size_full().text_color(t.foreground).text_size(13).track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.close(); } });
    const all = terminals(), list = runsNow() ?? [], loading = !runsNow(), error = this.detail.stopper.error(this.shown()) || runsError(this.shown()?.machine);
    const failure = errorLine(t, error).flex_none().px(16).py(6).text_size(12).bg(t.raised);
    const side = (r) => div().id("detail").flex_1().min_w(0).min_h(0).bg(t.background).overflow_y_scrollbar()
      .child(r ? this.detail.draw(t, r, all) : div().p(20).text_color(t.muted).child(loading ? "Loading…" : "No run selected."));
    return root.bg(t.surface)
      .child(h_flex().flex_none().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
        .child(div().flex_1().font_semibold().text_size(15).child("Past runs"))
        .child(button("close", "Close", () => this.close(), t)))
      .when(!!error, (el) => el.child(failure))
      .child(h_flex().flex_1().min_h(0).items_stretch().on_mouse_down("left", hold)
        .child(v_flex().id("list").w(340).flex_none().min_h(0).border_r(1).border_color(t.border).overflow_y_scrollbar()
          .children(list.length ? list.map((r) => this.row(t, r, all)) : [div().p(16).text_color(t.muted).child(loading ? "Loading…" : "No runs yet. Start one from a project's issue in the Factory.")]))
        .child(side(this.shown())));
  }
}
