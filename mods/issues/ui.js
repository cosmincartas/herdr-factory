// Buttons and small pieces the parts of the New space dialog share.

import { div } from "gpui-kit";
import { home } from "herdr";

/** For on_mouse_down: a press on a control isn't a press on what is behind it. */
export const stop = (_e, cx) => cx.stop_propagation();

/** `look`: "on" for a chosen one, "primary" for the main action. */
export function button(id, label, onClick, t, look = "") {
  const primary = look === "primary";
  return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12).cursor_pointer()
    .bg(primary ? t.solid : look === "on" ? t.selected : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))).on_mouse_down("left", stop).on_click(onClick).child(label);
}

export const heading = (t, text, on = false) => div().flex_none().text_size(11.5).font_semibold().text_color(on ? t.accent : t.muted).child(text);

/** A folder of this computer with ~ for the home folder. */
export const tilde = (path) => (path === home() || path.startsWith(home() + "/") ? "~" + path.slice(home().length) : path);
