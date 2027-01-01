// The Start from field of the Start work dialog (start-work.ts): the branch a run starts from, and the
// list under it to pick another. Nothing picked: the default of `runs.mjs options`, and no --base.

import { div } from "gpui-kit";
import type { Context, NativeElement } from "gpui-kit";
import { h_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from "gpui-base";
import type { InputState } from "gpui-base";
import type { Branch, ProjectOptions } from "../../../shared/runs/contract.ts";
import { field } from "./ui.ts";
import type { Keyboard } from "./ui.ts";
import { heading, stop } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";
import { ago, clamp } from "../../../shared/ui/text.ts";

const ROW_H = 24, ROWS = 6;

/** A very long name loses its middle: in a wrapping sentence it would push the buttons off the screen. */
export function short(name: string) {
  const chars = [...name]; // never half a character
  return chars.length <= 60 ? name : chars.slice(0, 28).join("") + "…" + chars.slice(-28).join("");
}

/** What the field gets from the dialog. */
type Deps = {
  keyboard: Keyboard;
  showing: () => boolean; // the dialog is still the open one
  enter: (cx: Context) => void; // Enter in the filter field
};

export class StartFrom {
  declare d: Deps;
  declare input: InputState; // the list's filter
  declare scroll: VirtualListScrollHandle;
  declare picked: Branch | null;
  declare open: boolean;
  declare filter: string;
  declare at: number;
  declare swallow: boolean;

  constructor(d: Deps) {
    this.d = d;
    this.input = d.keyboard.input("Filter branches", (cx) => d.enter(cx));
    this.input.on("change", (_e, cx) => this.typed(this.input.value(), cx));
    this.scroll = VirtualListScrollHandle.new();
    this.picked = null; // { ref, name } of another branch than the default
    this.open = false;
    this.filter = "";
    this.at = 0; // the highlighted row
    this.swallow = false; // the field's submit picked: the root's Enter of the same press does nothing
  }

  /** Not with a root that has a problem, nor with an answer that has no branches. */
  usable(info: ProjectOptions | null) { return Boolean(info?.branches && !info.root.problem); }

  /** The branch that is shown; null: what is checked out. */
  current(info: ProjectOptions) { return this.picked ?? info.defaultBase ?? null; }

  /** What --base gets; null: none, so the default is fetched as ever. */
  base(info: ProjectOptions) { return this.picked && this.picked.ref !== info.defaultBase?.ref ? this.picked.ref : null; }

  /** The rows that match the filter, with the highlight on one of them. */
  rows(info: ProjectOptions) {
    const want = this.filter.trim().toLowerCase();
    const rows = (info.branches ?? []).filter((b) => b.name.toLowerCase().includes(want));
    this.at = clamp(this.at, rows.length - 1);
    return rows;
  }

  reveal() { this.scroll.scroll_to_item(this.at); }

  show(info: ProjectOptions, cx: Context) {
    const { input } = this, current = this.current(info)?.ref;
    this.open = true;
    this.swallow = false;
    this.filter = ""; // before set_value: its change is then no news, whenever it arrives
    input.set_value("");
    this.at = Math.max(0, this.rows(info).findIndex((b) => b.ref === current));
    this.reveal();
    input.focus();
    // The field is only there after the next draw. A dialog that is gone by then takes no keyboard.
    cx.timer.after(50, () => { if (this.open && this.d.showing()) input.focus(); });
    cx.notify();
  }

  /** The keyboard goes back to the screen: Enter and Escape work in the dialog. */
  close(cx: Context) {
    this.open = false;
    this.d.keyboard.leave();
    cx.notify();
  }

  typed(text: string, cx: Context) {
    if (text === this.filter) return;
    this.filter = text;
    this.at = 0;
    this.reveal();
    cx.notify();
  }

  move(info: ProjectOptions, step: number, cx: Context) {
    const n = this.rows(info).length;
    if (!n) return;
    this.at = (this.at + step + n) % n;
    this.reveal();
    cx.notify();
  }

  /** `row`: none on an empty list, which stays open. */
  pick(info: ProjectOptions, row: Branch | undefined, cx: Context) {
    if (!row) return;
    this.picked = row.ref === info.defaultBase?.ref ? null : row;
    this.close(cx);
  }

  pickAt(info: ProjectOptions, cx: Context) {
    const rows = this.rows(info);
    this.pick(info, rows[this.at], cx);
  }

  /** The label, the field and, when open, the filter and the list: children of the dialog's panel. */
  draw(t: Theme, info: ProjectOptions, busy: boolean): NativeElement[] {
    const current = this.current(info), isDefault = !current || current.ref === info.defaultBase?.ref;
    const mark = () => div().flex_none().text_size(12).text_color(t.muted).child("default");
    const box = h_flex().id("start-from").flex_none().h(30).px(8).gap(8).items_center().rounded(6).border(1).border_color(this.open ? t.accent : t.input).bg(t.background)
      .when(!busy, (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => (this.open ? this.close(cx) : this.show(info, cx))))
      .when(busy, (el) => el.opacity(0.45))
      .child(div().flex_1().min_w(0).truncate().child(current?.name ?? "What is checked out"))
      .when(isDefault, (el) => el.child(mark()))
      .child(div().flex_none().text_size(12).text_color(t.dim).child(this.open ? "▴" : "▾"));
    const label = heading(t, "Start from").flex_none();
    if (!this.open) return [label, box];
    return [label, box, h_flex().flex_none().child(field(t, "from-filter", this.input, true)), this.list(t, info)];
  }

  /** A virtual list: only the rows on screen are built, however many branches there are. */
  list(t: Theme, info: ProjectOptions) {
    const rows = this.rows(info), def = info.defaultBase?.ref;
    const row = (b: Branch, i: number) => h_flex().id(`from-row-${i}`).w_full().h(ROW_H).flex_none().px(8).gap(8).items_center().rounded(5).cursor_pointer()
      .when(i === this.at, (el) => el.bg(t.selected)).when(i !== this.at, (el) => el.hover((s) => s.bg(t.hover)))
      .child(div().flex_1().min_w(0).truncate().child(b.name))
      .when(b.ref === def, (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child("default")))
      .child(div().flex_none().text_size(12).text_color(t.muted).child(b.kind))
      .child(div().flex_none().w(64).text_size(12).text_color(t.muted).child(b.at > 0 ? ago(b.at * 1000) : ""));
    const area = div().id("from-list").relative().flex_initial().h(ROW_H * ROWS).min_h(ROW_H * 2).on_mouse_down("left", stop);
    if (!rows.length) return area.child(div().id("from-none").px(8).text_color(t.muted).child("No matching branches."));
    return area
      .child(v_virtual_list("from-rows", rows.length, ROW_H, (i) => rows[i].ref, (range) => rows.slice(range.start, range.end).map((b, n) => row(b, range.start + n)))
        .size_full().track_scroll(this.scroll)
        .on_item_click((ref, cx) => this.pick(info, rows.find((b) => b.ref === ref), cx)))
      .child(Scrollbar.vertical("from-rows").absolute().inset_0());
  }
}
