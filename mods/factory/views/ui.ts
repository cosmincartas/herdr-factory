// Small pieces of the Factory screen: buttons, a project's square, a text field, which field has the
// keyboard, and the list of folders that Change… offers.

import { div } from "gpui-kit";
import type { ClickEvent, Context, FocusHandle, NativeElement } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Switch } from "gpui-base";
import { home } from "herdr";
import { fillOf } from "../logic/projects.ts";
import type { Project, Repository } from "../logic/projects.ts";
import { errorLine } from "../../../shared/runs/ui.ts";
import type { Theme } from "../../../shared/runs/ui.ts";

type Click = (e: ClickEvent, cx: Context) => void;
/** What the list of folders shows and does. */
type Folders = {
  machine: string | null; repos: Repository[]; input: InputState; typing: boolean; name: "root" | "folder";
  onPick: (repo: Repository, cx: Context) => void; onFolder?: (cx: Context) => void; onTyped: (cx: Context) => void;
};

/** For on_mouse_down: a press on a control isn't a press on what is behind it. */
export const stop = (_e: unknown, cx: Context) => cx.stop_propagation();

/** A folder with ~ for the home folder; one of another machine in full. */
export const tilde = (path: string, machine: string | null = null) => (machine ? path : path === home() || path.startsWith(home() + "/") ? "~" + path.slice(home().length) : path);

/** `off`: disabled; it is drawn faded and does nothing. */
export function button(t: Theme, id: string, label: string, onClick: Click, primary = false, off = false) {
  return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12)
    .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .when(!off, (el) => el.cursor_pointer().hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))))
    .when(off, (el) => el.opacity(0.45))
    .on_mouse_down("left", stop).on_click(off ? () => {} : onClick).child(label);
}

/** A button that shows whether it is chosen. */
export const choice = (t: Theme, id: string, label: string, on: boolean, onClick: Click) => button(t, id, label, onClick).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted);

/** An on/off switch, drawn as in Herdr's Settings; its knob slides. `on` null: not known. `label`: what a screen reader says. */
export function toggle(t: Theme, id: string, label: string, on: boolean | null, onChange: (on: boolean, cx: Context) => void, off = false) {
  return Switch.new(id).checked(!!on).disabled(off).accessibility_label(label)
    .relative().flex_none().w(36).h(20).rounded(10).bg(on ? t.accent : t.hover)
    .when(!off, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
    .when(off, (el) => el.opacity(0.45))
    .on_mouse_down("left", stop).on_change(onChange)
    .child(div().id(id + "-knob").absolute().top(2).left(on ? 18 : 2).size(16).rounded(8).bg(on ? t.accent_foreground : t.muted)
      .transition("left", { duration: 120, easing: "ease-out" }));
}

/** A titled card of settings, a line between them. */
export const settings = (t: Theme, title: string, rows: NativeElement[]) => v_flex().flex_none().gap(8)
  .child(div().flex_none().px(2).text_size(12).font_semibold().text_color(t.muted).child(title))
  .child(v_flex().flex_none().rounded(11).border(1).border_color(t.border).bg(t.surface)
    .children(rows.map((row, i) => row.when(i > 0, (el) => el.border_t(1).border_color(t.border)))));

/** One setting: what it is on the left, its control on the right. */
export const setting = (t: Theme, title: string, about: string, control: NativeElement) => h_flex().flex_none().min_h(52).px(16).py(12).gap(16).items_center()
  .child(v_flex().flex_1().min_w(0).gap(3).child(div().child(title)).child(div().text_size(12).text_color(t.muted).child(about)))
  .child(control);

/** A colored square with the project's first letter. */
export const square = (project: Project) => h_flex().size(18).flex_none().rounded(5).bg(fillOf(project)).items_center().justify_center()
  .text_size(12).font_bold().text_color("#ffffff").child([...project.name][0].toUpperCase());

export const field = (t: Theme, id: string, state: InputState, on: boolean) => div().id(id).flex_1().min_w(0).on_mouse_down("left", stop)
  .child(Input.new(state).w_full().h(30).px(8).items_center().rounded(6).border(1).border_color(on ? t.accent : t.input).bg(t.background).text_color(t.foreground));

/** Which text field has the keyboard. The screen has one; every field is made with it. */
export class Keyboard {
  declare root: FocusHandle; // the screen's own focus
  declare typing: InputState | null; // the field that has the keyboard

  constructor(root: FocusHandle) {
    this.root = root;
    this.typing = null;
  }

  /** A text field that says here when it has the keyboard. `submit`: Enter in it. */
  input(placeholder: string, submit: (cx: Context) => void) {
    const state = InputState.new({ value: "", placeholder });
    state.on("focus", (_e, cx) => { this.typing = state; cx.notify(); });
    state.on("blur", (_e, cx) => { if (this.typing === state) this.typing = null; cx.notify(); });
    state.on("submit", (_e, cx) => submit(cx));
    return state;
  }

  /** Takes the keyboard out of a text field: Escape then works on the screen. */
  leave() {
    this.typing = null;
    this.root.focus();
  }

  /** Escape in `state`: back to `value` and out of it. → whether it had the keyboard. */
  reset(state: InputState, value = "") {
    if (this.typing !== state) return false;
    state.set_value(value);
    this.leave();
    return true;
  }
}

const folderRow = (t: Theme, id: string, label: string, about: string, onClick: Click) => h_flex().id(id).flex_none().gap(8).px(10).py(6).rounded(6).items_center().cursor_pointer()
  .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(onClick)
  .child(div().flex_none().child(label)).child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(about));

/**
 * The folders of a machine to choose from: the repositories of its open spaces, then Choose folder… on this
 * computer. Herdr's picker shows no other one: there a path is typed, in `input` (`typing`: it has the
 * keyboard). `name`: in the ids of that field and its button.
 */
export function folderRows(t: Theme, { machine, repos, input, typing, name, onPick, onFolder, onTyped }: Folders) {
  const rows = repos.map((r) => folderRow(t, `choice-${r.folder}`, r.name, tilde(r.folder, machine), (_e, cx) => onPick(r, cx)));
  if (!machine) return [...rows, folderRow(t, "choose-folder", "Choose folder…", "", (_e, cx) => onFolder(cx))];
  return [...rows, h_flex().flex_none().px(10).py(4).gap(8).items_center()
    .child(field(t, `${name}-field`, input, typing))
    .child(button(t, `${name}-use`, "Use this folder", (_e, cx) => onTyped(cx)))];
}

/** Those folders with a heading and Cancel. `busy`: one is being looked at; `error`: why the last one was refused. */
export function choiceList(t: Theme, { title, busy, error, onCancel, ...folders }: Folders & { title: string; busy: boolean; error: string; onCancel: Click }) {
  return v_flex().id("choices").flex_none().gap(2).p(8).rounded(8).border(1).border_color(t.border).bg(t.surface)
    .child(h_flex().flex_none().px(10).pb(4).items_center().justify_between()
      .child(div().text_size(15).font_semibold().child(title)).child(button(t, "choices-cancel", "Cancel", onCancel)))
    .children(folderRows(t, folders))
    .when(busy, (el) => el.child(div().px(10).pt(4).text_size(12).text_color(t.muted).child("Checking…")))
    .when(!!error, (el) => el.child(errorLine(t, error).id("choices-error").px(10).pt(4).text_size(12)));
}
