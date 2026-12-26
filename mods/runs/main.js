// Factory runs. The props say what a copy shows:
//   { part: "run" }      the Run tab: the active space's run (run.js)
//   { part: "issue" }    the Issue tab: the issue that run works on (issue.js)
//   { part: "strip" }    the strip above the terminals: that run's stages and question (strip.js)
//   { part: "hand" }     the band above the Changes tab, with Hand to the factory… (hand.js)
//   { part: "handover", space }    what that opens: a goal for the agents to work on in the space's folder (handover.js)
//   { run: id }          one run, in a pane that a start used to open beside its orchestrator
//   { part: "list" }, or none    Past runs: every run, in a dialog. The Run tab and the New space
//                        dialog (mods/issues) open it
// helper/runs.mjs keeps the runs and run-store.js shares them with the sidebar and the tab row;
// agents' live status comes from Herdr itself.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, closeOverlay, nextCommand, props, run, spaces, terminals, theme, window } from "herdr";
import { HandView } from "./hand.js";
import { HandOver } from "./handover.js";
import { IssueView } from "./issue.js";
import { agentsOf, condition, duration, goTo, label, orchestratorOf, refOf, titleOf } from "./run-state.js";
import { command, join, refresh, runsError, runsNow } from "./run-store.js";
import { RunView } from "./run.js";
import { StripView } from "./strip.js";
import { Stopper, browse, button, color, dot, heading, hold, isWeb, markdown, readRunFile, stageRow } from "./ui.js";

const goes = (r) => ["running", "needs-you"].includes(r.status);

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
    this.extra = {}; // the shown run's { id, diff, report, reportAt }
    this.selected = null;
    this.stopper = new Stopper();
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

  /** What the list leaves out, for the shown run only: its report and the size of its changes. */
  load(cx) {
    const r = this.shown();
    if (!r) return;
    if (this.extra.id !== r.id) this.extra = { id: r.id, diff: undefined, report: "", reportAt: null };
    const x = this.extra;
    if (x.reportAt !== r.reportAt) {
      x.reportAt = r.reportAt;
      cx.spawn(async (cx) => { x.report = r.reportAt ? await readRunFile(r, "report.md") : ""; cx.notify(); });
    }
    if (!r.gone) cx.spawn(async (cx) => {
      x.diff = await command(["diff", r.id]).then((d) => d.diff, () => null);
      cx.notify();
    });
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  go(to) {
    run(to.name, to.args);
    this.close();
  }

  // ---------- pieces ----------

  row(t, r, all) {
    const c = condition(r, all, Date.now()), on = r.id === this.selected;
    return v_flex().id("run-" + r.id).flex_none().gap(3).px(12).py(9).border_b(1).border_color(t.border).cursor_pointer()
      .bg(on ? t.selected : t.surface).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.selected = r.id; this.stopper.asked = null; this.load(cx); cx.notify(); })
      .child(h_flex().gap(8).items_center().child(dot(t, c.kind)).child(div().flex_1().min_w(0).truncate().child(titleOf(r))))
      .child(div().truncate().text_size(11.5).text_color(c.kind === "needs" || c.kind === "failed" ? t.blocked : t.muted).child(`${refOf(r)} · ${c.text}`));
  }

  agent(t, x, name) {
    const status = x.state === "live" ? x.status ?? "starting" : "ended";
    return h_flex().id("agent-" + x.address).gap(8).items_center().px(10).py(6).rounded(6).bg(t.raised)
      .when(x.state === "live", (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open its terminal")
        .on_mouse_down("left", hold).on_click(() => { run("terminal.peek", { terminal: x.address }); this.close(); }))
      .child(dot(t, status))
      .child(div().flex_none().child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(x.program?.name ?? ""))
      .child(div().flex_none().text_size(11.5).text_color(color(t, status)).child(status === "blocked" ? "needs you" : status));
  }

  detail(t, r, all) {
    const now = Date.now(), c = condition(r, all, now), over = r.ended ?? (["failed", "stopped"].includes(c.kind) ? now : null);
    const lead = orchestratorOf(r, all), agents = agentsOf(r, all);
    const to = goTo(r, spaces()), { diff, report } = this.extra.id === r.id ? this.extra : {};
    const time = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const word = (e) => (e.type === "stage" ? `${e.stage} ${e.state}` : e.type === "finish" ? e.state : e.type);
    return v_flex().p(16).gap(16)
      .child(v_flex().gap(4)
        .child(div().text_size(16).font_semibold().child(titleOf(r)))
        .child(div().text_size(12).text_color(t.muted).child(`${refOf(r)} · ${r.runbookTitle} · ${duration((r.ended ?? now) - r.created)}`)))
      .child(h_flex().gap(10).items_center().px(12).py(9).rounded(7).border(1).border_color(color(t, c.kind)).bg(t.surface)
        .child(dot(t, c.kind))
        .child(div().flex_1().min_w(0).child(c.text))
        .when(!!c.terminal, (el) => el.child(button("answer", "Answer", () => { run("terminal.peek", { terminal: c.terminal }); this.close(); }, t, true))))
      .child(v_flex().gap(7).child(heading(t, "Stages")).children(r.stages.map((s) => stageRow(t, r, s, over))))
      .when(!!lead || agents.length > 0, (el) => el.child(v_flex().gap(5).child(heading(t, "Agents"))
        .when(!!lead, (x) => x.child(this.agent(t, lead, "orchestrator")))
        .children(agents.map((x) => this.agent(t, x, label(x))))))
      .child(v_flex().gap(3).child(heading(t, "Changes"))
        .child(div().text_size(12.5).child(r.branch))
        .when(!!r.startedFrom, (el) => el.child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`Started from ${r.startedFrom}`)))
        .child(div().text_size(12).text_color(t.muted).child(r.gone ? "The worktree is gone" : diff === undefined ? "Counting…" : diff ?? "Couldn't count the changes")))
      .child(h_flex().flex_wrap().gap(8)
        .when(!!to, (el) => el.child(button("go", "Go to its space", () => this.go(to), t)))
        .when(isWeb(r.issue?.url), (el) => el.child(button("issue", "Open issue", () => browse(r.issue.url), t)))
        .when(goes(r), (el) => el.child(this.stopper.button(r, t))))
      .when(!!report, (el) => el.child(v_flex().gap(6).child(heading(t, "Report")).child(markdown("report-" + r.id, report))))
      .child(v_flex().gap(4).child(heading(t, "Activity"))
        .children(r.events.slice().reverse().map((e, i) => h_flex().id("event-" + i).gap(8).items_start().text_size(12)
          .child(div().flex_none().w(44).text_color(t.dim).child(time(e.at)))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(word(e) + (e.text ? ": " + e.text : "")))))
        .when(!r.events.length, (el) => el.child(div().text_size(12).text_color(t.dim).child(r.short ? "Not listed for an older run that is still going" : "Nothing reported yet"))));
  }

  render(cx) {
    const t = theme();
    if (this.view) return this.view.render(t, cx);
    const root = v_flex().id("root").size_full().text_color(t.foreground).text_size(13).track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.close(); } });
    const all = terminals(), list = runsNow() ?? [], loading = !runsNow(), error = this.stopper.error(this.shown()) || runsError();
    const failure = div().flex_none().px(16).py(6).text_size(12).bg(t.raised).text_color(t.blocked).child(error);
    const detail = (r) => div().id("detail").flex_1().min_w(0).min_h(0).bg(t.background).overflow_y_scrollbar()
      .child(r ? this.detail(t, r, all) : div().p(20).text_color(t.muted).child(loading ? "Loading…" : "No run selected."));
    return root.bg(t.surface)
      .child(h_flex().flex_none().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
        .child(div().flex_1().font_semibold().text_size(15).child("Past runs"))
        .child(button("close", "Close", () => this.close(), t)))
      .when(!!error, (el) => el.child(failure))
      .child(h_flex().flex_1().min_h(0).items_stretch().on_mouse_down("left", hold)
        .child(v_flex().id("list").w(340).flex_none().min_h(0).border_r(1).border_color(t.border).overflow_y_scrollbar()
          .children(list.length ? list.map((r) => this.row(t, r, all)) : [div().p(16).text_color(t.muted).child(loading ? "Loading…" : "No runs yet. Start one with New space, From an issue.")]))
        .child(detail(this.shown())));
  }
}
