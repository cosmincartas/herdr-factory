// Past runs: every run, in a list beside the selected one's details. main.ts holds what is selected, and reads it.

import { div } from "gpui-kit";
import type { Context, FocusHandle, NativeElement } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import type { Run } from "../../../shared/runs/contract.ts";
import type { RunDetail } from "../../../shared/runs/detail.ts";
import { condition, refOf, titleOf } from "../../../shared/runs/state.ts";
import type { Terminal } from "../../../shared/runs/state.ts";
import { listTerminals, runsError, runsNow } from "../../../shared/runs/store.ts";
import { mark, stateText } from "../../../shared/runs/ui.ts";
import { button, errorLine, stop } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

/** What the page shows and does. `shown`: the run whose details are beside the list, as it is when asked. */
type Page = {
  focus: FocusHandle; detail: RunDetail; selected: string | null; shown: () => Run | undefined;
  select: (run: Run, cx: Context) => void; close: () => void;
};

function row(t: Theme, r: Run, all: Terminal[], { selected, select }: Page) {
  const c = condition(r, all, Date.now()), on = r.id === selected;
  return v_flex().id("run-" + r.id).flex_none().gap(3).px(12).py(9).border_b(1).border_color(t.border).cursor_pointer()
    .bg(on ? t.selected : t.surface).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => select(r, cx))
    .child(h_flex().gap(8).items_center().child(mark(t, c.kind)).child(div().flex_1().min_w(0).truncate().child(titleOf(r))))
    .child(div().truncate().text_size(12).text_color(c.kind === "needs" || c.kind === "failed" ? t.foreground : t.muted).child([refOf(r), r.machine, stateText(c)].filter(Boolean).join(" · ")));
}

export function drawPastRuns(t: Theme, page: Page): NativeElement {
  const { focus, detail, shown, close } = page;
  const root = v_flex().id("root").size_full().text_color(t.foreground).text_size(13).track_focus(focus)
    .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); close(); } });
  const all = listTerminals(), list = runsNow() ?? [], loading = !runsNow(), error = detail.stopper.error(shown()) || runsError(shown()?.machine);
  const failure = errorLine(t, error).flex_none().px(16).py(6).text_size(12).bg(t.raised);
  const side = (r: Run | undefined): NativeElement => div().id("detail").flex_1().min_w(0).min_h(0).bg(t.background).overflow_y_scrollbar()
    .child(r ? detail.draw(t, r, all) : div().p(20).text_color(t.muted).child(loading ? "Loading…" : "No run selected."));
  return root.bg(t.surface)
    .child(h_flex().flex_none().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
      .child(div().flex_1().font_semibold().text_size(15).child("Past runs"))
      .child(button("close", "Close", () => close(), t)))
    .when(!!error, (el) => el.child(failure))
    .child(h_flex().flex_1().min_h(0).items_stretch().on_mouse_down("left", stop)
      .child(v_flex().id("list").w(340).flex_none().min_h(0).border_r(1).border_color(t.border).overflow_y_scrollbar()
        .children(list.length ? list.map((r) => row(t, r, all, page)) : [div().p(16).text_color(t.muted).child(loading ? "Loading…" : "No runs yet. Start one from a project's issue in the Factory.")]))
      .child(side(shown())));
}
