// What the parts of the pane share and none owns: the conversation's text and fonts, the small pieces drawn in more
// than one part, and the Copy mark (Copied), of which main.ts makes one.

import { div } from "gpui-kit";
import type { ClickEvent, Color, Context } from "gpui-kit";
import { h_flex, TextView } from "gpui-base";
import type { TextViewElement } from "gpui-base";
import { home, settings, shared } from "herdr";
import { fence, diffRanges } from "../logic/segments.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
// Sizes the header's Aa chip goes through, for Claude's replies and your messages
// (shared by every ACP pane). Interface text keeps its own sizes, 12 at least.
export const PROSE_SIZES = [14, 15, 16, 18];
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Which Copy button says "✓ Copied": one at a time, for 1.5 s. The turn footers and the code blocks share it. */
export class Copied {
  declare uid?: string | number | null;

  copy(uid: string | number, text: string, cx: Context) {
    cx.write_to_clipboard(text);
    this.uid = uid;
    cx.notify();
    cx.timer.after(1500, (cx) => { if (this.uid === uid) { this.uid = null; cx.notify(); } });
  }

  is(uid: string | number) { return this.uid === uid; }
}

export function md(id: string, text: string) {
  return TextView.markdown(id, text).selectable(true);
}

export const monoFont = () => (settings().font_family as string | undefined) ?? "monospace";

// The conversation's text: its size (the Aa chip), line height, and a column of
// about 100 characters.
export function prose() {
  const s = shared("acp-view.prose") as number;
  const size = PROSE_SIZES.includes(s) ? s : 15;
  return { size, line: Math.round(size * 1.6), width: size * 48 };
}

// Code and output as Markdown. TextView draws code in a font of its own choice
// (DejaVu Sans Mono on Linux), so fonts/ has that one for computers without it.
export function mono(id: string, text: string, view = md(id, text)) {
  return div().w_full().min_w(0).text_size(12.5).line_height("19px").child(view);
}

// A diff, with its added and removed lines tinted.
export function diffText(id: string, src: string, t: Theme) {
  const text = fence("diff", src);
  const ranges = diffRanges(text);
  const of = (sign: string) => ranges.filter((r) => r.sign === sign);
  return mono(id, text, tinted(tinted(md(id, text), of("+"), t.ansi2), of("-"), t.ansi1));
}

// A theme color thinned out to go behind text, or null for one that isn't plain hex.
export const wash = (color: Color): Color | null => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? `${color}33` : null);

// A Markdown view with a color behind ranges of its source.
export function tinted(view: TextViewElement, ranges: { start: number; end: number }[], color: Color) {
  const bg = wash(color);
  if (bg) for (const r of ranges) view = view.highlight_range(r.start, r.end, bg);
  return view;
}

// `color` makes a chip stand out (the mode chip in Bypass, say).
export function chip(id: string, text: string, t: Theme, onClick: (e: ClickEvent, cx: Context) => void, tip?: string, color?: Color) {
  return h_flex().id(`chip-${id}`).h(22).px(8).items_center().rounded(5).border_1().border_color(color ?? t.border).bg(t.raised)
    .text_size(12).text_color(color ?? t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground).bg(t.hover))
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .on_click(onClick).child(text);
}

// A thin bar filled to `part` (0 to 1).
export function meter(width: number, part: number, color: Color, t: Theme) {
  return div().flex_shrink_0().w(width).h(4).rounded(2).bg(t.border).overflow_hidden()
    .child(div().h(4).rounded(2).bg(color).w(Math.round(width * Math.min(1, Math.max(0, part)))));
}

export function button(id: string, text: string, t: Theme, primary: boolean, onClick: (e: ClickEvent, cx: Context) => void, disabled = false) {
  return h_flex().id(`btn-${id}`).h(34).px(14).items_center().rounded(8).text_size(12.5).font_medium()
    .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .border_1().border_color(primary ? t.solid : t.input)
    .when(disabled, (el) => el.opacity(0.5))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick))
    .child(text);
}

// A warning below the header, in full.
export const band = (id: string, text: string, t: Theme) => div().id(id).flex_shrink_0().px(12).py(4).bg(t.raised).border_b_1().border_color(t.border).text_size(12).text_color(t.blocked).child(text);

export function fmtK(n: number) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

export function shortPath(p: string, cwd: string) {
  if (cwd && p?.startsWith(cwd + "/")) return p.slice(cwd.length + 1);
  if (p?.startsWith(home())) return "~" + p.slice(home().length);
  return p ?? "";
}
