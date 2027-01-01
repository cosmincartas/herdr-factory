// The band above the Changes tab: hands the shown space to the factory. mods/factory-tabs shows it
// only in a space of this computer, in a git repository, without a run that is going.

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { openOverlay, spaces } from "herdr";
import { handOverWindow } from "../../../shared/runs/state.ts";
import { button } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

export class HandView {
  render(t: Theme) {
    const open = () => { const space = spaces().find((s) => s.active); if (space) openOverlay(handOverWindow(space.id)); };
    return h_flex().id("hand-band").size_full().px(12).gap(8).items_center().bg(t.background).text_color(t.foreground).text_size(13).border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child("Let agents go on from here"))
      .child(button("hand", "Hand to the factory…", open, t));
  }
}
