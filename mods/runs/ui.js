// What the views of a run share: buttons, dots, stage rows, a run's files, answers and Stop.

import { div } from "gpui-kit";
import { h_flex, TextView } from "gpui-base";
import { exec, notify, panes, readTextFile, run, spaces, terminals } from "herdr";
import { currentStage, duration, openSpace, orchestratorOf, runOf, viewed } from "./run-state.js";
import { answer, answerOf, command, refresh, runsNow, selectStage } from "./run-store.js";

const MAX_TEXT = 64 << 10;
const STOP_MS = 5000; // how long Stop waits for its second press

/** The run of the space that is shown, or null. */
export function activeRun() {
  const all = spaces(), space = all.find((s) => s.active);
  return space ? runOf(space, runsNow(), all) : null;
}

/** Shows a stage in every view. The current one again: follow the run. */
export const pickStage = (r, s) => selectStage(r.id, s.id === currentStage(r)?.id ? null : s.id);

/** The terminal of a pane that shows `address`: itself, or a viewer of that orchestrator. null when none does. */
export function inPane(address) {
  const has = (a) => panes().some((p) => p.terminal === a);
  return has(address) ? address : [...viewed(terminals())].find(([viewer, lead]) => lead === address && has(viewer))?.[0] ?? null;
}

const opening = new Set(); // the runs whose viewer is being opened

/** Opens a terminal: an orchestrator without a pane gets a viewer again, any other opens over the tab. */
export function openTerminal(address) {
  const there = inPane(address);
  if (there) return run("pane.focus", { terminal: there });
  const id = terminals().find((t) => t.address === address)?.labels?.["factory.run"];
  if (!id) return run("terminal.peek", { terminal: address });
  if (opening.has(id)) return;
  opening.add(id);
  const r = runsNow()?.find((x) => x.id === id), space = r && openSpace(r, spaces());
  command(["show", id, ...(space ? ["--space", space.id] : [])])
    // Never the peek here: its Keep button gives the orchestrator a pane that a close ends.
    .catch((e) => notify({ title: "Couldn't open the orchestrator", body: e.message, level: "warning" }))
    .finally(() => opening.delete(id));
}

/** For on_mouse_down: a press on a control doesn't also press what is behind it. */
export const hold = (_e, cx) => cx.stop_propagation();

export function button(id, text, onClick, t, primary = false) {
  return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12).cursor_pointer()
    .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))).on_mouse_down("left", hold).on_click(onClick).child(text);
}

export const color = (t, kind) =>
  ({ working: t.working, needs: t.blocked, blocked: t.blocked, error: t.blocked, failed: t.blocked, done: t.done })[kind] ?? t.muted;

export function dot(t, kind) {
  const d = div().flex_none().w(8).h(8).rounded(4).bg(color(t, kind));
  return kind === "working" ? d.loop("opacity", { from: 0.35, to: 1, period: 1400 }) : d;
}

export const heading = (t, text) => div().text_size(11.5).font_semibold().text_color(t.muted).child(text);

/** `ended`: when the run ended, for a stage it left unfinished. `clip`: one line, for a narrow view. */
export function stageRow(t, r, s, ended, clip = false) {
  const mark = { done: "✓", failed: "✕", skipped: "–", working: "●" }[s.state] ?? "○";
  const ink = s.state === "waiting" || s.state === "skipped" ? t.dim : color(t, s.state);
  const time = s.started && (s.ended ?? ended ?? Date.now()) - s.started;
  const m = div().flex_none().w(14).text_color(ink).child(mark);
  return h_flex().id("stage-" + r.id + s.id).gap(8).items_start().text_size(12.5)
    .child(s.state === "working" && !ended ? m.loop("opacity", { from: 0.35, to: 1, period: 1400 }) : m)
    .child(div().flex_none().w(84).text_color(s.state === "waiting" ? t.dim : t.foreground).when(s.state === "working", (el) => el.font_semibold()).child(s.id))
    .child(div().flex_1().min_w(0).when(clip, (el) => el.truncate()).text_color(t.muted).child(s.text ?? (s.state === "skipped" ? "skipped" : "")))
    .when(!!time, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(duration(time))));
}

/** Only web addresses: an issue's text can name any other handler of the desktop. */
export const isWeb = (url) => /^https?:\/\//i.test(url ?? "");
export function browse(url) { if (isWeb(url)) exec("xdg-open", [url]).catch(() => exec("open", [url]).catch(() => {})); }

/** Text that agents or other people wrote. */
export const markdown = (id, text) => TextView.markdown(id, text).raw_html(false).selectable(true).on_link_click((url) => browse(url));

/** A text file of a run's folder, "" when it isn't there. */
export async function readRunFile(r, name) {
  const text = await readTextFile(`${r.dir}/${name}`).catch(() => `Couldn't read \`${r.dir}/${name}\`.`);
  return (text ?? "").slice(0, MAX_TEXT);
}

/** What happened to the answer the person pressed: { text, failed }, or null. */
export function answerNote(r) {
  const a = answerOf(r);
  if (a?.error) return { text: a.error, failed: true };
  return a?.sending ? { text: `Sending "${r.options[a.option]}"… It waits while someone types in that terminal.`, failed: false } : null;
}

/** An answer is typed only for an orchestrator that is "idle". A "done" one becomes that once its terminal was seen: show it. */
function choose(r, option, c) {
  if (answerOf(r)?.sending) return;
  if (c.terminal && orchestratorOf(r, terminals())?.status === "done") openTerminal(c.terminal);
  answer(r, option);
}

/**
 * The buttons for a run that waits for the person, `c` its condition: one per option of the question,
 * and the terminal to answer in. `clip`: one line, each cut to fit.
 */
export function replies(t, r, c, clip = false) {
  const options = r.answered || answerOf(r)?.sending ? [] : r.options ?? [], first = !r.options?.length;
  const buttons = options.map((text, i) => {
    const b = button("option-" + i, text, () => choose(r, i, c), t, true);
    return clip ? b.flex_initial().min_w(0).max_w(180).truncate().tooltip(text) : b.max_w_full();
  });
  if (c.terminal) buttons.push(button("answer", first ? "Answer" : "Terminal", () => openTerminal(c.terminal), t, first).tooltip("Open the terminal that waits for you"));
  return buttons;
}

/** Stop, which takes two presses. */
export class Stopper {
  constructor() { this.asked = null; this.failed = null; } // asked: the run whose Stop was pressed once; failed: { id, text }

  /** Why a run couldn't be stopped, or "". */
  error(r) { return r && this.failed?.id === r.id ? this.failed.text : ""; }

  button(r, t) {
    return button("stop", this.asked === r.id ? "Press again to end its agents" : "Stop", (_e, cx) => this.press(r, cx), t);
  }

  press(r, cx) {
    if (this.asked !== r.id) {
      const asked = this.asked = r.id;
      // One forgotten press mustn't make the next one, much later, end the run.
      cx.timer.after(STOP_MS, (cx) => { if (this.asked === asked) { this.asked = null; cx.notify(); } });
      return cx.notify();
    }
    this.asked = null;
    this.failed = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await command(["stop", r.id]); } catch (e) { this.failed = { id: r.id, text: e.message }; }
      refresh();
      cx.notify();
    });
  }
}
