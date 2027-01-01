// The New space dialog (palette: "New space…"): a plain space (views/plain.ts). From an issue… goes to the
// Factory screen instead, on the current space's project. Props, all optional:
//   { machine: name or null for this computer, folder, tab: "issue" (go to the Factory at once) }

import { View, div } from "gpui-kit";
import type { AsyncContext, Context, FocusHandle, KeyEvent } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, nextCommand, openOverlay, props, theme } from "herdr";
import { PlainForm } from "./views/plain.ts";
import type { Opened } from "./views/plain.ts";
import { button } from "../../shared/ui/elements.ts";
import type { Theme } from "../../shared/ui/elements.ts";

/** What a copy is opened with, see above. */
type Props = Opened & { tab?: string; overlay?: string };

export default class NewSpace extends View {
  declare focus: FocusHandle;
  declare plain: PlainForm;

  init(_props: unknown, cx: AsyncContext) {
    const p: Props = props() ?? {};
    this.focus = cx.focus_handle();
    this.plain = new PlainForm(p, () => this.close());
    if (checking()) return;
    if (p.tab === "issue") return cx.spawn(async () => this.fromIssue());
    this.focus.focus();
    cx.spawn(async (cx) => this.plain.load(cx));
    // "issues.refresh", from keys.json or herdr-app do.
    cx.spawn(async () => {
      for (;;) if ((await nextCommand()) === "refresh") this.fromIssue();
    });
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  fromIssue() {
    if (this.plain.busy) return; // it closes the dialog when it is done
    this.close(); // first: closing the opener later ends the new screen's first task
    openOverlay({ mod: "factory", kind: "dialog", width: 1, height: 1, frame: "none", props: { project: "here" } });
  }

  key(e: KeyEvent, cx: Context) {
    if (e.key === "escape") {
      cx.stop_propagation();
      if (!this.plain.busy) this.close();
      return;
    }
    if (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return;
    this.plain.key(e, cx);
  }

  render(cx: Context) {
    const t = theme() as Theme; // Herdr's types call its colors strings
    return v_flex().id("root").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().flex_none().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(15).child("New space"))
        .child(div().flex_1())
        .child(button("from-issue", "From an issue…", () => this.fromIssue(), t))
        .child(button("close", "Close", () => this.close(), t)))
      .child(div().flex_1().min_h(0).child(this.plain.render(t, cx)));
  }
}
