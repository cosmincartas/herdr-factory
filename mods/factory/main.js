// The Factory screen: covers the whole window. A side menu picks the page; the pages are empty for
// now. The Factory button in the tab row (mods/factory-tabs) opens it with mod.open; it is a dialog,
// so Escape closes it, as does the X.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, theme } from "herdr";

const PAGES = [
  { id: "dashboard", label: "Dashboard", icon: "mods/factory/dashboard.svg" },
  { id: "issues", label: "Issues", icon: "mods/factory-tabs/issue.svg" },
];

export default class Factory extends View {
  init() { this.page = "dashboard"; }

  show(id, cx) { this.page = id; cx.notify(); }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  item(t, { id, label, icon }) {
    const on = this.page === id;
    return h_flex().id(`nav-${id}`).h(30).px(8).gap(9).flex_none().items_center().rounded(7).cursor_pointer()
      .text_color(on ? t.foreground : t.muted).when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.show(id, cx)).child(svg(icon).size(15).flex_none()).child(label);
  }

  render() {
    const t = theme();
    const page = PAGES.find(p => p.id === this.page);
    return h_flex().id("factory").size_full().items_stretch().bg(t.background).text_color(t.foreground).text_size(13)
      .child(v_flex().id("factory-menu").w(200).flex_none().px(8).gap(2).bg(t.chrome).border_r(1).border_color(t.border)
        .child(h_flex().h(46).flex_none().px(8).items_center().font_semibold().child("Factory"))
        .children(PAGES.map(p => this.item(t, p))))
      .child(v_flex().id(`page-${page.id}`).flex_1().min_w(0).px(20)
        .child(h_flex().h(46).flex_none().items_center().justify_between()
          .child(div().text_size(15).font_semibold().child(page.label))
          .child(h_flex().id("close").size(28).mr(-8).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
            .accessibility_label("Close").tooltip("Close (Esc)").text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => this.close()).child(svg("mods/factory-tabs/win-close.svg").size(16)))));
  }
}
