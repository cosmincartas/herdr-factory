// Factory runs: what each run's orchestrator and agents are doing.
//   no props          every run, in a window (palette: "Factory runs")
//   { run: id }       one run, in the pane beside its orchestrator
//   { start: key, from: overlay }    the "Start work" dialog for an issue, opened by the issues mod in `from`
// helper/runs.mjs keeps the runs; agents' live status comes from Herdr itself.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { checking, closeOverlay, exec, home, nextCommand, notify, props, run, spaces, terminals, theme, watchFolder, window } from "herdr";
import { runs } from "./helper.js";
import { StartForm } from "./start.js";
import { agentsOf, condition, duration, label, orchestratorOf } from "./state.js";

const stop = (_e, cx) => cx.stop_propagation();

export default class Runs extends View {
  init(_props, cx) {
    this.list = null;
    this.error = "";
    this.selected = props()?.run ?? null;
    this.stopping = null; // the run whose Stop was pressed once
    this.told = new Set(); // blocked agents already notified about
    this.dir = home() + "/.local/state/herdr-factory/runs";
    this.focus = cx.focus_handle();
    this.form = props()?.start ? new StartForm(props().start, () => this.close()) : null;
    if (checking()) return;
    if (this.form) {
      this.focus.focus();
      const from = props().from;
      cx.spawn(async (cx) => { await this.form.load(cx); if (from) closeOverlay(from); }); // last: it ends this task
      return;
    }
    if (!props()?.run) this.focus.focus();
    // "runs.refresh", from keys.json or herdr-app do.
    cx.spawn(async (cx) => { for (;;) if ((await nextCommand()) === "refresh") await this.load(cx); });
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", "-m", "700", this.dir]);
      for (;;) { await this.load(cx); await watchFolder(this.dir); }
    });
    // Elapsed times and the diff size change without an event.
    cx.timer.every(30e3, (cx) => { if (window()?.visible && this.active()) cx.spawn(async (cx) => this.load(cx)); });
    if (props()?.run) cx.timer.every(3e3, () => this.tell());
  }

  active() { return (this.list ?? []).some((r) => ["running", "needs-you"].includes(r.status)); }

  async load(cx) {
    try { this.list = (await runs(["list"])).runs; this.error = ""; }
    catch (e) { this.error = e.message; }
    cx.notify();
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  /** Herdr announces the orchestrator, which has a pane. Its agents have none: do that here. */
  tell() {
    const r = this.list?.find((x) => x.id === props().run);
    if (!r) return;
    const blocked = agentsOf(r, terminals()).filter((t) => t.state === "live" && t.status === "blocked");
    for (const t of blocked) if (!this.told.has(t.address))
      notify({ title: `${label(t)} needs you`, body: `${r.issue.ref}: ${r.issue.title}`, level: "warning", action: { name: "terminal.peek", args: { terminal: t.address } } });
    this.told = new Set(blocked.map((t) => t.address)); // asked again later: tell again
  }

  async stop(r, cx) {
    if (this.stopping !== r.id) { this.stopping = r.id; return cx.notify(); }
    this.stopping = null;
    try { await runs(["stop", r.id]); } catch (e) { this.error = e.message; }
    await this.load(cx);
  }

  go(r) {
    if (r.space && spaces().some((s) => s.id === r.space)) run("space.select", { id: r.space });
    else run("space.new", { folder: r.worktree, machine: "" }); // its space was closed
    this.close();
  }

  // ---------- pieces ----------

  button(id, text, onClick, t, primary = false) {
    return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12).cursor_pointer()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))).on_mouse_down("left", stop).on_click(onClick).child(text);
  }

  color(t, kind) { return { working: t.working, needs: t.blocked, blocked: t.blocked, error: t.blocked, failed: t.blocked, done: t.done }[kind] ?? t.muted; }

  dot(t, kind) {
    const d = div().flex_none().w(8).h(8).rounded(4).bg(this.color(t, kind));
    return kind === "working" ? d.loop("opacity", { from: 0.35, to: 1, period: 1400 }) : d;
  }

  heading(t, text) { return div().text_size(11.5).font_semibold().text_color(t.muted).child(text); }

  row(t, r, all) {
    const c = condition(r, all, Date.now()), on = r.id === this.selected;
    return v_flex().id("run-" + r.id).flex_none().gap(3).px(12).py(9).border_b(1).border_color(t.border).cursor_pointer()
      .bg(on ? t.selected : t.surface).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.selected = r.id; this.stopping = null; cx.notify(); })
      .child(h_flex().gap(8).items_center().child(this.dot(t, c.kind)).child(div().flex_1().min_w(0).truncate().child(r.issue.title)))
      .child(div().truncate().text_size(11.5).text_color(c.kind === "needs" || c.kind === "failed" ? t.blocked : t.muted).child(`${r.issue.ref} · ${c.text}`));
  }

  stage(t, r, s, ended) {
    const mark = { done: "✓", failed: "✕", skipped: "–", working: "●" }[s.state] ?? "○";
    const color = s.state === "waiting" || s.state === "skipped" ? t.dim : this.color(t, s.state);
    const time = s.started && (s.ended ?? ended ?? Date.now()) - s.started;
    const m = div().flex_none().w(14).text_color(color).child(mark);
    return h_flex().id("stage-" + r.id + s.id).gap(8).items_start().text_size(12.5)
      .child(s.state === "working" && !ended ? m.loop("opacity", { from: 0.35, to: 1, period: 1400 }) : m)
      .child(div().flex_none().w(84).text_color(s.state === "waiting" ? t.dim : t.foreground).when(s.state === "working", (el) => el.font_semibold()).child(s.id))
      .child(div().flex_1().min_w(0).text_color(t.muted).child(s.text ?? (s.state === "skipped" ? "skipped" : "")))
      .when(!!time, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(duration(time))));
  }

  agent(t, x, name) {
    const status = x.state === "live" ? x.status ?? "starting" : "ended";
    return h_flex().id("agent-" + x.address).gap(8).items_center().px(10).py(6).rounded(6).bg(t.raised)
      .when(x.state === "live", (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open its terminal")
        .on_mouse_down("left", stop).on_click(() => { run("terminal.peek", { terminal: x.address }); this.close(); }))
      .child(this.dot(t, status))
      .child(div().flex_none().child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(x.program?.name ?? ""))
      .child(div().flex_none().text_size(11.5).text_color(this.color(t, status)).child(status === "blocked" ? "needs you" : status));
  }

  detail(t, r, all) {
    const now = Date.now(), c = condition(r, all, now), over = r.ended ?? (["failed", "stopped"].includes(c.kind) ? now : null);
    const lead = orchestratorOf(r, all), agents = agentsOf(r, all);
    const going = ["running", "needs-you"].includes(r.status);
    const time = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const word = (e) => (e.type === "stage" ? `${e.stage} ${e.state}` : e.type === "finish" ? e.state : e.type);
    return v_flex().p(16).gap(16)
      .child(v_flex().gap(4)
        .child(div().text_size(16).font_semibold().child(r.issue.title))
        .child(div().text_size(12).text_color(t.muted).child(`${r.issue.ref} · ${r.runbookTitle} · ${duration((r.ended ?? now) - r.created)}`)))
      .child(h_flex().gap(10).items_center().px(12).py(9).rounded(7).border(1).border_color(this.color(t, c.kind)).bg(t.surface)
        .child(this.dot(t, c.kind))
        .child(div().flex_1().min_w(0).child(c.text))
        .when(!!c.terminal, (el) => el.child(this.button("answer", "Answer", () => { run("terminal.peek", { terminal: c.terminal }); this.close(); }, t, true))))
      .child(v_flex().gap(7).child(this.heading(t, "Stages")).children(r.stages.map((s) => this.stage(t, r, s, over))))
      .when(!!lead || agents.length > 0, (el) => el.child(v_flex().gap(5).child(this.heading(t, "Agents"))
        .when(!!lead, (x) => x.child(this.agent(t, lead, "orchestrator")))
        .children(agents.map((x) => this.agent(t, x, label(x))))))
      .child(v_flex().gap(3).child(this.heading(t, "Changes"))
        .child(div().text_size(12.5).child(r.branch))
        .child(div().text_size(12).text_color(t.muted).child(r.diff ?? "The worktree is gone")))
      .child(h_flex().flex_wrap().gap(8)
        .when(!props()?.run, (el) => el.child(this.button("go", "Go to its space", () => this.go(r), t)))
        .when(/^https?:\/\//i.test(r.issue.url ?? ""), (el) => el.child(this.button("issue", "Open issue", () => this.browse(r.issue.url), t)))
        .when(going, (el) => el.child(this.button("stop", this.stopping === r.id ? "Press again to end its agents" : "Stop", (_e, cx) => cx.spawn(async (cx) => this.stop(r, cx)), t))))
      .when(!!r.report, (el) => el.child(v_flex().gap(6).child(this.heading(t, "Report")).child(TextView.markdown("report-" + r.id, r.report).raw_html(false).selectable(true))))
      .child(v_flex().gap(4).child(this.heading(t, "Activity"))
        .children(r.events.slice().reverse().map((e, i) => h_flex().id("event-" + i).gap(8).items_start().text_size(12)
          .child(div().flex_none().w(44).text_color(t.dim).child(time(e.at)))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(word(e) + (e.text ? ": " + e.text : "")))))
        .when(!r.events.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("Nothing reported yet"))));
  }

  browse(url) { exec("xdg-open", [url]).catch(() => exec("open", [url]).catch(() => {})); }

  render(_cx) {
    const t = theme();
    const root = v_flex().id("root").size_full().text_color(t.foreground).text_size(13).track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") this.close(); else if (this.form && e.key === "enter") cx.spawn(async (cx) => this.form.start(cx)); });
    if (this.form) return root.bg(t.popover).child(this.form.render(t, this.button));
    const all = terminals(), list = this.list ?? [];
    const failure = div().flex_none().px(16).py(6).text_size(12).bg(t.raised).text_color(t.blocked).child(this.error);
    const detail = (r) => div().id("detail").flex_1().min_w(0).min_h(0).bg(t.background).overflow_y_scrollbar()
      .child(r ? this.detail(t, r, all) : div().p(20).text_color(t.muted).child(this.list ? "No run selected." : "Loading…"));
    if (props()?.run) return root.bg(t.background).when(!!this.error, (el) => el.child(failure)).child(detail(list.find((r) => r.id === props().run)));
    const shown = list.find((r) => r.id === this.selected) ?? list[0];
    return root.bg(t.surface)
      .child(h_flex().flex_none().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
        .child(div().flex_1().font_semibold().text_size(15).child("Factory runs"))
        .child(this.button("close", "Close", () => this.close(), t)))
      .when(!!this.error, (el) => el.child(failure))
      .child(h_flex().flex_1().min_h(0).items_stretch().on_mouse_down("left", stop)
        .child(v_flex().id("list").w(340).flex_none().min_h(0).border_r(1).border_color(t.border).overflow_y_scrollbar()
          .children(list.length ? list.map((r) => this.row(t, r, all)) : [div().p(16).text_color(t.muted).child(this.list ? "No runs yet. Open Issues, pick one and press Start work." : "Loading…")]))
        .child(detail(shown)));
  }
}
