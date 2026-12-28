// Small pieces of the Factory screen: buttons, a project's square, a text field and the list of
// folders that Change… offers.

import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { home } from "herdr";
import { fillOf } from "./projects.js";
import { errorLine } from "./run-ui.js";

/** For on_mouse_down: a press on a control isn't a press on what is behind it. */
export const stop = (_e, cx) => cx.stop_propagation();

/** A folder of this computer with ~ for the home folder. */
export const tilde = (path) => (path === home() || path.startsWith(home() + "/") ? "~" + path.slice(home().length) : path);

/** `off`: disabled; it is drawn faded and does nothing. */
export function button(t, id, label, onClick, primary = false, off = false) {
  return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12)
    .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .when(!off, (el) => el.cursor_pointer().hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))))
    .when(off, (el) => el.opacity(0.45))
    .on_mouse_down("left", stop).on_click(off ? () => {} : onClick).child(label);
}

/** A button that shows whether it is chosen. */
export const choice = (t, id, label, on, onClick) => button(t, id, label, onClick).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted);

/** A colored square with the project's first letter. */
export const square = (project) => h_flex().size(18).flex_none().rounded(5).bg(fillOf(project)).items_center().justify_center()
  .text_size(12).font_bold().text_color("#ffffff").child([...project.name][0].toUpperCase());

export const field = (t, id, state, on) => div().id(id).flex_1().min_w(0).on_mouse_down("left", stop)
  .child(Input.new(state).w_full().h(30).px(8).items_center().rounded(6).border(1).border_color(on ? t.accent : t.input).bg(t.background).text_color(t.foreground));

/** The repositories of the open spaces, then Choose folder…. `busy`: one is being looked at; `error`: why the last one was refused. */
export function choiceList(t, { title, repos, busy, error, onPick, onFolder, onCancel }) {
  const row = (id, label, about, onClick) => h_flex().id(id).flex_none().gap(8).px(10).py(6).rounded(6).items_center().cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(onClick)
    .child(div().flex_none().child(label)).child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(about));
  return v_flex().id("choices").flex_none().gap(2).p(8).rounded(8).border(1).border_color(t.border).bg(t.surface)
    .child(h_flex().flex_none().px(10).pb(4).items_center().justify_between()
      .child(div().text_size(15).font_semibold().child(title)).child(button(t, "choices-cancel", "Cancel", onCancel)))
    .children(repos.map((r) => row(`choice-${r.folder}`, r.name, tilde(r.folder), (_e, cx) => onPick(r, cx))))
    .child(row("choose-folder", "Choose folder…", "", (_e, cx) => onFolder(cx)))
    .when(busy, (el) => el.child(div().px(10).pt(4).text_size(12).text_color(t.muted).child("Checking…")))
    .when(!!error, (el) => el.child(errorLine(t, error).id("choices-error").px(10).pt(4).text_size(12)));
}
