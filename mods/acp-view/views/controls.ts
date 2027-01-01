// The chips under the message box: the session's mode, its model and effort, and the menu of their choices. main.ts
// sends what is picked.

import { div } from "gpui-kit";
import type { Color } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { chip } from "./ui.ts";
import type { Transcript } from "../logic/transcript.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

type Deps = {
  transcript: Transcript;                                  // the session's mode and its options
  cycleMode: () => void;                                   // the next mode
  setConfig: (configId: string, value: unknown) => void;   // a model or an effort, which the pane keeps
};

export class Controls {
  declare d: Deps;
  declare menu: string | null;

  constructor(d: Deps) {
    this.d = d;
    this.menu = null;
  }

  // Under the message box: mode (colored by how much it lets Claude do), model, effort.
  draw(t: Theme) {
    const tr = this.d.transcript;
    const mode = (tr.session?.modes?.availableModes ?? []).find((m) => m.id === tr.mode);
    const menus = ["model", "thought_level"].map((cat) => this.configMenu(tr.option(cat), t)).filter(Boolean);
    if (!mode && !menus.length) return null;
    const color = mode && { acceptEdits: t.done, plan: t.accent, auto: t.working, bypassPermissions: t.blocked }[mode.id];
    return h_flex().id("controls").gap(6).flex_wrap().items_center()
      .when(Boolean(mode), (el) => el.child(chip("mode", mode.name, t, () => this.d.cycleMode(), [mode.description, "Click for the next mode"].filter(Boolean).join(" · "), color as Color)))
      .children(menus);
  }

  // A chip that opens a list of a config option's choices, upwards.
  configMenu(o: ReturnType<Transcript["option"]>, t: Theme) {
    if (!o || !o.choices.length) return null;
    const label = o.current?.name ?? o.currentValue;
    const open = this.menu === o.id;
    return Popover.new(`cfg-${o.id}`).anchor("bottom_left").open(open)
      .on_open_change((v, cx) => { this.menu = v ? o.id : (this.menu === o.id ? null : this.menu); cx.notify(); })
      .trigger(chipFace(`cfg-${o.id}`, `${o.name}: ${label} ▾`, t, open))
      .content(v_flex().id(`cfg-${o.id}-list`).mb(4).p(4).min_w(220).max_h(420).overflow_y_scrollbar()
        .rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_md().text_size(12.5)
        .children(o.choices.map((c) => {
          const on = c.value === o.currentValue;
          return v_flex().id(`cfg-${o.id}-${c.value}`).px(10).py(5).rounded(5).cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.menu = null; if (!on) this.d.setConfig(o.id, c.value); cx.notify(); })
            .child(h_flex().gap(8).items_center()
              .child(div().w(12).text_color(t.accent).child(on ? "✓" : ""))
              .child(div().text_color(on ? t.accent : t.foreground).child(c.name ?? c.value as string)))
            .when(Boolean(c.description), (el) => el.child(div().pl(20).text_size(12).text_color(t.muted).child(c.description)));
        })));
  }
}

// A chip's look without a click handler, for a Popover trigger (it owns the press).
function chipFace(id: string, text: string, t: Theme, active: boolean) {
  return h_flex().id(`chip-${id}`).h(22).px(8).items_center().rounded(5).border_1().border_color(t.border).bg(active ? t.hover : t.raised)
    .text_size(12).text_color(active ? t.foreground : t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground).bg(t.hover))
    .child(text);
}
