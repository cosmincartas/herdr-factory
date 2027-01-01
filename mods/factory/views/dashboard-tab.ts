// The Dashboard: the filters, every run on a board with a column per state, and the selected run's details beside it
// (shared/runs/detail.ts). `view` is the screen (main.ts): it holds the state and carries the actions out.
// logic/dashboard.ts has the rules.

import { div } from "gpui-kit";
import type { Context, KeyEvent, NativeElement, Point } from "gpui-kit";
import { h_flex, v_flex, Popover, Scrollbar } from "gpui-base";
import { spaces } from "herdr";
import type { SpaceInfo } from "herdr";
import type Factory from "../main.ts";
import type { Entry } from "../logic/dashboard.ts";
import { HERE, OTHER, columns, emptyText, entries, matching, runbooksOf, stateOf, timeOf } from "../logic/dashboard.ts";
import { bars, goTo, refOf, titleOf } from "../../../shared/runs/state.ts";
import { farErrors, listTerminals, runsError, runsNow } from "../../../shared/runs/store.ts";
import type { Run } from "../../../shared/runs/contract.ts";
import { errorLine, filled, heading, machineChip, mark, reviewButton, stageBar } from "../../../shared/runs/ui.ts";
import type { Theme } from "../../../shared/runs/ui.ts";
import { goThere } from "./start-work.ts";
import { button, choice, field, square, stop } from "./ui.ts";

// A column's least width: under four of them the board scrolls sideways. It is also the board's least
// beside the details. LEAST: the height the board keeps, for the headings and part of a card, while
// what is above it can still keep ROW, about a row of filters.
type Board = ReturnType<typeof columns>;
/** What the cards need of the draw: the open spaces, the time, and whether a filter leaves runs out. */
type Draw = { open: SpaceInfo[]; now: number; filtered: boolean };

const COLUMN = 260, LEAST = 160, ROW = 40;
// What each key moves by: [columns, cards].
const MOVES: Record<string, [number, number]> = { down: [0, 1], j: [0, 1], up: [0, -1], k: [0, -1], left: [-1, 0], h: [-1, 0], right: [1, 0], l: [1, 0] };

/**
 * Keeps the wheel over a scroller from the sideways scrollers around it, which take up and down as
 * sideways too. `mine`: whether this one was the scroller's. The handler is on a parent of the scroller:
 * on the scroller itself it would stop that one's own scrolling.
 */
const holdWheel = (scroller: NativeElement, mine: (delta: Point) => boolean) => v_flex().flex_1().min_h(0)
  .on_scroll_wheel((e, cx) => { if (mine(e.delta)) cx.stop_propagation(); }).child(scroller);
const upOrDown = (d: Point) => Math.abs(d.y) > Math.abs(d.x);

/** Every run as the Dashboard sees it now. Once per draw: the side menu counts the same ones. */
export const runsOf = (view: Factory) => entries(runsNow() ?? [], {
  terminals: listTerminals(), now: Date.now(), projects: view.machines.projects(), keyOf: (folder: string, machine: string | null) => view.machines.at(machine).store.keyOf(folder),
});

/** The machines there is a choice of: this computer and those with herdr-factory. */
const machinesOf = (view: Factory) => [HERE, ...view.machines.others()];
/** The chosen machine: null for all, also when there is only one. */
function machineChosen(view: Factory) {
  const { machine } = view.runFilters, all = machinesOf(view);
  return all.length > 1 && all.includes(machine) ? machine : null;
}

/** The chosen project: null for all, also once a chosen one was removed. */
function projectChosen(view: Factory) {
  const { project } = view.runFilters;
  return project === OTHER || view.machines.projects().some((p) => p.id === project) ? project : null;
}

/** The chosen runbook: null for all, also once no run has the chosen one. */
function runbookChosen(view: Factory) {
  const { runbook } = view.runFilters;
  return (runsNow() ?? []).some((r) => r.runbook === runbook) ? runbook : null;
}

/** Those that the filters and the search keep. */
const kept = (view: Factory, all: Entry[]) => matching(all, { machine: machineChosen(view), project: projectChosen(view), runbook: runbookChosen(view), words: view.fields.runs.value() });

/** The board of what they keep. */
const boardOf = (view: Factory, all: Entry[]) => columns(kept(view, all), view.runAll);

/** Where the selected run is among them: its column, or -1. */
const columnOfSelected = (view: Factory, board: Board) => board.findIndex((c) => c.entries.some((e) => e.run.id === view.runSelected));

/**
 * The selected run, or null. It is let go once it is no longer listed, or the filters or the search
 * leave it out. Not for its state: the details stay when a run changes that. A chosen runbook that no
 * run has any more is let go too, so that it doesn't come back chosen.
 */
export function keepRun(view: Factory) {
  if (!runsNow()) return null;
  view.runFilters.runbook = runbookChosen(view);
  if (!view.runSelected) return null;
  const e = kept(view, runsOf(view)).find((x) => x.run.id === view.runSelected);
  if (!e) view.runSelected = null;
  return e?.run ?? null;
}

/** Has the selected run's report and size of changes read. */
export function loadRun(view: Factory, cx: Context) {
  if (view.closed || view.page !== null) return;
  const r = keepRun(view);
  if (r) view.runDetail.load(r, cx);
}

function select(view: Factory, id: string, cx: Context) {
  view.landing = false; // the person is at work here: the current space's project no longer takes over
  view.leave();
  if (id !== view.runSelected) {
    view.runDetail.stopper.asked = null; // a first press of Stop goes with its run
    view.runDetailScroll.scroll_to_item(0);
    view.runOpened ||= !view.runSelected;
    view.runSelected = id;
    loadRun(view, cx);
  }
  cx.notify();
}

/** Scrolls to the selected run: back to the board beside the details, to its column, and that one to its card. */
function reveal(view: Factory) {
  const board = boardOf(view, runsOf(view)), c = columnOfSelected(view, board);
  if (c < 0) return;
  view.runPairScroll.scroll_to_item(0);
  view.runBoardScroll.scroll_to_item(c);
  const i = board[c].cards.findIndex((e) => e.run.id === view.runSelected);
  if (i >= 0) view.runScrolls[board[c].id].scroll_to_item(i);
}

/** The board was laid out. Opening the details narrows it, which can put the selected card out of sight. */
function resized(view: Factory, cx: Context) {
  // Only that once: a later size is the person resizing the window, who may be looking elsewhere.
  if (!view.runOpened) return;
  view.runOpened = false;
  reveal(view);
  cx.notify();
}

/** After a filter or the search changed: a run that they leave out isn't shown beside the board either. */
export function refilter(view: Factory, cx: Context) {
  view.landing = false;
  keepRun(view);
  for (const scroll of Object.values(view.runScrolls)) scroll.scroll_to_item(0);
  cx.notify();
}

function filter(view: Factory, change: Partial<Factory["runFilters"]>, cx: Context) {
  Object.assign(view.runFilters, change);
  view.choiceOpen = null;
  refilter(view, cx);
}

/** The run a key goes to, or null to stay. */
function move(view: Factory, board: Board, [across, down]: [number, number]) {
  let c = columnOfSelected(view, board);
  if (c < 0) return board.find((column) => column.cards.length)?.cards[0] ?? null;
  const at = board[c].entries.findIndex((e) => e.run.id === view.runSelected);
  if (across) {
    do c += across; while (board[c] && !board[c].cards.length);
    if (!board[c]) return null;
  }
  const { cards } = board[c];
  // A selected run that fell below the shown ones moves to the last of those.
  return cards[Math.max(0, Math.min(cards.length - 1, at + down))];
}

/** A key on the Dashboard; main.ts has seen that nothing else wants it. */
export function runKey(view: Factory, e: KeyEvent, cx: Context) {
  if (Object.hasOwn(MOVES, e.key)) {
    const to = move(view, boardOf(view, runsOf(view)), MOVES[e.key]);
    if (!to) return;
    select(view, to.run.id, cx);
    reveal(view);
  } else if (e.key === "/" && runsNow()?.length) { view.fields.runs.focus(); cx.stop_propagation(); } // without runs there is no field
}

/** A list to choose one of. `name`: "machine" or "project", its key in the filters. `options`: [[value, its text, its element's id], …]. */
function choiceOf(view: Factory, t: Theme, name: "machine" | "project", title: string, chosen: string | null, options: [string | null, string, string][]) {
  return h_flex().flex_none().gap(6).items_center()
    .child(div().text_size(12).text_color(t.muted).child(title))
    .child(Popover.new(`run-${name}s`).anchor("top_right").open(view.choiceOpen === name)
      .on_open_change((open, cx) => { if (open) view.choiceOpen = name; else if (view.choiceOpen === name) view.choiceOpen = null; cx.notify(); })
      .trigger(h_flex().id("run-" + name).px(10).py(4).rounded(6).text_size(12).bg(t.raised).cursor_pointer().hover((s) => s.bg(t.hover))
        .child(options.find(([value]) => value === chosen)[1] + " ▾"))
      .content(v_flex().id(`run-${name}-options`).mt(4).p(4).min_w(180).rounded(8).bg(t.raised).border(1).border_color(t.border).shadow_md().text_size(12)
        .children(options.map(([value, text, key]) => div().id(key).px(8).py(5).rounded(4).cursor_pointer().text_color(t.foreground)
          .when(value === chosen, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => filter(view, { [name]: value }, cx)).child(text)))));
}

const machineName = (machine: string) => (machine === HERE ? "this computer" : machine);

function machineChoice(view: Factory, t: Theme) {
  const options: [string | null, string, string][] = [[null, "All machines", "run-machine-all"], ...machinesOf(view).map((m): [string, string, string] => [m, m === HERE ? "This computer" : m, m === HERE ? "run-machine-here" : "run-machine:" + m])];
  return choiceOf(view, t, "machine", "Machine", machineChosen(view), options);
}

function projectChoice(view: Factory, t: Theme, all: Entry[]) {
  const chosen = projectChosen(view), other = chosen === OTHER || all.some((e) => !e.project);
  const others: [string, string, string][] = other ? [[OTHER, "Other folders", "run-project-other"]] : [];
  const options: [string | null, string, string][] = [[null, "All projects", "run-project-all"], ...view.machines.projects().map((p): [string, string, string] => [p.id, p.name + (p.machine ? ` · ${p.machine}` : ""), "run-project:" + p.id]), ...others];
  return choiceOf(view, t, "project", "Project", chosen, options);
}

function filterBar(view: Factory, t: Theme, all: Entry[]) {
  const chosen = runbookChosen(view);
  const runbook = (id: string | null, name: string, key: string) => choice(t, key, name, chosen === id, (_e, cx) => filter(view, { runbook: id }, cx));
  return h_flex().id("run-filters").flex_none().flex_wrap().gap(6).items_center().pb(8)
    .child(h_flex().id("run-runbooks").flex_1().min_w(200).flex_wrap().gap(6)
      .child(runbook(null, "All runbooks", "runbook-all"))
      .children(runbooksOf(all).map(([id, title]) => runbook(id, title, "runbook:" + id))))
    .when(machinesOf(view).length > 1, (el) => el.child(machineChoice(view, t)))
    .child(projectChoice(view, t, all))
    .child(h_flex().w(220).flex_none().child(field(t, "run-search-field", view.fields.runs, view.keyboard.typing === view.fields.runs)));
}

/** One bar per stage. */
const stageBars = (t: Theme, e: Entry) => h_flex().flex_none().gap(3).children(bars(e.run, e.c.kind).map((b) => div().w(14).child(stageBar(t, b.state))));

/** Why its Stop failed. */
const stopFailure = (view: Factory, t: Theme, run: Run) => {
  const text = view.runDetail.stopper.error(run);
  return text ? errorLine(t, text).id("failed-" + run.id).text_size(12) : null;
};

const goButton = (view: Factory, t: Theme, run: Run, open: SpaceInfo[]) => {
  const to = goTo(run, open);
  return to ? button(t, "go-" + run.id, "Go to its space", () => goThere(to, () => view.dismiss())) : null;
};

/** One run. One that needs the person stands out, with its question in full and Review at an approval gate, else Answer when a terminal waits. */
function card(view: Factory, t: Theme, e: Entry, open: SpaceInfo[], now: number) {
  const { run: r, c } = e, on = r.id === view.runSelected, needs = e.group === "needs";
  const review = reviewButton(t, r, c), go = goButton(view, t, r, open), failed = stopFailure(view, t, r), said = stateOf(e);
  const state = div().id("run-state:" + r.id).w_full().min_w(0);
  return v_flex().id("card-" + r.id).flex_none().gap(6).p(10).rounded(8).cursor_pointer()
    .border(1).border_color(t.border).bg(on ? t.selected : t.surface)
    .on_mouse_down("left", stop).on_click((_e, cx) => {
      // Beside open details no new layout follows (see resized): another card comes into view now.
      const beside = view.runSelected && view.runSelected !== r.id;
      select(view, r.id, cx);
      if (beside) reveal(view);
    })
    .child(h_flex().gap(8).items_center().child(mark(t, c.kind))
      .when(!!e.project, (el) => el.child(square(e.project)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(e.place || "Other folders"))
      .when(!!r.machine, (el) => el.child(machineChip(t, r.machine)))
      .child(div().flex_none().text_size(12).text_color(t.muted).child(timeOf(e, now))))
    .child(div().w_full().min_w(0).text_size(12).text_color(t.muted).child([refOf(r), r.runbookTitle].join(" · ")))
    .child(div().w_full().min_w(0).font_semibold().child(titleOf(r)))
    .child(stageBars(t, e))
    .child(needs || c.kind === "away" ? (needs ? filled(state, t).px(8).py(6).rounded(6).text_size(15) : state.text_size(12).text_color(t.muted)).child(said)
      : state.truncate().tooltip(said).text_size(12).text_color(c.kind === "failed" ? t.foreground : t.muted).child(said))
    .when(!!failed, (el) => el.child(failed))
    .when(!!review || !!c.terminal || !!go, (el) => el.child(h_flex().flex_wrap().gap(8)
      .when(!!review, (row) => row.child(review)) // opens over the screen, which stays
      .when(!review && !!c.terminal, (row) => row.child(button(t, "answer-" + r.id, "Answer", () => view.answerRun(c.terminal), true)))
      .when(!!go, (row) => row.child(go))));
}

/** A column: its heading, and its cards, one child each so that it can scroll to one. */
function column(view: Factory, t: Theme, { id, name, none, entries: runs, cards }: Board[number], { open, now, filtered }: Draw) {
  return v_flex().id("column-" + id).flex_1().min_w(COLUMN).min_h(0)
    .child(heading(t, `${name} ${runs.length}`).id("head-" + id).flex_none().pt(4).pb(6))
    .child(holdWheel(v_flex().id("cards-" + id).flex_1().min_h(0).gap(8).pb(12).overflow_y_scrollbar().track_scroll(view.runScrolls[id])
      .children(cards.map((e) => card(view, t, e, open, now)))
      .when(!runs.length, (el) => el.child(div().id("none-" + id).flex_none().text_size(12).text_color(t.muted).child(filtered ? "Nothing matches." : none)))
      .when(runs.length > cards.length, (el) => el.child(h_flex().flex_none().justify_center()
        .child(button(t, "show-all", `Show all ${runs.length}`, (_e, cx) => { view.runAll = true; cx.notify(); })))), upOrDown));
}

/** The four columns side by side; sideways it scrolls when they don't fit. */
function board(view: Factory, t: Theme, list: Entry[], filtered: boolean) {
  const at = { open: spaces(), now: Date.now(), filtered };
  const columnsRow = h_flex().id("run-board").size_full().items_stretch().gap(10).overflow_x_scroll().track_scroll(view.runBoardScroll)
    .children(columns(list, view.runAll).map((c) => column(view, t, c, at)));
  return v_flex().relative().flex_1().min_h(0)
    .child(holdWheel(columnsRow, () => true)) // the details beside the board don't move with it
    .child(Scrollbar.horizontal("run-board").viewport_from_layout().absolute().bottom(0).left(0).right(0).h(9));
}

function side(view: Factory, t: Theme, r: Run) {
  const failed = stopFailure(view, t, r);
  return v_flex().id("run-side").w(400).min_w(320).flex_shrink_1().min_h(0).border_l(1).border_color(t.border)
    .child(h_flex().flex_none().gap(8).items_center().justify_end().px(16).pt(8)
      .child(div().flex_1().min_w(0).when(!!failed, (el) => el.child(failed)))
      .child(button(t, "run-detail-close", "Close", (_e, cx) => { view.runSelected = null; cx.notify(); })))
    .child(holdWheel(div().id("run-detail").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(view.runDetailScroll)
      .child(view.runDetail.draw(t, r, listTerminals())), upOrDown));
}

/** `all`: runsOf(view). `offer`: what comes above the runs while there is no project, or null. */
export function dashboardTab(view: Factory, t: Theme, all: Entry[], offer: NativeElement | null) {
  const total = runsNow() ? all.length : null, error = runsError();
  const failed = [...farErrors().map(([name, why]) => [name, `Couldn't list the runs on ${name}: ${why}`]), ...view.machines.ready().filter((m) => m.name && m.store.error).map((m) => [m.name + "-projects", m.store.error])];
  const found = kept(view, all), machine = machineChosen(view), project = projectChosen(view), runbook = runbookChosen(view), words = view.fields.runs.value();
  const selected = found.find((e) => e.run.id === view.runSelected);
  const empty = found.length ? "" : emptyText({
    total, error, words, machine: machine === null ? null : machineName(machine),
    project: project === null ? null : view.machines.projects().find((p) => p.id === project)?.name ?? "other folders",
    runbook: runbook === null ? null : runbooksOf(all).find(([id]) => id === runbook)[1],
  });
  const why = empty ? div().id("run-empty").flex_none().py(8).text_color(t.muted).child(empty) : null;
  const filtered = machine !== null || project !== null || runbook !== null || !!words.trim();
  // Without any run there is no board: the offer and the line that says why fill its place and scroll.
  const notes = [offer, why].filter(Boolean);
  const column = total ? board(view, t, found, filtered)
    : v_flex().id("run-list").flex_1().min_h(0).overflow_y_scrollbar().children(notes);
  return v_flex().id("dashboard").flex_1().min_h(0).pt(14)
    // What is above the board takes half of the height at most. In a low window it gives way first (its
    // shrink), down to about a row, and only then the board below its least height.
    .child(v_flex().id("run-above").min_h(total || error || failed.length ? ROW : 0).flex_shrink(1000).max_h_1_2().overflow_y_scroll()
      .when(!!total, (el) => el.child(filterBar(view, t, all)))
      .when(!!error, (el) => el.child(errorLine(t, "Couldn't list the runs: " + error).id("runs-error").flex_none().pb(8)))
      .children(failed.map(([id, text]) => errorLine(t, text).id("runs-error-" + id).flex_none().pb(8)))
      .children(total ? notes : []))
    // The board and the details side by side; when both don't fit even at their least, the two scroll sideways.
    .child(v_flex().id("run-body").relative().flex_grow(1).flex_shrink(1).flex_basis(LEAST).min_h(0)
      .child(h_flex().id("run-pair").size_full().items_stretch().overflow_x_scroll().track_scroll(view.runPairScroll)
        .child(v_flex().id("run-column").flex_1().min_w(selected ? COLUMN : 0).min_h(0).on_size_change((_size, cx) => resized(view, cx)).child(column))
        .when(!!selected, (el) => el.pb(10).child(side(view, t, selected.run)))) // the padding: under the board's own bar
      .when(!!selected, (el) => el.child(Scrollbar.horizontal("run-pair").viewport_from_layout().absolute().bottom(0).left(0).right(0).h(9))));
}
