// The Issues tab of a project: one filter row, the list, and the selected issue beside it.
// `view` is the screen (main.ts): it holds the state and carries the actions out.

import { div, svg } from "gpui-kit";
import type { ClickEvent, Context, KeyEvent, NativeElement } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import type Factory from "../main.ts";
import type { Project } from "../logic/projects.ts";
import { PROVIDERS, age, commentsTitle, emptyText, isWeb, issuesOf, known, leftOut, matches, ordered, problems, sourced, statusOf, unitsOf, unknownMe } from "../logic/issues.ts";
import { reached, refresh } from "../../../shared/runs/store.ts";
import type { Issue, Unit } from "../../../shared/issues/contract.ts";
import { errorLine, heading, warnLine } from "../../../shared/runs/ui.ts";
import type { Theme } from "../../../shared/runs/ui.ts";
import { startWork } from "./start-work.ts";
import { button, choice, field, stop } from "./ui.ts";

const MAX_ROWS = 200; // a plain scroll area: past this, narrow the filters
const SORTS = [["recent", "Recently updated"], ["status", "By status"]];

/** The project's issues, those the filters keep in their order, and the rows that are drawn. */
function listed(view: Factory, project: Project) {
  const units = unitsOf(view.issues.data, project), all = issuesOf(units);
  const { provider, sort, mine } = view.filters, words = view.fields.search.value();
  const found = ordered(matches(all, { provider, mine, words }), sort);
  const left = mine ? unknownMe(matches(all, { provider, words })) : [];
  return { units, all, found, rows: found.slice(0, MAX_ROWS), left };
}

/** The unit the issue came from: the helper takes its login. */
const unitOf = (view: Factory, x: Issue) => unitsOf(view.issues.data, view.project()).find((u) => u.issues.some((i) => i.key === x.key))?.id;

/** What the comment store calls when a fetch starts and ends; the issue may have changed meanwhile. */
const redrawn = (view: Factory) => (cx: Context) => { readComments(view, cx); cx.notify(); };

/** Has the comments of the issue on screen fetched when they should be. `opened`: it was just selected. */
export function readComments(view: Factory, cx: Context, opened = false) {
  const project = view.project();
  if (view.closed || view.tab !== "issues" || !project) return;
  const x = issuesOf(unitsOf(view.issues.data, project)).find((i) => i.key === view.selected);
  if (x) view.comments.see(x, unitOf(view, x), opened, redrawn(view), cx);
}

function select(view: Factory, key: string, cx: Context) {
  view.leave();
  const opened = key !== view.selected;
  if (opened) view.detailScroll.scroll_to_item(0);
  view.selected = key;
  if (opened) readComments(view, cx, true);
  cx.notify();
}

function filter(view: Factory, change: Partial<Factory["filters"]>, cx: Context) {
  Object.assign(view.filters, change);
  view.listScroll.scroll_to_item(0);
  cx.notify();
}

function open(view: Factory, url: string | null, cx: Context) {
  cx.spawn(async (cx) => { await view.issues.browse(url); cx.notify(); });
}

/** A key on the tab; main.ts has seen that nothing else wants it. */
export function issueKey(view: Factory, project: Project, e: KeyEvent, cx: Context) {
  const { rows } = listed(view, project), at = rows.findIndex((x) => x.key === view.selected);
  const go = (i: number) => {
    if (!rows.length) return;
    const next = Math.max(0, Math.min(rows.length - 1, i));
    select(view, rows[next].key, cx);
    view.listScroll.scroll_to_item(next);
  };
  if (e.key === "down" || e.key === "j") go(at + 1);
  else if (e.key === "up" || e.key === "k") go(at - 1);
  else if (e.key === "/") { view.fields.search.focus(); cx.stop_propagation(); }
  else if (e.key === "r") view.fetchIssues(cx);
  else if (e.key === "o" && at >= 0) open(view, rows[at].url, cx);
  else if (e.key === "s" && at >= 0 && reached(project.machine)) startWork(view, project, rows[at], cx);
}

function filterRow(view: Factory, t: Theme, all: Issue[]) {
  const { provider, sort, mine } = view.filters;
  const of = (id: string) => all.filter((x) => x.provider === id).length;
  return h_flex().id("issue-filters").flex_none().flex_wrap().gap(6).items_center().pb(8)
    .child(choice(t, "provider-all", `All ${all.length}`, !provider, (_e, cx) => filter(view, { provider: null }, cx)))
    // Object.entries loses the keys' type: they are PROVIDERS' own.
    .children((Object.entries(PROVIDERS) as [Unit["provider"], string][]).map(([id, name]) => choice(t, "provider-" + id, `${name} ${of(id)}`, provider === id, (_e, cx) => filter(view, { provider: id }, cx))))
    .child(div().w(8).flex_none())
    .children(SORTS.map(([id, name]) => choice(t, "sort-" + id, name, sort === id, (_e, cx) => filter(view, { sort: id }, cx))))
    .child(div().w(8).flex_none())
    .child(choice(t, "mine", "Assigned to me", mine, (_e, cx) => filter(view, { mine: !mine }, cx)))
    .child(h_flex().flex_1().min_w(160).child(field(t, "search-field", view.fields.search, view.keyboard.typing === view.fields.search)))
    .child(div().flex_none().text_size(12).text_color(t.muted).child(view.issues.data?.generated ? "updated " + age(view.issues.data.generated) : ""))
    .child(button(t, "issues-refresh", view.issues.refreshing ? "Refreshing…" : "Refresh", (_e, cx) => view.fetchIssues(cx)));
}

/** What went wrong, and what is missing from the list. */
function lines(view: Factory, t: Theme, project: Project, units: Unit[], left: string[]) {
  const line = (id: string, el: NativeElement) => h_flex().id(id).flex_none().gap(8).items_center().px(10).py(4).mb(4).rounded(6).bg(t.raised).text_size(12)
    .child(el.flex_1().min_w(0));
  const { machine } = project, made = view.issues.data?.generated;
  const again = (_e: ClickEvent, cx: Context) => { refresh(); cx.spawn(async (cx) => view.refresh(cx)); };
  return [
    ...(reached(machine) ? [] : [line("issues-away", errorLine(t, `Can't reach ${machine}. ${made ? `The issues are from ${age(made)}, and ` : ""}Start work is off until it is back.`))
      .child(button(t, "issues-again", "Try again", again))]),
    ...[view.issues.unreadable, view.issues.error].filter(Boolean).map((text, i) => line("issues-error-" + i, errorLine(t, text))),
    ...problems(units).map((p, i) => line("problem-" + i, (p.cut ? warnLine : errorLine)(t, p.text))
      .when(p.reconnect, (el) => el.child(button(t, "reconnect-" + i, "Reconnect", (_e, cx) => view.reconnect(p.unit, cx))))),
    ...(left.length ? [line("unknown-me", div().text_color(t.muted).child(`Can't tell who you are in ${left.join(" and ")}: those issues are left out.`))] : []),
  ];
}

function row(view: Factory, t: Theme, x: Issue) {
  const on = x.key === view.selected, status = statusOf(x);
  return v_flex().id("row-" + x.key).flex_none().gap(3).px(10).py(8).border_b(1).border_color(t.border).cursor_pointer()
    .bg(on ? t.selected : t.background).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", stop).on_click((_e, cx) => select(view, x.key, cx))
    .child(div().truncate().child(x.title))
    .child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
      .child(svg(`mods/factory/${x.provider}.svg`).size(12).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(x.ref))
      .when(!!x.priority, (el) => el.child(div().flex_none().child(x.priority)))
      .when(!!status, (el) => el.child(div().flex_none().child(status)))
      .when(!!x.updated, (el) => el.child(div().flex_none().child(age(x.updated)))));
}

// Other people wrote it: no raw HTML, and a link only opens a web page.
const markdown = (view: Factory, id: string, text: string) => TextView.markdown(id, text).raw_html(false).selectable(true).on_link_click((url, cx) => open(view, url, cx));

/** The issue's comments below its description: what is kept, and whether more is on the way or failed. */
function comments(view: Factory, t: Theme, x: Issue) {
  const kept = view.comments.of(x.key), shown = kept?.comments ?? [], busy = view.comments.busy(x.key);
  const line = (id: string, text: string) => div().id(id).text_color(t.muted).child(text);
  const earlier = kept?.comments ? leftOut(kept.total, shown.length) : "";
  const retry = (_e: ClickEvent, cx: Context) => cx.spawn(async (cx) => view.comments.fetch(x, unitOf(view, x), redrawn(view), cx));
  return v_flex().id("issue-comments").gap(12).pt(12).border_t(1).border_color(t.border)
    .when(!!kept?.comments, (el) => el.child(heading(t, commentsTitle(kept.total)).id("comments-title")))
    .when(!!earlier, (el) => el.child(line("comments-left", earlier).text_size(12)))
    // Numbered from the issue's first comment, so a new one doesn't move the others' ids.
    .children(shown.map((c, i) => {
      const n = kept.total - shown.length + i;
      return v_flex().id("comment-" + n).gap(4)
        .child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
          .child(div().min_w(0).truncate().child(c.author))
          .when(!!c.created, (el) => el.child(div().flex_none().child(age(c.created)))))
        .child(markdown(view, `comment-body-${x.key}-${n}`, c.body));
    }))
    .when(!!kept?.error && !busy, (el) => el.child(h_flex().id("comments-error").gap(8).items_center()
      .child(errorLine(t, kept.error).flex_1())
      .child(button(t, "comments-retry", "Try again", retry))))
    .when(busy || (!kept?.comments && !kept?.error), (el) => el.child(line("comments-loading", "Loading comments…")));
}

function details(view: Factory, t: Theme, project: Project, x: Issue | undefined) {
  if (!x) return div().p(16).text_color(t.muted).child("Select an issue to read it.");
  const facts = [["Status", statusOf(x)], ["Type", x.type], ["Priority", x.priority], ["Assignee", x.assignees?.join(", ")],
    ["Labels", x.labels?.join(", ")], ["Updated", x.updated && age(x.updated)]].filter(([, value]) => value);
  return v_flex().p(16).gap(12)
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(x.ref))
      .when(isWeb(x.url), (el) => el.child(button(t, "issue-open", "Open in " + PROVIDERS[x.provider], (_e, cx) => open(view, x.url, cx))))
      .child(button(t, "issue-start", "Start work…", (_e, cx) => startWork(view, project, x, cx), true, !reached(project.machine))))
    .child(div().text_size(20).font_semibold().child(x.title))
    .child(v_flex().gap(2).text_size(12).children(facts.map(([name, value]) => h_flex().gap(8)
      .child(div().w(70).flex_none().text_color(t.muted).child(name))
      .child(div().flex_1().min_w(0).child(value)))))
    .child(x.body?.trim() ? markdown(view, "issue-body-" + x.key, x.body) : div().text_color(t.muted).child("No description."))
    .child(comments(view, t, x));
}

export function issueTab(view: Factory, t: Theme, project: Project) {
  const tab = v_flex().id("issues").flex_1().min_h(0).pt(14);
  if (!sourced(project)) return tab.gap(10)
    .child(div().id("no-source").flex_none().text_color(t.muted).child("This project has no issue source yet. Add a GitHub repository or a Jira project in Setup."))
    .child(h_flex().flex_none().child(button(t, "issues-setup", "Open Setup", (_e, cx) => view.showTab("setup", cx), true)));
  const { data, loaded, refreshing } = view.issues;
  const { units, all, found, rows, left } = listed(view, project);
  const empty = emptyText({ loaded, refreshing, fetched: known(data, project), failed: units.some((u) => u.error), total: all.length });
  const selected = found.find((x) => x.key === view.selected);
  return tab
    .child(filterRow(view, t, all))
    .children(lines(view, t, project, units, left))
    .child(h_flex().flex_1().min_h(0).items_stretch().border_t(1).border_color(t.border)
      .child(v_flex().w(380).flex_none().min_h(0).border_r(1).border_color(t.border)
        .child(v_flex().id("issue-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(view.listScroll)
          .children(rows.length ? rows.map((x) => row(view, t, x)) : [div().id("issue-empty").p(16).text_color(t.muted).child(empty)]))
        .when(found.length > rows.length, (el) => el.child(div().id("issue-cap").flex_none().px(10).py(6).text_size(12).text_color(t.muted)
          .child(`Showing ${rows.length} of ${found.length}: narrow the search or the filters.`))))
      .child(div().id("issue-detail").flex_1().min_w(0).min_h(0).overflow_y_scrollbar().track_scroll(view.detailScroll)
        .child(details(view, t, project, selected))));
}
