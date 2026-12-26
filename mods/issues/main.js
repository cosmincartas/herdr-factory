// The New space dialog (palette: "New space…"). Two tabs: a plain space (plain.js), and one where
// agents work on an issue (from-issue.js). Props, all optional:
//   { tab: "plain" | "issue", machine: name or null for this computer, folder }

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, nextCommand, props, theme } from "herdr";
import { IssueTab } from "./from-issue.js";
import { PlainTab } from "./plain.js";
import { button, stop } from "./ui.js";

const TABS = [["plain", "Plain space"], ["issue", "From an issue"]];

export default class NewSpace extends View {
  init(_props, cx) {
    const p = props() ?? {}, close = () => this.close();
    this.focus = cx.focus_handle();
    this.plain = new PlainTab(p, close);
    this.issue = new IssueTab(this.focus, close);
    this.opened = false; // the issues are fetched only once someone looks at them
    this.tab = "plain";
    if (p.tab === "issue") this.show("issue", cx);
    if (checking()) return;
    this.focus.focus();
    cx.spawn(async (cx) => this.plain.load(cx));
    // "issues.refresh", from keys.json or herdr-app do.
    cx.spawn(async (cx) => {
      for (;;) if ((await nextCommand()) === "refresh") { this.show("issue", cx); await this.issue.refresh(cx); }
    });
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  show(tab, cx) {
    if (this.plain.busy || this.issue.form?.busy) return; // both close the dialog when they are done
    this.tab = tab;
    if (tab === "issue" && !this.opened && !checking()) { this.opened = true; this.issue.open(cx); }
    this.focus.focus(); // out of the other tab's text field
    cx.notify();
  }

  key(e, cx) {
    if (e.key === "escape") {
      cx.stop_propagation();
      if (this.tab === "issue" ? this.issue.escape(cx) : this.plain.busy) return;
      return this.close();
    }
    if (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return;
    if (e.key === "tab") { cx.stop_propagation(); return this.show(this.tab === "plain" ? "issue" : "plain", cx); }
    this[this.tab].key(e, cx);
  }

  render(cx) {
    const t = theme();
    const tab = ([id, label]) => div().id("tab-" + id).flex_none().px(10).py(5).rounded(6).cursor_pointer().bg(this.tab === id ? t.selected : t.surface).text_color(this.tab === id ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click((_e, cx) => this.show(id, cx)).child(label);
    return v_flex().id("root").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().flex_none().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(15).child("New space"))
        .children(TABS.map(tab))
        .child(div().text_size(11.5).text_color(t.dim).child("Tab switches"))
        .child(div().flex_1())
        .child(button("close", "Close", () => this.close(), t)))
      .child(div().flex_1().min_h(0).child(this.tab === "plain" ? this.plain.render(t, cx) : this.issue.render(t)));
  }
}
