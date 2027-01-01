// What the parts of the panel share and no one of them owns: small helpers, the pieces they draw and the input that
// says it has the keyboard.
import { div, svg } from "gpui-kit";
import type { Color, Context, NativeElement } from "gpui-kit";
import { h_flex, Input, InputState } from "gpui-base";
import type { InputEvent } from "gpui-base";
import type { Match, Range } from "../logic/search.ts";

/** The colors of `theme()`, by name: Herdr's types say only that they are strings. */
export type Theme = Record<string, Color>;
/** The folder the panel shows. Only main.ts changes it (setRoot); gen goes up with every change. */
export type Place = { root: string | null; on: string | null; gen: number };
/** The input with the keyboard. */
export type InputName = "find" | "search" | "include" | "exclude" | "edit";
/** main.ts's openFile. */
export type Open = (rel: string, focus: boolean, cx: Context, at?: Match) => void;

export const ICON = (name: string) => `mods/herdr-explorer/${name}.svg`;
export const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const placeKey = (root: string, on: string | null) => JSON.stringify([root, on]);
export const message = (e: any) => String(e?.message ?? e);  // whatever was thrown
export const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));
/** A theme color at some opacity (theme colors are #rrggbb). */
export const alpha = (c: Color, a: number) => (/^#[0-9a-f]{6}$/i.test(c) ? c + Math.round(a * 255).toString(16).padStart(2, "0") as Color : c);  // + loses the type
export const CLEAR = "#00000000";
/** Tree and Find files rows are this tall: how `gw` knows which rows are on screen. */
export const ROW_H = 24;
/** The absolute path of folder `rel` under `root` ("" is the root itself), without a doubled slash. */
export const folderAt = (root: string, rel: string) => (!rel ? root : root === "/" ? `/${rel}` : `${root}/${rel}`);

/** An input that says in `keyboard.typing` when it has the keyboard. */
export function textInput(keyboard: { typing: InputName | null }, name: InputName, placeholder: string,
  onChange: (cx: Context) => void, onSubmit: (e: InputEvent, cx: Context) => void) {
  const input = InputState.new({ placeholder });
  input.on("focus", (_e, cx) => { keyboard.typing = name; cx.notify(); });
  input.on("blur", (_e, cx) => { if (keyboard.typing === name) keyboard.typing = null; cx.notify(); });
  input.on("change", (_e, cx) => { onChange(cx); cx.notify(); });
  input.on("submit", (e, cx) => { onSubmit(e, cx); cx.notify(); });
  return input;
}

/** Text with some ranges highlighted, as a row of runs. */
export function spans(text: string, ranges: Range[], t: Theme, color: Color) {
  const out: NativeElement[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s > at) out.push(div().flex_none().child(text.slice(at, s)));
    if (e > s) out.push(div().flex_none().text_color(t.foreground).bg(alpha(t.ansi3, 0.3)).rounded(2).child(text.slice(s, e)));
    at = Math.max(at, e);
  }
  if (at < text.length) out.push(div().flex_none().child(text.slice(at)));
  return h_flex().min_w(0).overflow_hidden().text_color(color).children(out);
}

/** A ghost icon button: the toolbar's, and the filters toggle. */
export function iconButton(id: string, icon: string, about: string, fn: (cx: Context) => void, t: Theme, disabled = false) {
  return h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(6).text_color(t.muted)
    .tooltip(about)
    .when(disabled, el => el.opacity(0.5))
    .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { fn(cx); cx.notify(); }))
    .child(svg(ICON(icon)).size(12));
}

/** An input with its icon and what sits inside the field; `focused`: it has the keyboard. */
export function field(input: InputState, focused: boolean, icon: string | null, t: Theme, extra: NativeElement[] | null, height = 32) {
  return h_flex().h(height).flex_none().px(8).gap(4).items_center().rounded(6).border_1()
    .border_color(focused ? t.dim : t.border).bg(alpha(t.input, 0.5))
    .when(Boolean(icon), el => el.child(svg(ICON(icon)).size(14).flex_none().text_color(t.muted)))
    .child(Input.new(input).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
    .when(Boolean(extra), el => el.children(extra));
}

export function clearButton(id: string, about: string, fn: (cx: Context) => void, t: Theme) {
  return h_flex().id(id).flex_none().p(2).rounded(4).cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground))
    .tooltip(about).on_click((_e, cx) => { fn(cx); cx.notify(); }).child(svg(ICON("x")).size(12));
}

export function spinner(t: Theme) {
  return svg(ICON("loader-circle")).size(12).flex_none().text_color(t.muted);
}

/** At least a row tall, so a one-line note above rows shifts them by exactly ROW_H (see visibleRange in list.ts). */
export function note(text: string, t: Theme, color?: Color | null) {
  return div().flex_none().min_h(ROW_H).px(8).py(4).text_size(12).text_color(color ?? t.muted).child(text);
}
