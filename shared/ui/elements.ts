// Buttons, lines of text and small things the views of several mods draw.

import { div } from "gpui-kit";
import type { ClickEvent, Color, Context, NativeElement } from "gpui-kit";
import { h_flex, Input, TextView } from "gpui-base";
import type { InputState } from "gpui-base";
import { exec, home } from "herdr";
import { isWeb } from "./text.ts";

/** The colors of `theme()`, by name: Herdr's types say only that they are strings. */
export type Theme = Record<string, Color>;

/** No colour, for a border or a background that is only sometimes there. */
export const CLEAR = "#00000000";

/** For on_mouse_down: a press on a control isn't a press on what is behind it. */
export const stop = (_e: unknown, cx: Context) => cx.stop_propagation();

type Click = (e: ClickEvent, cx: Context) => unknown;
/**
 * `primary`: the main action. `off`: disabled, faded and without a click. `large`: the higher, bordered button of a
 * conversation. `passPress`: the press goes on to what is behind, which can take the keyboard from a text field with it.
 */
export type Look = { primary?: boolean; off?: boolean; large?: boolean; passPress?: boolean };

export function button(id: string, text: string, onClick: Click, t: Theme, { primary = false, off = false, large = false, passPress = false }: Look = {}): NativeElement {
  const shape = large
    ? h_flex().id(id).h(34).px(14).items_center().rounded(8).text_size(12.5).font_medium().border_1().border_color(primary ? t.solid : t.input)
    : div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12);
  return shape.bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .when(off, (el) => el.opacity(0.5))
    .when(!off, (el) => el.cursor_pointer().hover((s) => (primary || large ? s.opacity(0.88) : s.bg(t.hover))).on_click(onClick))
    .when(off && !large, (el) => el.on_click(() => {})) // the large one has no click at all then
    .when(!passPress, (el) => el.on_mouse_down("left", stop))
    .child(text);
}

/** A button that shows whether it is chosen. */
export const choice = (id: string, text: string, on: boolean, onClick: Click, t: Theme, look?: Look) =>
  button(id, text, onClick, t, look).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted);

/** A small filled label beside a name. */
export const badge = (t: Theme, text: string, color: Color = t.muted) => div().flex_none().px(7).py(1).rounded(8).bg(t.raised).text_size(11).text_color(color).child(text);

const flagged = (t: Theme, sign: string, ink: Color, text: string, clip?: boolean) => h_flex().min_w(0).gap(6).items_start()
  .child(div().flex_none().text_color(ink).child(sign))
  .child(div().flex_1().min_w(0).when(!!clip, (el) => el.truncate()).text_color(t.foreground).child(text));
/** What went wrong: only the ✕ is coloured. */
export const errorLine = (t: Theme, text: string, clip?: boolean) => flagged(t, "✕", t.blocked, text, clip);
/** What the person should know, and isn't a failure. */
export const warnLine = (t: Theme, text: string) => flagged(t, "!", t.foreground, text);

/** An error without a sign, all of it red. */
export const errorText = (t: Theme, text: string) => div().text_color(t.blocked).child(text);

/** A line beside what matters, such as "Loading…". */
export const quiet = (t: Theme, text: string) => div().text_color(t.muted).child(text);

/** `small`: for one of several lists in a small window; `on`: the one of them that has the keys. */
export const heading = (t: Theme, text: string, { small = false, on = false } = {}) => div().text_size(small ? 11.5 : 15).font_semibold()
  .text_color(on ? t.accent : t.muted).when(small, (el) => el.flex_none()).child(text);

/** A one-line text field. */
export const textField = (t: Theme, state: InputState, focused?: boolean) =>
  Input.new(state).w_full().h(30).px(8).items_center().rounded(6).border(1).border_color(focused ? t.accent : t.input).bg(t.background).text_color(t.foreground);

/** `color` thinned to `part` of itself (0 to 1), to go behind something; null for one that isn't plain hex. */
export const wash = (color: Color, part: number): Color | null =>
  (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + Math.round(part * 255).toString(16).padStart(2, "0") as Color : null); // + loses the type

/** A folder of this computer with ~ for the home folder; one of another machine in full. */
export const tilde = (path: string, machine: string | null = null) =>
  (machine || (path !== home() && !path.startsWith(home() + "/")) ? path : "~" + path.slice(home().length));

/** Opens a web address in the browser; any other is not opened. → whether it opened. */
export async function browse(url: string | null | undefined): Promise<boolean> {
  if (!isWeb(url)) return false;
  const r = await exec("xdg-open", [url]).catch(() => exec("open", [url])).catch(() => null); // open: macOS
  return r?.code === 0;
}

/** Text that agents or other people wrote: no raw HTML, and a link only goes to `open`, which by default opens web pages. */
export const markdown = (id: string, text: string, open: (url: string, cx: Context) => unknown = browse) =>
  TextView.markdown(id, text).raw_html(false).selectable(true).on_link_click((url, cx) => { open(url, cx); });
