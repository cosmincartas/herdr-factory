// The Dashboard: the filters, every run in three groups, and the selected run's details beside them
// (run-detail.js). `view` is the screen (main.js): it holds the state and carries the actions out.
// dashboard.js has the rules.

import { div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { settings, spaces, terminals } from "herdr";
import { GROUPS, OTHER, blockOf, blocks, counts, emptyText, entries, grouped, matching, stateOf, timeOf } from "./dashboard.js";
import { bars, goTo, refOf, titleOf } from "./run-state.js";
import { runsError, runsNow } from "./run-store.js";
import { color, dot } from "./run-ui.js";
import { goThere } from "./start-work.js";
import { button, choice, field, square, stop } from "./ui.js";

// The app's px of the list's width: under NARROW a row's parts are stacked, from WIDE its state has room to be read.
const NARROW = 700, WIDE = 900;

/** Every run as the Dashboard sees it now. Once per draw: the side menu counts the same ones. */
export const runsOf = (view) => entries(runsNow() ?? [], {
  terminals: terminals(), now: Date.now(), projects: view.store.projects, keyOf: (folder) => view.store.keyOf(folder),
});

/** The chosen project: null for all, also once a chosen one was removed. */
function projectChosen(view) {
  const { project } = view.runFilters;
  return project === OTHER || view.store.projects.some((p) => p.id === project) ? project : null;
}

/** Those that the project choice and the search keep. */
const kept = (view, all) => matching(all, { project: projectChosen(view), words: view.fields.runs.value() });

/** What the filters keep of `all`: `found` for the state counts, `groups` for the list. */
function listed(view, all) {
  const found = kept(view, all);
  return { found, groups: grouped(found, view.runFilters.state) };
}

/**
 * The selected run, or null. It is let go once it is no longer listed, or the project choice or the
 * search leave it out. Not for its state: the details stay when a run changes that.
 */
export function keepRun(view) {
  if (!view.runSelected || !runsNow()) return null;
  const e = kept(view, runsOf(view)).find((x) => x.run.id === view.runSelected);
  if (!e) view.runSelected = null;
  return e?.run ?? null;
}

/** Has the selected run's report and size of changes read. */
export function loadRun(view, cx) {
  if (view.closed || view.page !== null) return;
  const r = keepRun(view);
  if (r) view.runDetail.load(r, cx);
}

function select(view, id, cx) {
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

/** Scrolls the list to the selected run. */
function reveal(view) {
  // With a run selected the cards are one to a block. The offer of a project, if any, comes first.
  const i = blockOf(blocks(listed(view, runsOf(view)).groups, 1), view.runSelected);
  if (i >= 0) view.runScroll.scroll_to_item(i + (view.noProjects() ? 1 : 0));
}

/** The list was laid out: its rows go by its width. `width`: window px, which the app's zoom scales. */
function resized(view, width, cx) {
  const own = width / settings().zoom, layout = own < NARROW ? "narrow" : own < WIDE ? "" : "wide";
  // Opening the details narrowed the list, so what is above the selected run grew. Only that once: a
  // later size is the person resizing the window, who may be reading further down.
  const opened = view.runOpened;
  view.runOpened = false;
  if (opened) reveal(view);
  else if (layout === view.runLayout) return;
  view.runLayout = layout;
  cx.notify();
}

/** After a filter or the search changed: a run that they leave out isn't shown beside the list either. */
export function refilter(view, cx) {
  view.landing = false;
  const shown = () => listed(view, runsOf(view)).groups.some((g) => g.entries.some((e) => e.run.id === view.runSelected));
  if (view.runSelected && !shown()) view.runSelected = null;
  view.runScroll.scroll_to_item(0);
  cx.notify();
}

function filter(view, change, cx) {
  Object.assign(view.runFilters, change);
  view.projectsOpen = false;
  refilter(view, cx);
}

/** A key on the Dashboard; main.js has seen that nothing else wants it. */
export function runKey(view, e, cx) {
  const { groups } = listed(view, runsOf(view)), order = groups.flatMap((g) => g.entries);
  const at = order.findIndex((x) => x.run.id === view.runSelected);
  const go = (i) => {
    if (!order.length) return;
    select(view, order[Math.max(0, Math.min(order.length - 1, i))].run.id, cx);
    reveal(view);
  };
  if (e.key === "down" || e.key === "j") go(at + 1);
  else if (e.key === "up" || e.key === "k") go(at - 1);
  else if (e.key === "/" && runsNow()?.length) { view.fields.runs.focus(); cx.stop_propagation(); } // without runs there is no field
}

function projectChoice(view, t, all) {
  const chosen = projectChosen(view), other = chosen === OTHER || all.some((e) => !e.project);
  const options = [[null, "All projects", "run-project-all"], ...view.store.projects.map((p) => [p.id, p.name, "run-project:" + p.id]),
    ...(other ? [[OTHER, "Other folders", "run-project-other"]] : [])];
  return h_flex().flex_none().gap(6).items_center()
    .child(div().text_size(12).text_color(t.muted).child("Project"))
    .child(Popover.new("run-projects").anchor("top_right").open(view.projectsOpen)
      .on_open_change((open, cx) => { view.projectsOpen = open; cx.notify(); })
      .trigger(h_flex().id("run-project").px(10).py(4).rounded(6).text_size(12).bg(t.raised).cursor_pointer().hover((s) => s.bg(t.hover))
        .child(options.find(([id]) => id === chosen)[1] + " ▾"))
      .content(v_flex().id("run-project-options").mt(4).p(4).min_w(180).rounded(8).bg(t.raised).border(1).border_color(t.border).shadow_md().text_size(12)
        .children(options.map(([id, name, key]) => div().id(key).px(8).py(5).rounded(4).cursor_pointer().text_color(t.foreground)
          .when(id === chosen, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => filter(view, { project: id }, cx)).child(name)))));
}

function filterBar(view, t, all, found) {
  const n = counts(found), { state } = view.runFilters;
  return h_flex().id("run-filters").flex_none().flex_wrap().gap(6).items_center().pb(8)
    .children([[null, "All"], ...GROUPS].map(([id, name]) => choice(t, "state-" + (id ?? "all"), `${name} ${n[id ?? "all"]}`, state === id, (_e, cx) => filter(view, { state: id }, cx))))
    .child(div().flex_1())
    .child(projectChoice(view, t, all))
    .child(h_flex().w(220).flex_none().child(field(t, "run-search-field", view.fields.runs, view.editing === "runs")));
}

const meta = (e) => [e.place || "Other folders", refOf(e.run), e.run.runbookTitle].join(" · ");

/** One bar per stage. */
const stageBars = (t, e) => h_flex().flex_none().gap(3).children(bars(e.run, e.c.kind).map((b) =>
  div().w(14).h(4).rounded(2).bg(b.state === "waiting" || b.state === "skipped" ? t.border : color(t, b.state))));

/** Why its Stop failed. */
const failure = (view, t, run) => {
  const text = view.runDetail.stopper.error(run);
  return text ? div().id("failed-" + run.id).text_size(11.5).text_color(t.blocked).child(text) : null;
};

const goButton = (view, t, run, open) => {
  const to = goTo(run, open);
  return to ? button(t, "go-" + run.id, "Go to its space", () => goThere(view, to)) : null;
};

/** A run that needs the person: its question in full, and Answer when a terminal waits. */
function card(view, t, e, open) {
  const { run: r, c } = e, on = r.id === view.runSelected, go = goButton(view, t, r, open), failed = failure(view, t, r);
  return v_flex().id("card-" + r.id).flex_1().min_w(320).gap(6).p(10).rounded(8).cursor_pointer()
    .border(1).border_color(on ? t.accent : t.border).bg(on ? t.selected : t.surface)
    .on_mouse_down("left", stop).on_click((_e, cx) => select(view, r.id, cx))
    .child(h_flex().gap(8).items_center().child(dot(t, c.kind))
      .when(!!e.project, (el) => el.child(square(e.project)))
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(titleOf(r))))
    .child(div().truncate().text_size(11.5).text_color(t.muted).child(meta(e)))
    .child(stageBars(t, e))
    .child(div().child(c.text))
    .when(!!failed, (el) => el.child(failed))
    .child(h_flex().gap(8)
      .when(!!c.terminal, (el) => el.child(button(t, "answer-" + r.id, "Answer", () => view.answerRun(c.terminal), true)))
      .when(!!go, (el) => el.child(go)));
}

/** A working or ended run: on one line, or stacked when the list is narrow. Every row has the same columns. */
function row(view, t, e, open, now) {
  const { run: r, c } = e, on = r.id === view.runSelected, go = goButton(view, t, r, open), failed = failure(view, t, r);
  const narrow = view.runLayout === "narrow", said = stateOf(e);
  const state = div().id("run-state:" + r.id).min_w(0).truncate().text_size(11.5).text_color(c.kind === "failed" ? t.blocked : t.muted).tooltip(said).child(said);
  const time = div().flex_none().text_size(11.5).text_color(t.dim).child(timeOf(e, now));
  const lines = v_flex().id("lines-" + r.id).flex_1().min_w(0).gap(narrow ? 3 : 0)
    .child(div().truncate().child(titleOf(r)))
    .child(div().truncate().text_size(11.5).text_color(t.muted).child(meta(e)))
    .when(!!failed, (el) => el.child(failed))
    .when(narrow, (el) => el
      .child(h_flex().gap(8).items_center().child(state.flex_1()).child(time))
      .child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).child(stageBars(t, e))).when(!!go, (x) => x.child(go))));
  const line = h_flex().id("row-" + r.id).flex_none().gap(10).items_center().px(8).py(6).border_b(1).border_color(t.border).cursor_pointer()
    .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", stop).on_click((_e, cx) => select(view, r.id, cx))
    .child(dot(t, c.kind))
    .child(e.project ? square(e.project) : div().size(18).flex_none())
    .child(lines);
  if (narrow) return line;
  return line
    .child(v_flex().w(view.runLayout === "wide" ? 340 : 170).flex_none().gap(4).child(stageBars(t, e)).child(state))
    .child(time.w(70))
    .child(h_flex().w(112).flex_none().justify_end().when(!!go, (el) => el.child(go))); // also empty: the columns line up
}

/** The cards or rows of the groups, one child each, so that the list can scroll to one. */
function list(view, t, groups) {
  const columns = view.runSelected ? 1 : 2, open = spaces(), now = Date.now();
  return blocks(groups, columns).map(({ group, cards, row: e }) => {
    if (group) return div().id("group-" + group.id).flex_none().pt(10).pb(6).text_size(11.5).font_semibold().text_color(t.muted)
      .child(`${group.name} ${group.entries.length}`);
    if (e) return row(view, t, e, open, now);
    // Two to a line while both fit; a lone last card keeps its half.
    return h_flex().flex_none().flex_wrap().items_stretch().gap(10).pb(10)
      .children(cards.map((x) => card(view, t, x, open)))
      .when(cards.length < columns, (el) => el.child(div().flex_1().min_w(320)));
  });
}

function side(view, t, r) {
  const failed = failure(view, t, r);
  return v_flex().id("run-side").w(400).flex_none().min_h(0).border_l(1).border_color(t.border)
    .child(h_flex().flex_none().gap(8).items_center().justify_end().px(16).pt(8)
      .child(div().flex_1().min_w(0).when(!!failed, (el) => el.child(failed)))
      .child(button(t, "run-detail-close", "Close", (_e, cx) => { view.runSelected = null; cx.notify(); })))
    .child(div().id("run-detail").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(view.runDetailScroll)
      .child(view.runDetail.draw(t, r, terminals())));
}

/** `all`: runsOf(view). `offer`: what comes above the runs while there is no project, or null. */
export function dashboardTab(view, t, all, offer) {
  const total = runsNow() ? all.length : null, error = runsError();
  const { found, groups } = listed(view, all), project = projectChosen(view);
  const selected = found.find((e) => e.run.id === view.runSelected);
  const empty = emptyText({
    total, error, state: view.runFilters.state, words: view.fields.runs.value(),
    project: project === null ? null : view.store.projects.find((p) => p.id === project)?.name ?? "other folders",
  });
  return v_flex().id("dashboard").flex_1().min_h(0).pt(14)
    .when(!!total, (el) => el.child(filterBar(view, t, all, found)))
    .when(!!error, (el) => el.child(div().id("runs-error").flex_none().pb(8).text_color(t.blocked).child("Couldn't list the runs: " + error)))
    .child(h_flex().flex_1().min_h(0).items_stretch()
      .child(v_flex().id("run-column").flex_1().min_w(0).min_h(0).on_size_change((size, cx) => resized(view, size.width, cx))
        .child(v_flex().id("run-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(view.runScroll)
          .children([
            ...(offer ? [offer] : []),
            ...list(view, t, groups),
            ...(!groups.length && empty ? [div().id("run-empty").flex_none().py(16).text_color(t.muted).child(empty)] : []),
          ])))
      .when(!!selected, (el) => el.child(side(view, t, selected.run))));
}
