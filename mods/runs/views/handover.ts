// Hand to the factory: a goal in the person's own words, a runbook, and what the code in the space's
// folder is. The run works in that folder. helper/lifecycle.ts looks at the folder, refuses and starts;
// nothing here changes it.

import { div } from "gpui-kit";
import type { AsyncContext, Context, FocusHandle, NativeElement } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { home, panes, spaces, window } from "herdr";
import { MAX_GOAL, blockersOf, canStart } from "../logic/handover.ts";
import type { HandOptions } from "../../../shared/runs/contract.ts";
import { gatesText, placeOf } from "../../../shared/runs/state.ts";
import { command, messageOf, refresh } from "../../../shared/runs/store.ts";
import { button, errorLine, heading, hold, warnLine } from "../../../shared/runs/ui.ts";
import type { Theme } from "../../../shared/runs/ui.ts";

const START_TIMEOUT = 480000;
const FOCUS_EVERY = 1000, TYPED = 800; // ms: how soon a window that came back is noticed; how long a pause ends typing
const EXISTING: [id: "draft" | "keep", title: string, about: string][] = [
  ["draft", "A draft", "It shows what you want. The agents may rewrite or drop it."],
  ["keep", "Code to keep", "The agents build on it and change it only where the goal needs."],
];

// The goal typed for a space survives closing the window, as it does a reload. Data only.
const DRAFTS = Symbol.for("herdr-factory.handover.v1");
const drafts = () => ((globalThis as { [DRAFTS]?: Record<string, string> })[DRAFTS] ??= {});
const tilde = (path: string) => (path.startsWith(home() + "/") ? "~" + path.slice(home().length) : path);

export class HandOver {
  declare space: string;
  declare focus: FocusHandle;
  declare close: () => void;
  declare info: (HandOptions & { goal: string }) | null;
  declare looks: number;
  declare looking: boolean;
  declare runbook: string | null;
  declare existing: "draft" | "keep";
  declare onDefault: boolean;
  declare busy: boolean;
  declare error: string;
  declare away: boolean;
  declare goal: TextareaState;

  /** `focus`: the window's focus handle. `close` closes the window. */
  constructor(space: string, focus: FocusHandle, close: () => void) {
    this.space = space;
    this.focus = focus;
    this.close = close;
    this.info = null; // `runs.mjs options` for the folder
    this.looks = 0; // only the last look counts
    this.looking = false;
    this.runbook = null; // null: the suggested one
    this.existing = "draft";
    this.onDefault = false;
    this.busy = false;
    this.error = "";
    this.away = false;
    this.goal = TextareaState.new({ value: drafts()[space] ?? "", placeholder: "What should be true when it is done?", rows: 5 });
    this.goal.on("change", (_e, cx) => {
      const text = drafts()[space] = this.goal.value();
      // Another goal can suggest another runbook.
      cx.timer.after(TYPED, (cx) => { if (this.goal.value() === text && this.info?.goal !== text) cx.spawn(async (cx) => this.look(cx)); });
      cx.notify();
    });
  }

  open(cx: Context) {
    this.goal.focus();
    cx.spawn(async (cx) => this.look(cx));
    // The person may have committed in another window.
    cx.timer.every(FOCUS_EVERY, (cx) => {
      const away = window()?.active === false, back = this.away && !away;
      this.away = away;
      if (back) cx.spawn(async (cx) => this.look(cx));
    });
  }

  /** Asks git, hc and the runs how things are now. */
  async look(cx: AsyncContext) {
    if (this.busy) return;
    const mine = ++this.looks, goal = this.goal.value(), space = spaces().find((s) => s.id === this.space), folder = space && placeOf(space, panes());
    this.looking = true;
    cx.notify();
    let info = null, error = "";
    try {
      if (!folder) throw new Error("This space is closed.");
      // Asserted, not checked: an answer of another shape shows as it did.
      info = { ...(await command(["options", "--worktree", folder, "--space", this.space, "--goal", goal]) as HandOptions), goal };
    } catch (e) { error = messageOf(e); }
    if (mine !== this.looks) return;
    if (info?.tree?.branch !== this.info?.tree?.branch) this.onDefault = false; // the tick was for another branch
    Object.assign(this, { info, error, looking: false });
    cx.notify();
  }

  chosen() { return this.runbook ?? this.info?.suggested ?? null; }

  runbookChosen() { return this.info?.runbooks.find((r) => r.name === this.chosen()); }

  ready() {
    return canStart(this.info, { looking: this.looking, goal: this.goal.value(), chosen: this.chosen(), book: this.runbookChosen(), onDefault: this.onDefault });
  }

  async start(cx: AsyncContext) {
    if (this.busy || !this.ready()) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    try {
      await command(["start", "--worktree", this.info.tree.top, "--space", this.space, "--existing", this.existing, "--runbook", this.chosen(),
        ...(this.info.tree.isDefault ? ["--on-default"] : []), "--goal", this.goal.value()], START_TIMEOUT);
    } catch (e) {
      this.busy = false;
      await this.look(cx); // it can be uncommitted files, or another run
      this.error = messageOf(e);
      return cx.notify();
    }
    delete drafts()[this.space];
    refresh();
    this.close(); // last: it ends this task
  }

  // ---------- pieces ----------

  option(t: Theme, id: string, title: string, about: string, on: boolean, pick: (() => void) | null) {
    return v_flex().id(id).flex_none().gap(2).px(12).py(7).rounded(7).border(1).border_color(t.border).bg(on ? t.selected : t.background)
      .on_mouse_down("left", hold)
      .when(!!pick, (el) => el.cursor_pointer().on_click((_e, cx) => { if (!this.busy) pick(); cx.notify(); }))
      .child(title).when(!!about, (el) => el.child((pick ? div().text_color(t.muted).child(about) : errorLine(t, about)).text_size(12)));
  }

  /** Files to commit first: how many, the first ones, and Look again. */
  uncommitted(t: Theme, tree: HandOptions["tree"]) {
    const { changed, files } = tree, more = changed - files.length;
    return v_flex().id("uncommitted").flex_none().gap(4).px(12).py(9).rounded(7).border(1).border_color(t.border)
      .child(warnLine(t, changed === 1 ? "1 uncommitted file" : `${changed} uncommitted files`))
      .children(files.map((f, i) => div().id("file-" + i).truncate().text_size(12).text_color(t.muted).child(f)))
      .when(more > 0, (el) => el.child(div().text_size(12).text_color(t.muted).child(`and ${more} more`)))
      .child(div().text_size(12).child("Commit them first, for example in the Changes tab. The factory never commits your changes."));
  }

  render(t: Theme): NativeElement {
    const i = this.info, tree = i?.tree, length = this.goal.value().trim().length, blockers = blockersOf(i);
    const book = this.runbookChosen(), gates = gatesText(book);
    const warn = (text: string, k: string | number) => errorLine(t, text).id("warn-" + k).flex_none().text_size(12);
    return v_flex().id("handover").size_full().p(18).gap(12).bg(t.surface).text_color(t.foreground).text_size(13)
      .track_focus(this.focus).on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); if (!this.busy) this.close(); } })
      .child(v_flex().flex_none().gap(3)
        .child(div().text_size(15).font_semibold().child("Hand to the factory"))
        .child(div().truncate().text_size(12).text_color(t.muted).child(tree ? `${tilde(tree.top)} · ${tree.branch ?? "no branch"}` : i || this.error ? "" : "Looking at its folder…")))
      .child(v_flex().id("handover-form").flex_1().min_h(0).gap(12).overflow_y_scrollbar()
        .child(v_flex().flex_none().gap(6).child(heading(t, "Goal"))
          .child(div().on_mouse_down("left", hold).child(Textarea.new(this.goal).w_full().h(110).p(8).rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground)))
          .when(length > MAX_GOAL, (el) => el.child(warn(`At most ${MAX_GOAL} characters: this has ${length}.`, "length"))))
        .when(!!tree && tree.changed > 0, (el) => el.child(this.uncommitted(t, tree)))
        .children(blockers.map(warn))
        .child(v_flex().flex_none().gap(6).child(heading(t, "The code that is here"))
          .children(EXISTING.map(([id, title, about]) => this.option(t, "existing-" + id, title, about, this.existing === id, () => { this.existing = id; }))))
        .when(!!i, (el) => el.child(v_flex().flex_none().gap(6).child(heading(t, "Runbook"))
          .children(i.runbooks.map((r) => this.option(t, "runbook-" + r.name, r.title + (r.name === i.suggested ? " (suggested)" : ""), r.error ? "Can't be used: " + r.error : r.description,
            r.name === this.chosen(), r.error ? null : () => { this.runbook = r.name; })))
          .when(!!gates, (x) => x.child(book.gatesError ? warn(gates, "gates") : div().id("gates").flex_none().text_size(12).child(gates))))))
      .when(!!tree?.isDefault, (el) => el.child(h_flex().id("on-default").flex_none().gap(8).items_center().cursor_pointer().on_mouse_down("left", hold)
        .on_click((_e, cx) => { if (!this.busy) this.onDefault = !this.onDefault; cx.notify(); })
        .child(div().flex_none().w(16).h(16).rounded(4).border(1).border_color(t.input).text_size(12).text_center().child(this.onDefault ? "✓" : ""))
        .child(`The run commits on ${tree.branch}, the default branch.`)))
      .child(div().flex_none().text_size(12).text_color(t.muted).child("Starts Claude in auto mode in a new tab of this space, working in this folder and on this branch. It commits locally; it never pushes or opens a pull request."))
      .when(!!this.error, (el) => el.child(warn(this.error, "error")))
      .child(h_flex().flex_none().gap(8).justify_end()
        .child(button("cancel", "Close", () => { if (!this.busy) this.close(); }, t))
        .child(button("again", this.looking ? "Looking…" : "Look again", (_e, cx) => cx.spawn(async (cx) => this.look(cx)), t))
        .child(button("start", this.busy ? "Starting…" : "Start", (_e, cx) => cx.spawn(async (cx) => this.start(cx)), t, true).when(!this.ready(), (el) => el.opacity(0.45))));
  }
}
