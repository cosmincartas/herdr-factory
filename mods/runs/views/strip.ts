// The strip above the terminals: the active space's run, its stages, and its question with
// Answer, or with Review at an approval gate. Always 64 px high: a question that comes while someone types mustn't move the terminal.
// mods/factory-tabs shows it in spaces with a run and hides it in the others.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { layout, run } from "herdr";
import { showing } from "../logic/layout.ts";
import type { LayoutNode } from "../logic/layout.ts";
import type { Run, RunStatus, Stage } from "../../../shared/runs/contract.ts";
import { bars, condition, duration, orchestratorOf, refOf, titleOf, word } from "../../../shared/runs/state.ts";
import type { ShownState } from "../../../shared/runs/state.ts";
import { listTerminals, runsError, selectedStage } from "../../../shared/runs/store.ts";
import { Stopper, activeRun, answerButton, filled, inPane, mark, openTerminal, pickStage, reviewButton, stageBar } from "../../../shared/runs/ui.ts";
import { button, errorLine, stop } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";
import { oneLine } from "../../../shared/ui/text.ts";

const GOING: readonly RunStatus[] = ["running", "needs-you"];

function openRunTab() {
  run("layout.select", { stack: "panel-body", child: "run" });
  run("layout.show", { id: "panel" });
}

/** A stage's bar; with `name` under it when there is room. `after` runs after a click selected the stage. */
export function stageButton(t: Theme, r: Run, s: Omit<Stage, "state"> & { state: ShownState }, state: ShownState, name: boolean, after?: () => void) {
  const on = s.id === selectedStage(r);
  return v_flex().id("strip-stage-" + s.id).gap(4).py(name ? 3 : 8).cursor_pointer().rounded(4)
    .when(name, (el) => el.flex_1().min_w(0).hover((x) => x.bg(t.hover))).when(!name, (el) => el.flex_none().w(18))
    .tooltip([s.id, s.text ?? s.state].join(": "))
    .on_mouse_down("left", stop).on_click(() => { pickStage(r, s); after?.(); })
    .child(stageBar(t, state, name))
    .when(name, (el) => el.child(div().truncate().text_size(12).text_color(on ? t.foreground : t.muted).child(s.id)));
}

export class StripView {
  declare stopper: Stopper;

  constructor() { this.stopper = new Stopper(); }

  run() { return activeRun(); }

  render(t: Theme) {
    const r = this.run();
    // Without a background of its own: the layout rounds the block when panes have gaps.
    const root = v_flex().id("run-strip").size_full().overflow_hidden().px(12).py(6).gap(4).text_color(t.foreground).text_size(13);
    if (!r) return root; // for the moment until it is hidden
    const now = Date.now(), c = condition(r, listTerminals(), now);
    // The Run tab has the question, and says how the run stands, while it is in front.
    const tabOpen = showing(layout() as LayoutNode | null, "run"), states = bars(r, c.kind), ask = c.kind === "needs" && !tabOpen, over = !GOING.includes(r.status), answer = reviewButton(t, r, c) ?? answerButton(t, c);
    const error = this.stopper.error(r) || runsError(r.machine);
    const about = [r.runbookTitle, (over || c.kind === "failed" || c.kind === "away") && !tabOpen ? word(r, listTerminals(), now) : null, duration((r.ended ?? now) - r.created)].filter(Boolean).join(" · ");
    // Its pane was closed, and no answer button leads there.
    const lead = over ? null : orchestratorOf(r, listTerminals());
    const hidden = lead?.state === "live" && (!!c.review || lead.address !== c.terminal) && !inPane(lead.address);
    const stages = (names: boolean) => r.stages.map((s, i) => stageButton(t, r, s, states[i].state, names, openRunTab));
    return root
      .child(h_flex().h(22).flex_none().gap(8).items_center()
        .child(mark(t, c.kind))
        .child(div().flex_none().max_w(200).truncate().text_size(12).text_color(t.muted).child(refOf(r)))
        .child(div().flex_1().min_w(0).truncate().font_medium().child(titleOf(r)))
        .when(ask, (el) => el.child(h_flex().flex_none().gap(3).children(stages(false))))
        // An error goes with Stop, where it is read: the question's row stays the question's.
        .child(error ? div().id("strip-error").flex_initial().min_w(0).text_size(12).tooltip(error).child(errorLine(t, oneLine(error), true))
          : div().flex_initial().min_w(0).truncate().text_size(12).text_color(c.kind === "failed" ? t.foreground : t.muted).child(about))
        .when(hidden, (el) => el.child(button("lead", "Orchestrator", () => openTerminal(lead.address), t).py(2).tooltip("Open the orchestrator's terminal")))
        .when(!over && c.kind !== "away", (el) => el.child(this.stopper.button(r, t).py(2))))
      .child(ask
        ? filled(h_flex().h(26).flex_none().gap(8).items_center(), t).px(8).rounded(6)
          .child(div().id("strip-says").flex_1().min_w(120).cursor_pointer()
            .tooltip("Open the Run tab").on_mouse_down("left", stop).on_click(openRunTab)
            .child(div().truncate().text_size(15).child(oneLine(c.text))))
          .when(!!answer, (el) => el.child(answer.py(2)))
        : h_flex().h(26).flex_none().gap(6).items_center().children(stages(true)));
  }
}
