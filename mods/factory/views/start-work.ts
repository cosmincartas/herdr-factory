// The Start work dialog: a runbook for an issue, or a hunt for bugs without one, then a run made from the project's root workspace.
// runs.mjs (mods/runs) does the work. main.ts opens it, draws it over the whole screen and gives it the keys.
// A project of another machine: the run is made and works there, and its space is opened from here.

import { div } from "gpui-kit";
import type { Context, KeyEvent, NativeElement } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { notify, run, spaces } from "herdr";
import { absentOr, shown } from "../logic/issues.ts";
import type { Project } from "../logic/projects.ts";
import type { Issue } from "../../../shared/issues/contract.ts";
import { record } from "../../../shared/runs/contract.ts";
import type { ProjectOptions, Started } from "../../../shared/runs/contract.ts";
import { gatesText, goTo, idOn } from "../../../shared/runs/state.ts";
import { command, refresh, runsNow } from "../../../shared/runs/store.ts";
import { isViewer, machineChip, showFar } from "../../../shared/runs/ui.ts";
import { NO_ANSWER } from "./configuration.ts";
import { short, StartFrom } from "./start-from.ts";
import type { Keyboard } from "./ui.ts";
import { button, errorLine, warnLine, heading, quiet, tilde, stop } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";
import { messageOf } from "../../../shared/ui/text.ts";

const START_MS = 480000;
const HUNT = "hunt"; // the runbook that needs no issue

type StartIssue = Pick<Issue, "key" | "ref" | "title">;

// What the dialog would throw on while drawing is refused; what an older or newer runs.mjs leaves out or adds, and the
// dialog copes with, is taken as it is.
const isText = (x: unknown) => typeof x === "string";
// A runbook that can't be used shows its error and not its stages.
const isRunbook = (r: unknown) => record(r) && [r.name, r.title, r.description, r.error, r.gatesError].every(shown)
  && (!!r.error || Array.isArray(r.stages)) && absentOr(r.folder, isText)
  && (!r.gates || (Array.isArray(r.gates) && r.gates.every((g: unknown) => g !== null)));
const isBranch = (b: unknown) => record(b) && isText(b.ref) && isText(b.name) && shown(b.kind);
const isOptions = (x: unknown): x is ProjectOptions => record(x) && record(x.root) && shown(x.root.problem)
  && Array.isArray(x.missing) && x.missing.every(shown) && Array.isArray(x.runbooks) && x.runbooks.every(isRunbook)
  && (!x.branches || (Array.isArray(x.branches) && x.branches.every(isBranch)))
  && (!x.defaultBase || (record(x.defaultBase) && isText(x.defaultBase.name)));
/** Whether `start` answered what opens the run's space here. */
const isStarted = (x: unknown): x is Required<Pick<Started, "viewer">> => record(x) && isViewer(x.viewer);

/** Goes there, and closes the screen: it covers the space. */
export function goThere(to: NonNullable<ReturnType<typeof goTo>>, dismiss: () => void) {
  run(to.name, to.args);
  dismiss();
}

/** What the dialog gets from the screen. */
type Deps = {
  keyboard: Keyboard;
  project: Project;
  issue: StartIssue | null; // null: a hunt for bugs, on the branch that is picked
  showing: () => boolean; // still the open dialog
  close: (cx: Context) => void;
  setup: (cx: Context) => void; // the project's Setup
  dismiss: () => void; // the run's space is open, or Go to its space: the screen would cover it
};

export class StartWork {
  declare d: Deps;
  declare root: string;
  declare machine: string | null;
  declare name: string;
  declare issue: StartIssue | null;
  declare info: ProjectOptions | null;
  declare runbook: string | null;
  declare looking: boolean;
  declare busy: boolean;
  declare error: string;
  declare from: StartFrom;

  constructor(d: Deps) {
    const { name, root, machine = null } = d.project;
    this.d = d;
    this.root = root;
    this.machine = machine; // null: this computer
    this.name = name; // the project's
    this.issue = d.issue; // { key, ref, title }, or null
    this.info = null; // what `runs.mjs options` said
    this.runbook = null;
    this.looking = false;
    this.busy = false; // a start is going
    this.error = "";
    this.from = new StartFrom({ keyboard: d.keyboard, showing: d.showing, enter: (cx) => this.submit(cx) }); // stays through another runbook and a failed start
  }

  /** Still on the screen: an answer for a dialog that was closed, or opened again, is dropped. */
  shown() { return this.d.showing(); }

  /** Asks what there is to start with. An error already on the screen stays. */
  async load(cx: Context) {
    this.looking = true;
    cx.notify();
    let info: ProjectOptions | null = null, error = "";
    try {
      const got = await command(["options", ...(this.issue ? ["--issue", this.issue.key] : ["--runbook", HUNT]), "--root", this.root], undefined, this.machine);
      if (!isOptions(got)) throw new Error(NO_ANSWER);
      info = got;
    } catch (e) { error = messageOf(e); }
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

  async start(cx: Context) {
    if (!this.ready()) return;
    const { info } = this, { branch, folder } = this.chosen(), base = this.from.base(info);
    this.busy = true;
    if (this.from.open) this.from.close(cx);
    this.error = "";
    cx.notify();
    let started: unknown = null, error = "";
    try {
      // --again: the dialog already says when a run is going, and starting is then the person's choice.
      started = await command(["start", ...(this.issue ? ["--issue", this.issue.key] : []), "--runbook", this.runbook, "--root", info.root.folder, "--branch", branch, "--folder", folder, ...(base ? ["--base", base] : []), ...(info.going ? ["--again"] : []), ...(this.machine ? ["--no-view"] : [])], START_MS, this.machine);
      if (this.machine) await this.open(started);
    } catch (e) { error = messageOf(e); }
    refresh(); // the list of runs
    if (!this.shown()) return;
    // The run's space is open and has the focus: the screen only has to go. Still busy, so nothing starts twice.
    if (started) return this.d.dismiss();
    this.busy = false;
    this.error = error;
    await this.load(cx); // a name taken meanwhile, or a run that stayed
  }

  /** Opens the space of a run that was started on another machine: `start` would open it in that machine's own window. */
  async open(started: unknown) {
    try {
      if (!isStarted(started)) throw new Error("runs.mjs didn't say what opens a viewer");
      // A new space needs the viewer only: its folder is the run's worktree.
      await showFar({ machine: this.machine, worktree: started.viewer.folder }, null, started.viewer);
    } catch (e) { notify({ title: "The run started, but its space couldn't be opened", body: `${messageOf(e)}. Go to its space is on the Dashboard.`, level: "warning" }); }
  }

  /** A key without a modifier. A held Enter is one press: the pick it made never starts. */
  key(e: KeyEvent, cx: Context) {
    if (e.key === "enter") { if (!e.is_held) this.enter(cx); return; }
    const steps: Record<string, number> = { up: -1, down: 1 }, step = steps[e.key];
    if (!step || this.busy || !this.from.usable(this.info)) return;
    if (this.from.open) this.from.move(this.info, step, cx);
    else if (step > 0) this.from.show(this.info, cx);
  }

  /** Enter in the list's filter field. It reaches key() too, before or after this: one of them picks. */
  submit(cx: Context) {
    if (!this.from.open) return;
    this.from.pickAt(this.info, cx);
    this.from.swallow = !this.from.open;
  }

  /** Escape closes the list, else the dialog, unless it is starting. */
  escape(cx: Context) {
    if (this.from.open) this.from.close(cx);
    else if (!this.busy) this.d.close(cx);
  }

  /** The press is over: the next Enter counts again. */
  keyUp() { this.from.swallow = false; }

  /** Enter picks in an open list. Else it does the main button: with a run going that is its space, so Enter never makes a second run. */
  enter(cx: Context) {
    if (this.from.swallow) { this.from.swallow = false; return; }
    if (this.from.open) return this.from.pickAt(this.info, cx);
    if (this.busy) return;
    if (!this.info?.going) return cx.spawn(async (cx) => this.start(cx));
    const to = this.there();
    if (to) goThere(to, () => this.d.dismiss());
  }

  draw(t: Theme) {
    const i = this.info, chosen = this.chosen(), going = i?.going, to = going && !this.busy ? this.there() : null;
    const from = this.from.usable(i) ? this.from.current(i) : null;
    const { machine } = this, gates = gatesText(chosen); // read-only: Configuration switches them, on the run's own machine
    const where = tilde(chosen?.folder ?? "", machine), branch = `${chosen?.branch}${from ? `, from ${short(from.name)}` : ""}`;
    const line = (id: string, el: NativeElement) => el.id(id).flex_none().text_size(12);
    const card = (r: ProjectOptions["runbooks"][number]) => {
      const on = r.name === this.runbook && !r.error;
      return v_flex().id("runbook-" + r.name).flex_none().gap(3).px(12).py(8).rounded(7).border(1).border_color(t.border).bg(on ? t.selected : t.background)
        .when(!r.error, (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => { if (!this.busy) this.runbook = r.name; cx.notify(); }))
        .child(h_flex().gap(8).child(div().flex_1().font_semibold().child(r.title ?? r.name)).when(r.name === i.suggested, (el) => el.child(div().text_size(12).text_color(t.muted).child("suggested"))))
        .child((r.error ? errorLine(t, "Can't be used: " + r.error) : quiet(t, r.description)).text_size(12))
        .when(on, (el) => el.child(div().text_size(12).text_color(t.muted).child(r.stages.join("  →  "))));
    };
    const panel = v_flex().id("start-work").w(520).max_w_full().max_h_full().p(18).gap(12).rounded(10).border(1).border_color(t.border).bg(t.surface)
      .child(v_flex().flex_none().gap(3)
        .child(h_flex().gap(8).items_center().child(div().text_size(15).font_semibold().child(this.issue ? "Start work" : "Hunt for bugs")).when(!!machine, (el) => el.child(machineChip(t, machine))))
        .child(div().truncate().text_size(12).text_color(t.muted).child(this.issue ? `${this.issue.ref} · ${this.issue.title}` : `${this.name} · no issue needed`)))
      .when(!!i, (el) => el
        .child(heading(t, "Runbook").flex_none())
        .child(v_flex().id("runbooks").flex_initial().min_h(0).gap(6).overflow_y_scroll().children(i.runbooks.map(card)))
        .when(this.from.usable(i), (el) => el.children(this.from.draw(t, i, this.busy)))
        .when(!!chosen?.branch, (el) => el.child(line("start-where", quiet(t,
          `${machine ? `Runs on ${machine}. Makes a new space there, in ${where} on branch ${branch}, opens it here too,` : `Makes a new space under the root, in ${where} on branch ${branch},`} and starts Claude there in auto mode. ${machine ? "It goes on when you close Herdr here. " : ""}It commits locally; it never pushes or opens a pull request.`)).min_w(0)))
        .when(!!gates, (el) => el.child(line("start-gates", chosen.gatesError ? errorLine(t, gates) : quiet(t, gates + (machine ? ` The gates are set on ${machine}.` : "")))))
        .when(!!i.root.problem, (el) => el
          .child(line("start-root", errorLine(t, i.root.problem)))
          .child(h_flex().flex_none().child(button("start-setup", "Open Setup", (_e, cx) => this.d.setup(cx), t))))
        .when(!!going, (el) => el.child(line("start-going", warnLine(t, `Run ${going} is already working on this issue. Starting makes a second one.`))))
        .children(i.missing.map((text, k) => line("start-missing-" + k, errorLine(t, text)))))
      .when(this.looking, (el) => el.child(line("start-looking", quiet(t, "Looking up the runbooks and the branch…"))))
      .when(!!this.error, (el) => el.child(line("start-error", errorLine(t, this.error))))
      .child(h_flex().flex_none().gap(8).justify_end()
        .child(button("start-cancel", "Cancel", (_e, cx) => this.d.close(cx), t, { off: this.busy }))
        .child(button("start-go-ahead", this.busy ? "Starting…" : (going ? "Start another" : "Start") + (machine ? ` on ${machine}` : ""), (_e, cx) => cx.spawn(async (cx) => this.start(cx)), t, { primary: !going, off: !this.ready() }))
        .when(!!to, (el) => el.child(button("start-go", "Go to its space", () => goThere(to, () => this.d.dismiss()), t, { primary: true }))));
    // Over everything: a press or a scroll beside the panel ends here, and does nothing.
    return h_flex().id("start-backdrop").absolute().inset_0().p(24).items_center().justify_center().bg("#00000080").cursor_default()
      .on_mouse_down("left", stop).on_mouse_down("right", stop).on_mouse_down("middle", stop).on_scroll_wheel(stop)
      .child(panel);
  }
}
