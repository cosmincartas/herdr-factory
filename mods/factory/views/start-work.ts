// The Start work dialog: a runbook for an issue, or a hunt for bugs without one, then a run made from the project's root workspace.
// runs.mjs (mods/runs) does the work. main.js draws it over the whole screen and gives it the keys.
// `view` is the screen: view.dialog is the open one. A project of another machine: the run is made and works
// there, and its space is opened from here.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { notify, run, spaces } from "herdr";
import { gatesText, goTo, idOn } from "../../../shared/runs/state.ts";
import { command, refresh, runsNow } from "../../../shared/runs/store.ts";
import { errorLine, heading, machineChip, showFar, warnLine } from "../../../shared/runs/ui.ts";
import { short, StartFrom } from "./start-from.ts";
import { button, stop, tilde } from "./ui.ts";

const START_MS = 480000;
const HUNT = "hunt"; // the runbook that needs no issue

/** Goes there, and closes the screen: it covers the space. */
export function goThere(view, to) {
  run(to.name, to.args);
  view.dismiss();
}

/** `issue` null: a hunt for bugs, on the branch that is picked. */
export function startWork(view, project, issue, cx) {
  view.leave();
  const dialog = (view.dialog = new StartWork(view, project, issue));
  cx.spawn(async (cx) => dialog.load(cx));
  cx.notify();
}

class StartWork {
  constructor(view, { name, root, machine = null }, issue) {
    this.view = view;
    this.root = root;
    this.machine = machine; // null: this computer
    this.name = name; // the project's
    this.issue = issue; // { key, ref, title }, or null
    this.info = null; // what `runs.mjs options` said
    this.runbook = null;
    this.looking = false;
    this.busy = false; // a start is going
    this.error = "";
    this.from = new StartFrom(view); // stays through another runbook and a failed start
  }

  /** Still on the screen: an answer for a dialog that was closed, or opened again, is dropped. */
  shown() { return this.view.dialog === this; }

  /** Asks what there is to start with. An error already on the screen stays. */
  async load(cx) {
    this.looking = true;
    cx.notify();
    let info = null, error = "";
    try { info = await command(["options", ...(this.issue ? ["--issue", this.issue.key] : ["--runbook", HUNT]), "--root", this.root], undefined, this.machine); } catch (e) { error = e.message; }
    if (!this.shown()) return;
    this.looking = false;
    if (info) { this.info = info; this.runbook ??= info.suggested; }
    if (this.from.open && !this.from.usable(this.info)) this.from.close(cx); // the root went
    this.error ||= error;
    cx.notify();
  }

  chosen() { return this.info?.runbooks.find((r) => r.name === this.runbook && !r.error) ?? null; }

  ready() { return Boolean(!this.busy && !this.looking && this.chosen() && !this.chosen().gatesError && !this.info.root.problem && !this.info.missing.length); }

  /** The command to the space of the run that is already going, or null. */
  there() {
    const going = runsNow()?.find((r) => r.id === idOn(this.machine, this.info?.going));
    return going ? goTo(going, spaces()) : null;
  }

  async start(cx) {
    if (!this.ready()) return;
    const { info } = this, { branch, folder } = this.chosen(), base = this.from.base(info);
    this.busy = true;
    if (this.from.open) this.from.close(cx);
    this.error = "";
    cx.notify();
    let started = null, error = "";
    try {
      // --again: the dialog already says when a run is going, and starting is then the person's choice.
      started = await command(["start", ...(this.issue ? ["--issue", this.issue.key] : []), "--runbook", this.runbook, "--root", info.root.folder, "--branch", branch, "--folder", folder, ...(base ? ["--base", base] : []), ...(info.going ? ["--again"] : []), ...(this.machine ? ["--no-view"] : [])], START_MS, this.machine);
      if (this.machine) await this.open(started);
    } catch (e) { error = e.message; }
    refresh(); // the list of runs
    if (!this.shown()) return;
    // The run's space is open and has the focus: the screen only has to go. Still busy, so nothing starts twice.
    if (started) return this.view.dismiss();
    this.busy = false;
    this.error = error;
    await this.load(cx); // a name taken meanwhile, or a run that stayed
  }

  /** Opens the space of a run that was started on another machine: `start` would open it in that machine's own window. */
  async open({ worktree, viewer }) {
    try { await showFar({ machine: this.machine, worktree }, null, viewer); }
    catch (e) { notify({ title: "The run started, but its space couldn't be opened", body: `${e.message}. Go to its space is on the Dashboard.`, level: "warning" }); }
  }

  /** A key without a modifier. A held Enter is one press: the pick it made never starts. */
  key(e, cx) {
    if (e.key === "enter") { if (!e.is_held) this.enter(cx); return; }
    const step = { up: -1, down: 1 }[e.key];
    if (!step || this.busy || !this.from.usable(this.info)) return;
    if (this.from.open) this.from.move(this.info, step, cx);
    else if (step > 0) this.from.show(this.info, cx);
  }

  /** Enter in the list's filter field. It reaches key() too, before or after this: one of them picks. */
  submit(cx) {
    if (!this.from.open) return;
    this.from.pickAt(this.info, cx);
    this.from.swallow = !this.from.open;
  }

  /** Escape closes the list, else the dialog, unless it is starting. */
  escape(cx) {
    if (this.from.open) this.from.close(cx);
    else if (!this.busy) this.view.closeDialog(cx);
  }

  /** Enter picks in an open list. Else it does the main button: with a run going that is its space, so Enter never makes a second run. */
  enter(cx) {
    if (this.from.swallow) { this.from.swallow = false; return; }
    if (this.from.open) return this.from.pickAt(this.info, cx);
    if (this.busy) return;
    if (!this.info?.going) return cx.spawn(async (cx) => this.start(cx));
    const to = this.there();
    if (to) goThere(this.view, to);
  }

  render(t) {
    const i = this.info, chosen = this.chosen(), going = i?.going, to = going && !this.busy ? this.there() : null;
    const from = this.from.usable(i) ? this.from.current(i) : null;
    const { machine } = this, gates = gatesText(chosen); // read-only: Configuration switches them, on the run's own machine
    const where = tilde(chosen?.folder ?? "", machine), branch = `${chosen?.branch}${from ? `, from ${short(from.name)}` : ""}`;
    const line = (id, el) => el.id(id).flex_none().text_size(12);
    const quiet = (text) => div().text_color(t.muted).child(text);
    const card = (r) => {
      const on = r.name === this.runbook && !r.error;
      return v_flex().id("runbook-" + r.name).flex_none().gap(3).px(12).py(8).rounded(7).border(1).border_color(t.border).bg(on ? t.selected : t.background)
        .when(!r.error, (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => { if (!this.busy) this.runbook = r.name; cx.notify(); }))
        .child(h_flex().gap(8).child(div().flex_1().font_semibold().child(r.title ?? r.name)).when(r.name === i.suggested, (el) => el.child(div().text_size(12).text_color(t.muted).child("suggested"))))
        .child((r.error ? errorLine(t, "Can't be used: " + r.error) : quiet(r.description)).text_size(12))
        .when(on, (el) => el.child(div().text_size(12).text_color(t.muted).child(r.stages.join("  →  "))));
    };
    const panel = v_flex().id("start-work").w(520).max_w_full().max_h_full().p(18).gap(12).rounded(10).border(1).border_color(t.border).bg(t.surface)
      .child(v_flex().flex_none().gap(3)
        .child(h_flex().gap(8).items_center().child(div().text_size(15).font_semibold().child(this.issue ? "Start work" : "Hunt for bugs")).when(!!machine, (el) => el.child(machineChip(t, machine))))
        .child(div().truncate().text_size(12).text_color(t.muted).child(this.issue ? `${this.issue.ref} · ${this.issue.title}` : `${this.name} · no issue needed`)))
      .when(!!i, (el) => el
        .child(heading(t, "Runbook").flex_none())
        .child(v_flex().id("runbooks").flex_initial().min_h(0).gap(6).overflow_y_scroll().children(i.runbooks.map(card)))
        .when(this.from.usable(i), (el) => el.children(this.from.render(t, i, this.busy)))
        .when(!!chosen?.branch, (el) => el.child(line("start-where", quiet(
          `${machine ? `Runs on ${machine}. Makes a new space there, in ${where} on branch ${branch}, opens it here too,` : `Makes a new space under the root, in ${where} on branch ${branch},`} and starts Claude there in auto mode. ${machine ? "It goes on when you close Herdr here. " : ""}It commits locally; it never pushes or opens a pull request.`)).min_w(0)))
        .when(!!gates, (el) => el.child(line("start-gates", chosen.gatesError ? errorLine(t, gates) : quiet(gates + (machine ? ` The gates are set on ${machine}.` : "")))))
        .when(!!i.root.problem, (el) => el
          .child(line("start-root", errorLine(t, i.root.problem)))
          .child(h_flex().flex_none().child(button(t, "start-setup", "Open Setup", (_e, cx) => this.view.showTab("setup", cx)))))
        .when(!!going, (el) => el.child(line("start-going", warnLine(t, `Run ${going} is already working on this issue. Starting makes a second one.`))))
        .children(i.missing.map((text, k) => line("start-missing-" + k, errorLine(t, text)))))
      .when(this.looking, (el) => el.child(line("start-looking", quiet("Looking up the runbooks and the branch…"))))
      .when(!!this.error, (el) => el.child(line("start-error", errorLine(t, this.error))))
      .child(h_flex().flex_none().gap(8).justify_end()
        .child(button(t, "start-cancel", "Cancel", (_e, cx) => this.view.closeDialog(cx), false, this.busy))
        .child(button(t, "start-go-ahead", this.busy ? "Starting…" : (going ? "Start another" : "Start") + (machine ? ` on ${machine}` : ""), (_e, cx) => cx.spawn(async (cx) => this.start(cx)), !going, !this.ready()))
        .when(!!to, (el) => el.child(button(t, "start-go", "Go to its space", () => goThere(this.view, to), true))));
    // Over everything: a press or a scroll beside the panel ends here, and does nothing.
    return h_flex().id("start-backdrop").absolute().inset_0().p(24).items_center().justify_center().bg("#00000080").cursor_default()
      .on_mouse_down("left", stop).on_mouse_down("right", stop).on_mouse_down("middle", stop).on_scroll_wheel(stop)
      .child(panel);
  }
}
