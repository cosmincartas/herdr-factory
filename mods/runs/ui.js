// What the views of a run share: buttons, dots, stage rows, a run's files and Stop.

import { div } from "gpui-kit";
import { h_flex, TextView } from "gpui-base";
import { exec, readTextFile } from "herdr";
import { duration } from "./run-state.js";
import { command, refresh } from "./run-store.js";

const MAX_TEXT = 64 << 10;

/** For on_mouse_down: a press on a control doesn't also drag its window. */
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

/** Stop, which takes two presses. */
export class Stopper {
  constructor() { this.asked = null; this.error = ""; } // asked: the run whose Stop was pressed once

  button(r, t) {
    return button("stop", this.asked === r.id ? "Press again to end its agents" : "Stop", (_e, cx) => this.press(r, cx), t);
  }

  press(r, cx) {
    if (this.asked !== r.id) { this.asked = r.id; return cx.notify(); }
    this.asked = null;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try { await command(["stop", r.id]); } catch (e) { this.error = e.message; }
      refresh();
      cx.notify();
    });
  }
}
