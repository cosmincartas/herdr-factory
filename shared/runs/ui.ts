// What the views of a run share: buttons, state marks, stage rows and bars, errors and the panel that asks, a run's files, Review, Answer and Stop.

import { div } from "gpui-kit";
import { h_flex, TextView, v_flex } from "gpui-base";
import { checking, exec, notify, openOverlay, panes, props, readTextFile, run, spaces, terminals } from "herdr";
import type { SpaceInfo } from "herdr";
import type { ClickEvent, Color, Context, Element, NativeElement } from "gpui-kit";
import { record } from "./contract.ts";
import type { Run, RunStatus, RunTexts, RunViewer, Stage } from "./contract.ts";
import { bars, currentStage, duration, idOn, machineOf, openSpace, reviewWindow, runOf, viewed } from "./state.ts";
import type { Condition, ShownState } from "./state.ts";
import { command, listTerminals, messageOf, reached, refresh, runsNow, selectStage, setStopError, stopError } from "./store.ts";

/** The colors of `theme()`, by name. */
export type Theme = Record<string, Color>;

const MAX_TEXT = 64 << 10;
const GOING: readonly RunStatus[] = ["running", "needs-you"];
const STOP_MS = 5000; // how long Stop waits for its second press
const TEXTS_RETRY_MS = 10e3; // before a failed read of an older run's texts is tried again

/** The run of the space that is shown, or null. */
export function activeRun(): Run | null {
  const all = spaces(), space = all.find((s) => s.active);
  return space ? runOf(space, runsNow(), all) : null;
}

/** The machine of the space that is shown; null: this computer. */
export const activeMachine = () => spaces().find((s) => s.active)?.machine ?? null;

/** Shows a stage in every view. The current one again: follow the run. */
export const pickStage = (r: Run, s: { id: string }) => selectStage(r.id, s.id === currentStage(r)?.id ? null : s.id);

/** The terminal of a pane that shows `address`: itself, or a viewer of that orchestrator. null when none does. */
export function inPane(address: string): string | null {
  const has = (a: string) => panes().some((p) => p.terminal === a);
  return has(address) ? address : [...viewed(listTerminals())].find(([viewer, lead]) => lead === address && has(viewer))?.[0] ?? null;
}

const opening = new Set<string>(); // the runs whose viewer is being opened

/** Opens a terminal: an orchestrator without a pane gets a viewer again, any other opens over the tab. */
export function openTerminal(address: string) {
  const there = inPane(address);
  if (there) return run("pane.focus", { terminal: there });
  const id = idOn(machineOf(address), terminals().find((t) => t.address === address)?.labels?.["factory.run"]);
  if (!id) return run("terminal.peek", { terminal: address });
  if (opening.has(id)) return;
  opening.add(id);
  const r = runsNow()?.find((x) => x.id === id), space = r && openSpace(r, spaces());
  (r?.machine ? showFar(r, space) : command(["show", id, ...(space ? ["--space", space.id] : [])]))
    // Never the peek here: its Keep button gives the orchestrator a pane that a close ends.
    .catch((e) => notify({ title: "Couldn't open the orchestrator", body: messageOf(e), level: "warning" }))
    .finally(() => opening.delete(id));
}

export const isViewer = (x: unknown): x is RunViewer =>
  record(x) && typeof x.folder === "string" && Array.isArray(x.argv) && x.argv.every((a) => typeof a === "string");

/** A listed run, whose viewer can be asked for; or a run just started there, with the viewer that `start` answered. */
type FarViewing =
  | [r: Run, space: SpaceInfo | null | undefined, viewer?: null] // on its own: a literal member lets `viewer == null` tell what `r` is
  | [r: Run, space: SpaceInfo | null | undefined, viewer: RunViewer | null]
  | [r: { machine: string; worktree: string }, space: SpaceInfo | null | undefined, viewer: RunViewer];

/** Opens a viewer of a run on its machine, in its space or a new one there: `show` would open it in that machine's own window. */
export async function showFar(...args: FarViewing): Promise<void> {
  const [r, space, viewer] = args;
  const got: unknown = viewer == null ? await command(["viewer", r.id]) : viewer;
  if (!isViewer(got)) throw new Error("runs.mjs didn't say what opens a viewer");
  const { folder, argv } = got;
  if (space) run("tab.new", { space: space.id, name: "Factory", folder, argv });
  else run("space.new", { folder, machine: r.machine, argv });
}

/** For on_mouse_down: a press on a control doesn't also press what is behind it. */
export const hold = (_e: unknown, cx: Context) => cx.stop_propagation();

export function button(id: string, text: string, onClick: (e: ClickEvent, cx: Context) => void, t: Theme, primary = false): NativeElement {
  return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12).cursor_pointer()
    .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))).on_mouse_down("left", hold).on_click(onClick).child(text);
}

// One meaning per colour, and a shape of its own per state: colour is never all that tells one.
const MARKS: Record<string, string> = { needs: "!", blocked: "!", failed: "✕", error: "✕", stopped: "–", working: "●", done: "✓" };
const color = (t: Theme, kind: string): Color => {
  const by: Record<string, Color> = { working: t.working, needs: t.blocked, blocked: t.blocked, error: t.blocked, failed: t.blocked, done: t.done };
  return by[kind] ?? t.muted;
};
const pulse = (el: NativeElement) => el.loop("opacity", { from: 0.8, to: 1, period: 1400 });

/** What waits for the person, and nothing else, is filled in `blocked`, written in `background`. */
export const filled = <E extends Element>(el: E, t: Theme): E => el.bg(t.blocked).text_color(t.background);

/** The box that says a run's state: the one coloured panel of a page when it waits for the person. */
export const stateBox = (el: NativeElement, t: Theme, needs: boolean): NativeElement => {
  const box = el.rounded(7).border(1).border_color(needs ? t.blocked : t.border);
  return needs ? filled(box, t) : box.bg(t.surface);
};

/** The mark of a run's, agent's or stage's state. */
export function mark(t: Theme, kind: string): NativeElement {
  const m = h_flex().flex_none().w(14).h(14).items_center().justify_center().text_size(12).line_height("14px").child(MARKS[kind] ?? "○");
  if (kind === "needs" || kind === "blocked") return filled(m, t).rounded(4).font_bold();
  m.text_color(color(t, kind));
  return kind === "working" ? pulse(m) : m;
}

/** A stage's bar, hollow while nobody has worked on it. Failed or stopped: its mark, in the same slot; `wide`: at its start. */
export function stageBar(t: Theme, state: ShownState, wide = false): NativeElement {
  const slot = h_flex().w_full().h(4).items_center().when(!wide, (el) => el.justify_center());
  if (state === "failed" || state === "stopped") return slot.text_size(12).line_height("12px").text_color(color(t, state)).child(MARKS[state]);
  return state === "waiting" || state === "skipped" ? slot.rounded(2).border(1).border_color(t.muted) : slot.rounded(2).bg(color(t, state));
}

const flagged = (t: Theme, sign: string, ink: Color, text: string, clip?: boolean) => h_flex().min_w(0).gap(6).items_start()
  .child(div().flex_none().text_color(ink).child(sign))
  .child(div().flex_1().min_w(0).when(!!clip, (el) => el.truncate()).text_color(t.foreground).child(text));
/** What went wrong: only the ✕ is coloured. */
export const errorLine = (t: Theme, text: string, clip?: boolean) => flagged(t, "✕", t.blocked, text, clip);
/** What the person should know, and isn't a failure. */
export const warnLine = (t: Theme, text: string) => flagged(t, "!", t.foreground, text);

export const heading = (t: Theme, text: string) => div().text_size(15).font_semibold().text_color(t.muted).child(text);

/** A run's state in its own words. A failed one's reason alone doesn't say that it failed. */
export const stateText = (c: { kind: string; text: string }): string => (c.kind === "failed" && c.text.toLowerCase() !== "failed" ? "failed · " + c.text : c.text);

/** The stages as their bars show them: one that nobody works on any more takes the run's state. */
export const stagesNow = (r: Run, kind?: Condition["kind"]) => bars(r, kind).map((b, i) => ({ ...r.stages[i], state: b.state }));

// What a row says besides its text, for a state that the person shouldn't read off the mark alone.
const ROW_WORDS: Partial<Record<ShownState, string>> = { needs: "asks you", failed: "failed", stopped: "stopped", skipped: "skipped" };

/**
 * A stage: its name and time, and under them its text in full, which wraps. `ended`: when the run ended, for a stage it
 * left unfinished. `said`: what the view says already, which the row doesn't say again.
 */
export function stageRow(t: Theme, r: Run, s: Omit<Stage, "state"> & { state: ShownState }, ended: number | null, said: string | null = null): NativeElement {
  const time = s.started && (s.ended ?? ended ?? Date.now()) - s.started;
  const text = [ROW_WORDS[s.state], s.text !== said && s.text].filter(Boolean).join(" · ");
  // The mark is 14 px high: 3 px down, it is level with the first line.
  return v_flex().id("stage-" + r.id + s.id).gap(1).text_size(13).line_height("20px")
    .child(h_flex().gap(8).items_start()
      .child(mark(t, s.state).mt(3))
      .child(div().flex_1().min_w(0).text_color(s.state === "waiting" ? t.muted : t.foreground).when(s.state === "working", (el) => el.font_semibold()).child(s.id))
      .when(!!time, (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(duration(time || 0)))))
    .when(!!text, (el) => el.child(div().min_w(0).pl(22).text_color(t.muted).child(text)));
}

/** Only web addresses: an issue's text can name any other handler of the desktop. */
export const isWeb = (url: string | null | undefined): url is string => /^https?:\/\//i.test(url ?? "");
export function browse(url: string | null | undefined): void { if (isWeb(url)) exec("xdg-open", [url]).catch(() => exec("open", [url]).catch(() => {})); }

/** Text that agents or other people wrote. */
export const markdown = (id: string, text: string) => TextView.markdown(id, text).raw_html(false).selectable(true).on_link_click((url) => browse(url));

/** A text file of a run's folder, on the run's machine; "" when it isn't there. */
export async function readRunFile(r: { dir: string; machine?: string | null }, name: string): Promise<string> {
  const text = await readTextFile(`${r.dir}/${name}`, { on: r.machine }).catch(() => `Couldn't read \`${r.dir}/${name}\`.`);
  return (text ?? "").slice(0, MAX_TEXT);
}

/** Opens the terminal that waits for the person, `c` the run's condition; null when none does. */
export const answerButton = (t: Theme, c: Condition) => c.kind === "needs" && c.terminal
  ? button("answer", "Answer", () => openTerminal(c.terminal!), t, true).tooltip("Open the terminal that waits for you") : null;

/** Opens the review window of a run that waits at an approval gate; null for any other. Views show it in place of Answer. */
export const reviewButton = (t: Theme, r: Run, c: Condition) => c.review
  ? button("review", "Review", () => openOverlay(reviewWindow(r.id, props()?.overlay)), t, true).tooltip("Read it, then approve or comment") : null;

// Its textHash is checked where it is used: only one that equals the list's entry is kept.
const isTexts = (x: unknown): x is RunTexts => record(x) && record(x.texts) && Object.values(x.texts).every((v) => typeof v === "string");

/**
 * An older run that is still going comes in the list with each stage's text cut, and a `textHash` of the whole ones.
 * This reads them on the run's machine, once that is reached, and keeps what it read only when it has the hash of the latest entry, whatever the order of the answers.
 * A read that failed or didn't fit is tried again after a while by its own timer: that works in every view, whether or
 * not it calls load again. The timer ends with its view (its cx throws then) and stops being set once nothing is left to read.
 */
export class FullTexts {
  // got: the helper's { texts, textHash }; busy: the hashes with a read on its way or waiting out the delay; last: the entry given last
  id: string | null; got: RunTexts | null; latest: string | null; busy: Set<string>; last: Run | null;
  constructor() { this.id = null; this.got = null; this.latest = null; this.busy = new Set(); this.last = null; }

  load(r: Run, cx: Context): void {
    this.last = r; // what the timer reads again for, also when r is no longer short
    if (!r.short || !r.textHash || checking()) return;
    if (this.id !== r.id) Object.assign(this, { id: r.id, got: null, busy: new Set() });
    const key = this.latest = r.textHash;
    if (this.got?.textHash === key || this.busy.has(key)) return;
    this.busy.add(key);
    cx.spawn(async (cx) => {
      const read = reached(machineOf(r.id)) ? await command(["texts", r.id]).catch(() => null) : null;
      const got = isTexts(read) ? read : null;
      if (this.id !== r.id) return; // another run is shown now
      if (got?.textHash === this.latest) { this.got = got; this.busy.delete(key); }
      else cx.timer.after(TEXTS_RETRY_MS, (cx) => { if (this.id === r.id) { this.busy.delete(key); this.load(this.last!, cx); } }); // failed, or not the latest
      cx.notify();
    });
  }

  /** `r` with the whole texts, when they are the ones of its hash. */
  apply(r: Run): Run {
    const got = this.got;
    if (!r.short || this.id !== r.id || !got || got.textHash !== r.textHash) return r;
    return { ...r, stages: r.stages.map((s) => ({ ...s, text: Object.hasOwn(got.texts, s.id) ? got.texts[s.id] : s.text })) };
  }
}

/** The name of a machine that isn't this computer, in small print beside what is there. */
export const machineChip = (t: Theme, machine: string) => div().flex_none().px(5).rounded(4).border(1).border_color(t.border).text_size(12).text_color(t.muted).child(machine);

/** Stop, which takes two presses. */
export class Stopper {
  asked: string | null;
  constructor() { this.asked = null; } // the run whose Stop was pressed once

  /** Why a run couldn't be stopped, or "": only while it still offers Stop. */
  error(r: Run | null | undefined): string { return r && GOING.includes(r.status) && r.away === undefined ? stopError(r.id) : ""; }

  button(r: Run, t: Theme): NativeElement {
    return button("stop", this.asked === r.id ? "Press again to end its agents" : "Stop", (_e, cx) => this.press(r, cx), t);
  }

  press(r: Run, cx: Context): void {
    if (this.asked !== r.id) {
      const asked = this.asked = r.id;
      // One forgotten press mustn't make the next one, much later, end the run.
      cx.timer.after(STOP_MS, (cx) => { if (this.asked === asked) { this.asked = null; cx.notify(); } });
      return cx.notify();
    }
    this.asked = null;
    setStopError(r.id, "");
    cx.notify();
    cx.spawn(async (cx) => {
      try { await command(["stop", r.id]); } catch (e) { setStopError(r.id, messageOf(e)); }
      refresh();
      cx.notify();
    });
  }
}
