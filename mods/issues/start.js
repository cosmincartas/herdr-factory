// Start work: pick a runbook and a repository for an issue, then start a run. runs.mjs does the work.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { pickFolder, spaces } from "herdr";
import { command } from "./run-store.js";
import { button, heading, stop, tilde } from "./ui.js";

export class StartForm {
  /** `on`: back() leaves the form, close() closes the dialog, runSpace() the way to the issue's going run or null, go() goes there. */
  constructor(key, on) {
    this.key = key;
    this.on = on;
    this.info = null;
    this.runbook = null;
    this.repo = null;
    this.busy = false;
    this.error = "";
  }

  async load(cx) {
    this.error = "";
    try {
      const near = spaces().filter((s) => !s.machine && s.folder).flatMap((s) => ["--near", s.folder]);
      this.info = await command(["options", "--issue", this.key, ...near]);
      this.runbook = this.info.suggested;
      this.repo = this.info.repos[0] ?? null;
    } catch (e) { this.error = e.message; }
    cx.notify();
  }

  async choose(cx) {
    const folder = await pickFolder({ prompt: "Repository for this issue" }).catch(() => null);
    if (folder) { this.repo = folder; this.error = ""; }
    cx.notify();
  }

  async start(cx) {
    if (this.busy || !this.ready()) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    try {
      // --again: the dialog already says when a run is going, and starting is then the person's choice.
      await command(["start", "--issue", this.key, "--runbook", this.runbook, "--repo", this.repo, ...(this.info.going ? ["--again"] : [])], 480000);
      this.on.close();
    } catch (e) { this.error = e.message; }
    this.busy = false;
    cx.notify();
  }

  ready() { return Boolean(this.info && !this.info.missing.length && this.runbook && this.repo); }

  render(t) {
    const i = this.info, there = i?.going && !this.busy ? this.on.runSpace() : null;
    const warn = (text, k) => div().id("warn-" + k).text_size(12).text_color(t.blocked).child(text);
    const choice = (r) => {
      const on = r.name === this.runbook;
      return v_flex().id("runbook-" + r.name).flex_none().gap(3).px(12).py(8).rounded(7).border(1).border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background)
        .when(!r.error, (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => { this.runbook = r.name; cx.notify(); }))
        .child(h_flex().gap(8).child(div().flex_1().font_semibold().child(r.title ?? r.name)).when(r.name === i.suggested, (el) => el.child(div().text_size(11).text_color(t.accent).child("suggested"))))
        .child(div().text_size(12).text_color(r.error ? t.blocked : t.muted).child(r.error ? "Can't be used: " + r.error : r.description))
        .when(on, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(r.stages.join("  →  "))));
    };
    return v_flex().size_full().p(18).gap(12)
      .child(v_flex().flex_none().gap(3)
        .child(div().text_size(15).font_semibold().child("Start work"))
        .child(div().truncate().text_size(12.5).text_color(t.muted).child(i ? `${i.issue.ref} · ${i.issue.title}` : this.key)))
      .when(!i && !this.error, (el) => el.child(div().text_color(t.muted).child("Looking for its repository…")))
      .when(!!i, (el) => el
        .child(v_flex().id("runbooks").flex_1().min_h(0).gap(6).overflow_y_scrollbar().child(heading(t, "Runbook")).children(i.runbooks.map(choice)))
        .child(v_flex().flex_none().gap(6).child(heading(t, "Repository"))
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_color(this.repo ? t.foreground : t.blocked).child(this.repo ? tilde(this.repo) : "None found on this computer for this issue"))
            .children(i.repos.filter((r) => r !== this.repo).slice(0, 2).map((r) => button("repo-" + r, tilde(r).split("/").pop(), (_e, cx) => { this.repo = r; cx.notify(); }, t)))
            .child(button("choose", "Choose folder…", (_e, cx) => cx.spawn(async (cx) => this.choose(cx)), t))))
        .child(div().flex_none().text_size(11.5).text_color(t.muted).child("Makes a new worktree and branch, and starts Claude there in auto mode. It commits locally; it never pushes or opens a pull request."))
        .when(!!i.going, (el) => el.child(warn(`Run ${i.going} is already working on this issue. Starting makes a second one.`, "going")))
        .children(i.missing.map(warn)))
      .when(!!this.error, (el) => el.child(warn(this.error, "error")))
      .child(h_flex().flex_none().gap(8).justify_end()
        .child(button("cancel", "Back", (_e, cx) => { if (!this.busy) this.on.back(); cx.notify(); }, t))
        .when(this.ready(), (el) => el.child(button("start", this.busy ? "Starting…" : i.going ? "Start another" : "Start", (_e, cx) => cx.spawn(async (cx) => this.start(cx)), t, there ? "" : "primary")))
        .when(!!there, (el) => el.child(button("go", "Go to its space", () => this.on.go(), t, "primary"))));
  }
}
