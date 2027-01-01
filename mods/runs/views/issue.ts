// The Issue tab: the issue the active space's run works on, as it was when the run started.

import { div } from "gpui-kit";
import type { Context } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking } from "herdr";
import type { Run } from "../../../shared/runs/contract.ts";
import { runsKnown, runsNow } from "../../../shared/runs/store.ts";
import { activeMachine, activeRun, browse, button, isWeb, markdown, readRunFile } from "../../../shared/runs/ui.ts";
import type { Theme } from "../../../shared/runs/ui.ts";

export class IssueView {
  declare read: { id?: string; text?: string | null };
  constructor() { this.read = {}; } // the shown run's { id, text }

  load(r: Run, cx: Context) {
    if (checking() || this.read.id === r.id) return;
    const read: IssueView["read"] = (this.read = { id: r.id, text: null });
    cx.spawn(async (cx) => { read.text = await readRunFile(r, "issue.md"); cx.notify(); });
  }

  render(t: Theme, cx: Context) {
    const r = activeRun();
    const root = div().id("issue-tab").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).overflow_y_scrollbar();
    const say = (text: string) => div().text_color(t.muted).child(text);
    if (!r?.issue) return root.child(div().p(12).child(say(runsNow() && runsKnown(activeMachine()) ? "This space's run has no issue." : "Loading…")));
    this.load(r, cx);
    const { text } = this.read;
    return root.child(v_flex().p(12).gap(12)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(r.issue.ref))
        .when(isWeb(r.issue.url), (el) => el.child(button("open-issue", "Open in browser", () => browse(r.issue.url), t))))
      .child(text ? markdown("issue-" + r.id, text) : say(text === null || text === undefined ? "Loading…" : "The issue's text wasn't kept.")));
  }
}
