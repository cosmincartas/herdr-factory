// The Issues tab of a project: one filter row, the list, and the selected issue beside it.
// main.ts reads the issues of every machine, and says when the comments are to be asked for again.

import { div, svg } from "gpui-kit";
import type { ClickEvent, Context, KeyEvent, NativeElement } from "gpui-kit";
import { h_flex, v_flex, TextView, ScrollHandle } from "gpui-base";
import type { InputState } from "gpui-base";
import type { Machines } from "../data/machines.ts";
import type { Project } from "../logic/projects.ts";
import { PROVIDERS, age, commentsTitle, emptyText, isWeb, issuesOf, known, leftOut, matches, ordered, problems, sourced, statusOf, unitsOf, unknownMe } from "../logic/issues.ts";
import { reached, refresh } from "../../../shared/runs/store.ts";
import type { Issue, Provider, Unit } from "../../../shared/issues/contract.ts";
import { errorLine, heading, warnLine } from "../../../shared/runs/ui.ts";
import type { Theme } from "../../../shared/runs/ui.ts";
import { button, choice, field, stop } from "./ui.ts";
import type { Keyboard } from "./ui.ts";

const MAX_ROWS = 200; // a plain scroll area: past this, narrow the filters
const SORTS = [["recent", "Recently updated"], ["status", "By status"]];

/** What the page gets from the screen. */
type Deps = {
  keyboard: Keyboard;
  machines: Machines;
  project: () => Project | null; // the shown one, also outside a draw: comments that arrive later, keys, Escape
  showing: () => boolean; // its Issues tab is the one on screen: only then comments are asked for and Escape empties the search
  refresh: (cx: Context) => Promise<void>; // Try again, when a machine is away
  start: (project: Project, issue: Issue | null, cx: Context) => void; // Start work
  setup: (cx: Context) => void; // the project's Setup
  dismiss: () => void; // a login terminal opened: the screen would cover it
};

/** What the page knows, does and draws. */
export class Issues {
  declare d: Deps;
  declare filters: { provider: Provider | null; sort: string; mine: boolean };
  declare selected: string | null;
  declare search: InputState;
  declare listScroll: ScrollHandle;
  declare detailScroll: ScrollHandle;

  constructor(d: Deps) {
    this.d = d;
    this.filters = { provider: null, sort: "recent", mine: false };
    this.selected = null; // the selected issue's key
    this.search = d.keyboard.input("Search title, reference, label, person, status…", (cx) => { d.keyboard.leave(); cx.notify(); }); // nothing to store: the keys go to the list
    this.listScroll = ScrollHandle.new();
    this.detailScroll = ScrollHandle.new();
    this.search.on("change", (_e, cx) => { this.listScroll.scroll_to_item(0); cx.notify(); });
  }

  /** What is kept of the shown project's machine. */
  at() { return this.d.machines.at(this.d.project()?.machine ?? null); }

  /** The screen goes to another page. */
  left() {
    this.search.set_value("");
    this.filters.provider = null;
    this.selected = null;
    this.listScroll.scroll_to_item(0);
  }

  /** One step of Escape: the search field, then, while the tab shows, the search's text. → whether it took it. */
  escape(): boolean {
    if (this.d.keyboard.reset(this.search)) return true;
    if (this.d.showing() && this.d.project() && this.search.value()) { this.search.set_value(""); return true; }
    return false;
  }

  fetchIssues(cx: Context) {
    const { store, issues } = this.at();
    if (store.error || !reached(store.machine)) return;
    cx.spawn(async (cx) => issues.refresh(store.projects, () => this.redrawn()(cx)));
  }

  reconnect(unit: Unit, cx: Context) {
    cx.spawn(async (cx) => {
      if (await this.at().issues.reconnect(unit)) this.d.dismiss(); // the screen covers the terminal
      else cx.notify();
    });
  }

  /** The project's issues, those the filters keep in their order, and the rows that are drawn. */
  listed(project: Project) {
    const units = unitsOf(this.at().issues.data, project), all = issuesOf(units);
    const { provider, sort, mine } = this.filters, words = this.search.value();
    const found = ordered(matches(all, { provider, mine, words }), sort);
    const left = mine ? unknownMe(matches(all, { provider, words })) : [];
    return { units, all, found, rows: found.slice(0, MAX_ROWS), left };
  }

  /** The unit the issue came from: the helper takes its login. */
  unitOf(x: Issue) { return unitsOf(this.at().issues.data, this.d.project()).find((u) => u.issues.some((i) => i.key === x.key))?.id; }

  /** What the comment store calls when a fetch starts and ends; the issue may have changed meanwhile. */
  redrawn() { return (cx: Context) => { this.readComments(cx); cx.notify(); }; }

  /** Has the comments of the issue on screen fetched when they should be. `opened`: it was just selected. */
  readComments(cx: Context, opened = false) {
    const project = this.d.project();
    if (!this.d.showing() || !project) return;
    const x = issuesOf(unitsOf(this.at().issues.data, project)).find((i) => i.key === this.selected);
    if (x) this.at().comments.see(x, this.unitOf(x), opened, this.redrawn(), cx);
  }

  select(key: string, cx: Context) {
    this.d.keyboard.leave();
    const opened = key !== this.selected;
    if (opened) this.detailScroll.scroll_to_item(0);
    this.selected = key;
    if (opened) this.readComments(cx, true);
    cx.notify();
  }

  filter(change: Partial<Issues["filters"]>, cx: Context) {
    Object.assign(this.filters, change);
    this.listScroll.scroll_to_item(0);
    cx.notify();
  }

  open(url: string | null, cx: Context) {
    cx.spawn(async (cx) => { await this.at().issues.browse(url); cx.notify(); });
  }

  /** A key on the tab; main.ts has seen that nothing else wants it. */
  key(e: KeyEvent, cx: Context) {
    const project = this.d.project();
    const { rows } = this.listed(project), at = rows.findIndex((x) => x.key === this.selected);
    const go = (i: number) => {
      if (!rows.length) return;
      const next = Math.max(0, Math.min(rows.length - 1, i));
      this.select(rows[next].key, cx);
      this.listScroll.scroll_to_item(next);
    };
    if (e.key === "down" || e.key === "j") go(at + 1);
    else if (e.key === "up" || e.key === "k") go(at - 1);
    else if (e.key === "/") { this.search.focus(); cx.stop_propagation(); }
    else if (e.key === "r") this.fetchIssues(cx);
    else if (e.key === "o" && at >= 0) this.open(rows[at].url, cx);
    else if (e.key === "s" && at >= 0 && reached(project.machine)) this.d.start(project, rows[at], cx);
  }

  filterRow(t: Theme, all: Issue[]) {
    const { provider, sort, mine } = this.filters;
    const of = (id: string) => all.filter((x) => x.provider === id).length;
    return h_flex().id("issue-filters").flex_none().flex_wrap().gap(6).items_center().pb(8)
      .child(choice(t, "provider-all", `All ${all.length}`, !provider, (_e, cx) => this.filter({ provider: null }, cx)))
      // Object.entries loses the keys' type: they are PROVIDERS' own.
      .children((Object.entries(PROVIDERS) as [Unit["provider"], string][]).map(([id, name]) => choice(t, "provider-" + id, `${name} ${of(id)}`, provider === id, (_e, cx) => this.filter({ provider: id }, cx))))
      .child(div().w(8).flex_none())
      .children(SORTS.map(([id, name]) => choice(t, "sort-" + id, name, sort === id, (_e, cx) => this.filter({ sort: id }, cx))))
      .child(div().w(8).flex_none())
      .child(choice(t, "mine", "Assigned to me", mine, (_e, cx) => this.filter({ mine: !mine }, cx)))
      .child(h_flex().flex_1().min_w(160).child(field(t, "search-field", this.search, this.d.keyboard.typing === this.search)))
      .child(div().flex_none().text_size(12).text_color(t.muted).child(this.at().issues.data?.generated ? "updated " + age(this.at().issues.data.generated) : ""))
      .child(button(t, "issues-refresh", this.at().issues.refreshing ? "Refreshing…" : "Refresh", (_e, cx) => this.fetchIssues(cx)));
  }

  /** What went wrong, and what is missing from the list. */
  lines(t: Theme, project: Project, units: Unit[], left: string[]) {
    const line = (id: string, el: NativeElement) => h_flex().id(id).flex_none().gap(8).items_center().px(10).py(4).mb(4).rounded(6).bg(t.raised).text_size(12)
      .child(el.flex_1().min_w(0));
    const { machine } = project, made = this.at().issues.data?.generated;
    const again = (_e: ClickEvent, cx: Context) => { refresh(); cx.spawn(async (cx) => this.d.refresh(cx)); };
    return [
      ...(reached(machine) ? [] : [line("issues-away", errorLine(t, `Can't reach ${machine}. ${made ? `The issues are from ${age(made)}, and ` : ""}Start work is off until it is back.`))
        .child(button(t, "issues-again", "Try again", again))]),
      ...[this.at().issues.unreadable, this.at().issues.error].filter(Boolean).map((text, i) => line("issues-error-" + i, errorLine(t, text))),
      ...problems(units).map((p, i) => line("problem-" + i, (p.cut ? warnLine : errorLine)(t, p.text))
        .when(p.reconnect, (el) => el.child(button(t, "reconnect-" + i, "Reconnect", (_e, cx) => this.reconnect(p.unit, cx))))),
      ...(left.length ? [line("unknown-me", div().text_color(t.muted).child(`Can't tell who you are in ${left.join(" and ")}: those issues are left out.`))] : []),
    ];
  }

  row(t: Theme, x: Issue) {
    const on = x.key === this.selected, status = statusOf(x);
    return v_flex().id("row-" + x.key).flex_none().gap(3).px(10).py(8).border_b(1).border_color(t.border).cursor_pointer()
      .bg(on ? t.selected : t.background).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", stop).on_click((_e, cx) => this.select(x.key, cx))
      .child(div().truncate().child(x.title))
      .child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
        .child(svg(`mods/factory/${x.provider}.svg`).size(12).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(x.ref))
        .when(!!x.priority, (el) => el.child(div().flex_none().child(x.priority)))
        .when(!!status, (el) => el.child(div().flex_none().child(status)))
        .when(!!x.updated, (el) => el.child(div().flex_none().child(age(x.updated)))));
  }

  // Other people wrote it: no raw HTML, and a link only opens a web page.
  markdown(id: string, text: string) { return TextView.markdown(id, text).raw_html(false).selectable(true).on_link_click((url, cx) => this.open(url, cx)); }

  /** The issue's comments below its description: what is kept, and whether more is on the way or failed. */
  comments(t: Theme, x: Issue) {
    const kept = this.at().comments.of(x.key), shown = kept?.comments ?? [], busy = this.at().comments.busy(x.key);
    const line = (id: string, text: string) => div().id(id).text_color(t.muted).child(text);
    const earlier = kept?.comments ? leftOut(kept.total, shown.length) : "";
    const retry = (_e: ClickEvent, cx: Context) => cx.spawn(async (cx) => this.at().comments.fetch(x, this.unitOf(x), this.redrawn(), cx));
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
          .child(this.markdown(`comment-body-${x.key}-${n}`, c.body));
      }))
      .when(!!kept?.error && !busy, (el) => el.child(h_flex().id("comments-error").gap(8).items_center()
        .child(errorLine(t, kept.error).flex_1())
        .child(button(t, "comments-retry", "Try again", retry))))
      .when(busy || (!kept?.comments && !kept?.error), (el) => el.child(line("comments-loading", "Loading comments…")));
  }

  details(t: Theme, project: Project, x: Issue | undefined) {
    if (!x) return div().p(16).text_color(t.muted).child("Select an issue to read it.");
    const facts = [["Status", statusOf(x)], ["Type", x.type], ["Priority", x.priority], ["Assignee", x.assignees?.join(", ")],
      ["Labels", x.labels?.join(", ")], ["Updated", x.updated && age(x.updated)]].filter(([, value]) => value);
    return v_flex().p(16).gap(12)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(x.ref))
        .when(isWeb(x.url), (el) => el.child(button(t, "issue-open", "Open in " + PROVIDERS[x.provider], (_e, cx) => this.open(x.url, cx))))
        .child(button(t, "issue-start", "Start work…", (_e, cx) => this.d.start(project, x, cx), true, !reached(project.machine))))
      .child(div().text_size(20).font_semibold().child(x.title))
      .child(v_flex().gap(2).text_size(12).children(facts.map(([name, value]) => h_flex().gap(8)
        .child(div().w(70).flex_none().text_color(t.muted).child(name))
        .child(div().flex_1().min_w(0).child(value)))))
      .child(x.body?.trim() ? this.markdown("issue-body-" + x.key, x.body) : div().text_color(t.muted).child("No description."))
      .child(this.comments(t, x));
  }

  draw(t: Theme, project: Project): NativeElement {
    const tab = v_flex().id("issues").flex_1().min_h(0).pt(14);
    if (!sourced(project)) return tab.gap(10)
      .child(div().id("no-source").flex_none().text_color(t.muted).child("This project has no issue source yet. Add a GitHub repository or a Jira project in Setup."))
      .child(h_flex().flex_none().child(button(t, "issues-setup", "Open Setup", (_e, cx) => this.d.setup(cx), true)));
    const { data, loaded, refreshing } = this.at().issues;
    const { units, all, found, rows, left } = this.listed(project);
    const empty = emptyText({ loaded, refreshing, fetched: known(data, project), failed: units.some((u) => u.error), total: all.length });
    const selected = found.find((x) => x.key === this.selected);
    return tab
      .child(this.filterRow(t, all))
      .children(this.lines(t, project, units, left))
      .child(h_flex().flex_1().min_h(0).items_stretch().border_t(1).border_color(t.border)
        .child(v_flex().w(380).flex_none().min_h(0).border_r(1).border_color(t.border)
          .child(v_flex().id("issue-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.listScroll)
            .children(rows.length ? rows.map((x) => this.row(t, x)) : [div().id("issue-empty").p(16).text_color(t.muted).child(empty)]))
          .when(found.length > rows.length, (el) => el.child(div().id("issue-cap").flex_none().px(10).py(6).text_size(12).text_color(t.muted)
            .child(`Showing ${rows.length} of ${found.length}: narrow the search or the filters.`))))
        .child(div().id("issue-detail").flex_1().min_w(0).min_h(0).overflow_y_scrollbar().track_scroll(this.detailScroll)
          .child(this.details(t, project, selected))));
  }
}
