// Search: the query and its filters, one rg at a time, the matches by file with their folds, and the keys of the list
// and of its inputs.
import { div, svg } from "gpui-kit";
import type { Context, NativeElement, Task } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import type { InputEvent, InputState } from "gpui-base";
import { theme } from "herdr";
import { searchContent } from "../data/search.ts";
import type { Match, Range, SearchResults } from "../logic/search.ts";
import { LIST_PAD, RowList } from "./list.ts";
import type { Keyboard } from "./list.ts";
import { errorText, wash } from "../../../shared/ui/elements.ts";
import { baseOf, clamp, messageOf, plural } from "../../../shared/ui/text.ts";
import { ICON, clearButton, field, iconButton, note, parentOf, spans, spinner, textInput } from "./ui.ts";
import type { Open, Place } from "./ui.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

type FileRow = { kind: "file"; key: string; path: string; count: number };
type MatchRow = { kind: "match"; key: string; path: string } & Match;
type ResultRow = FileRow | MatchRow;
type Options = { caseSensitive: boolean; wholeWord: boolean; regex: boolean; details: boolean };
type SearchDeps = { place: Readonly<Place>; keyboard: Keyboard; open: Open };

/** Content search waits this long after the last keystroke. */
const SEARCH_DEBOUNCE = 200;
/** A search result's two fixed heights (Task 4's spike): a file row is 6 px above a 22 px row, a
 *  match row is an 18 px row with 1 px of padding each side. */
const RESULT_FILE_H = 28, RESULT_MATCH_H = 20;

export class Search {
  declare d: SearchDeps;
  declare list: RowList;
  declare _resultRows: ResultRow[] | null;
  declare _resultSizes: number[] | null;
  declare resultsRev: number;
  declare opts: Options;
  declare results: SearchResults | null;
  declare searching: boolean;
  declare searchError: string | null;
  declare ssel: number;
  declare collapsed: Set<string>;
  declare seq: number;
  declare searchTimer: Task | null;
  declare searchAgain: boolean;
  declare searchInput: InputState;
  declare includeInput: InputState;
  declare excludeInput: InputState;

  constructor(d: SearchDeps) {
    this.d = d;
    this.list = new RowList("search", d.keyboard,
      { count: () => this.resultRows().length, select: i => (this.ssel = clamp(i, this.resultRows().length - 1)) });
    this._resultRows = null; this._resultSizes = null;  // resultRows() built once per change (P6)
    this.resultsRev = 0;               // bumped when the result set is replaced (T6-01)
    this.opts = { caseSensitive: false, wholeWord: false, regex: false, details: false };
    this.results = null; this.searching = false; this.searchError = null; this.ssel = 0; this.collapsed = new Set(); this.seq = 0;
    this.searchTimer = null; this.searchAgain = false;  // one rg at a time: the latest query waits here
    const research = (cx: Context) => this.scheduleSearch(cx), open = (e: InputEvent, cx: Context) => this.activate(!e.shift, cx);
    this.searchInput = textInput(d.keyboard, "search", "Search", research, open);
    this.includeInput = textInput(d.keyboard, "include", "files to include, e.g. *.ts, src/**", research, open);
    this.excludeInput = textInput(d.keyboard, "exclude", "files to exclude, e.g. *.min.js, dist/**", research, open);
  }

  /** Starts over with `text` as the query. */
  ask(text: string) {
    this.searchInput.set_value(text); this.replaceResults(null);
  }

  /** The list came to show: searches for a query that has no results yet. */
  shown(cx: Context) {
    if (this.searchInput.value() && !this.results) this.scheduleSearch(cx);
  }

  /** Forgets the results, which are of the folder the panel left. */
  reset() {
    this.replaceResults(null); this.ssel = 0;
  }

  scheduleSearch(cx: Context) {
    this.seq++;
    this.searchTimer?.cancel();
    this.searchTimer = null;
    // exec has no cancel handle: while rg runs, keep only the latest query and start it when it settles.
    if (this.searching) { this.searchAgain = true; return; }
    this.searchTimer = cx.timer.after(SEARCH_DEBOUNCE, cx => { this.searchTimer = null; this.runSearch(cx); });
  }

  runSearch(cx: Context) {
    const seq = this.seq;
    const query = this.searchInput.value(), root = this.d.place.root, on = this.d.place.on;
    if (!query || !root) { this.replaceResults(null); this.searching = false; this.searchError = null; this.searchAgain = false; cx.notify(); return; }
    this.searching = true; this.searchError = null; this.searchAgain = false;
    cx.notify();
    const opts = { ...this.opts, include: this.includeInput.value(), exclude: this.excludeInput.value() };
    cx.spawn(async cx => {
      try {
        const results = await searchContent(root, on, query, opts);
        if (seq === this.seq) { this.replaceResults(results); this.ssel = 0; this.collapsed = new Set(); this.list.scroll.scroll_to_item(0); }
      } catch (e) { if (seq === this.seq) { this.replaceResults(null); this.searchError = messageOf(e); } }
      finally {
        if (this.searchAgain) { this.searchAgain = false; this.runSearch(cx); return; }
        this.searching = false;
        cx.notify();
      }
    });
  }

  /** Forgets the built result rows (P6): every change of the results or their folds calls this. */
  invalidateResultRows() {
    this._resultRows = null;
    this._resultSizes = null;
  }

  /** Replaces the result set: new results, an error, a clear, or another root. The rows' keys carry
   *  a new revision, so a click already pressed against the old rows resolves to nothing instead of
   *  a different match that took the same position (T6-01). Folds keep the revision, since they do
   *  not change which result a row shows. */
  replaceResults(results: SearchResults | null) {
    this.results = results;
    this.resultsRev++;
    this.invalidateResultRows();
  }

  /** The result rows, built once per change of the results or their folds (P6). Each row carries
   *  the key its virtual list's `on_item_click` reports: a file row, then its match rows. */
  resultRows() {
    if (this._resultRows) return this._resultRows;
    const out: ResultRow[] = [];
    for (const f of this.results?.files ?? []) {
      const matches = f.matches, open = !this.collapsed.has(f.path);
      out.push({ kind: "file", key: `f:${this.resultsRev}:${f.path}`, path: f.path, count: matches.length });
      for (let n = 0; open && n < matches.length; n++) {
        out.push({ kind: "match", path: f.path, ...matches[n], key: `m:${this.resultsRev}:${f.path}:${n}` });
      }
    }
    return (this._resultRows = out);
  }

  /** The result rows' heights for their virtual list, one per row and built with them: a match row
   *  is shorter than a file row, so the list cannot take a single height. */
  resultSizes() {
    if (this._resultSizes) return this._resultSizes;
    const rows = this.resultRows(), sizes = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) sizes[i] = rows[i].kind === "file" ? RESULT_FILE_H : RESULT_MATCH_H;
    return (this._resultSizes = sizes);
  }

  toggleOpt(name: keyof Options, cx: Context) {
    this.opts[name] = !this.opts[name];
    if (name !== "details") this.scheduleSearch(cx);
  }

  // ---- keys ----

  /** A key on the results, which have the keyboard. → took it. */
  key(k: string, cx: Context) {
    if (this.list.moveKey(k, this.ssel)) return true;
    switch (k) {
      case "enter": case "l": case "right": this.activate(true, cx); break;
      case "o": this.activate(false, cx); break;
      default: return false;
    }
    return true;
  }

  /** A key while one of the inputs has the keyboard; Esc is the panel's. → took it. */
  typingKey(k: string, cx: Context) {
    if (this.list.typingKey(k, this.ssel)) return true;
    switch (k) {
      case "alt-c": this.toggleOpt("caseSensitive", cx); break;
      case "alt-w": this.toggleOpt("wholeWord", cx); break;
      case "alt-r": this.toggleOpt("regex", cx); break;
      default: return false;
    }
    return true;
  }

  /** Enter on the selected row: a file row folds, a match opens. */
  activate(focus: boolean, cx: Context) {
    const row = this.resultRows()[this.ssel];
    if (!row) return;
    if (row.kind === "file") this.collapse(row.path);
    else this.d.open(row.path, focus, cx, row);
  }

  collapse(path: string) {
    if (this.collapsed.has(path)) this.collapsed.delete(path); else this.collapsed.add(path);
    this.invalidateResultRows();
    const rows = this.resultRows();
    this.ssel = clamp(rows.findIndex(r => r.kind === "file" && r.path === path), rows.length - 1);
  }

  // ---- view ----

  /** The count line, when there is one, then the results. */
  draw(t: Theme, active: boolean) {
    const body: NativeElement[] = [];
    const res = this.results, rows = this.resultRows();
    if (!this.searchError && res && (rows.length || res.truncated)) {
      const n = (count: number, one: string) => plural(count, one, undefined, count.toLocaleString());
      body.push(div().flex_none().px(8).py(4).text_size(11).text_color(t.muted).border_b(1).border_color(t.border)
        .child(`${n(res.total, "result")} in ${n(res.files.length, "file")}${res.truncated ? " (results truncated)" : ""}`));
    }
    body.push(v_flex().id("herdr-explorer-results").flex_1().min_h(0)
      .when(Boolean(this.searchError), el => el.child(errorText(t, this.searchError).p(8).text_size(12)))
      .when(!this.searchError && res && !res.total, el => el.child(note("No results", t)))
      .when(!this.searchError && rows.length > 0, el => el.child(this.resultList(rows, t, active))));
    return body;
  }

  /** The search result rows as a virtual list of two heights: a file row, then its match rows. */
  resultList(rows: ResultRow[], t: Theme, active: boolean) {
    return this.list.draw(div().relative().flex_1().min_h(0).pb(LIST_PAD), {
      rows, sizes: this.resultSizes(),
      onClick: (key, cx) => this.clickResult(key, cx),
      build: range => rows.slice(range.start, range.end)
        .map((r, n) => this.resultRow(r, range.start + n, t, active)),
    });
  }

  /** A search result row's click, from its virtual list's `on_item_click` (keyed by row). */
  clickResult(key: string, cx: Context) {
    this.d.keyboard.jump = this.d.keyboard.pending = null;
    const rows = this.resultRows(), i = rows.findIndex(r => r.key === key);
    if (i < 0) return;
    this.ssel = i;
    const row = rows[i];
    if (row.kind === "file") this.collapse(row.path); else this.d.open(row.path, true, cx, row);
    cx.notify();
  }

  resultRow(r: ResultRow, i: number, t: Theme, active: boolean) {
    const selected = i === this.ssel;
    const base = h_flex().id(`result-${i}`).w_full().flex_none().items_center().gap(4).cursor_pointer()
      .when(selected, el => el.bg(active ? t.selected : t.hover)).when(!selected, el => el.hover(s => s.bg(t.hover)));
    if (r.kind === "file") {
      const open = !this.collapsed.has(r.path), dir = parentOf(r.path);
      return div().w_full().flex_none().pt(6).child(base.h(22).px(8)
        .drag_paths([`${this.d.place.root}/${r.path}`], { on: this.d.place.on })
        .tooltip(r.path)
        .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.muted))
        .child(svg(ICON("file")).size(14).flex_none().text_color(t.muted))
        .child(h_flex().flex_1().min_w(0).items_center().overflow_hidden().text_size(12)
          .child(div().flex_none().text_color(t.foreground).child(baseOf(r.path)))
          .when(Boolean(dir), el => el.child(div().ml(6).min_w(0).truncate().text_size(11).text_color(t.muted).child(dir))))
        .child(div().flex_none().px(6).rounded(999).bg(wash(t.hover, 0.8) ?? t.hover).text_size(10).text_color(t.muted).child(String(r.count))));
    }
    // Like Orca: the indent goes, and at most 26 characters before the match stay.
    const first = r.ranges[0]?.[0] ?? 0;
    let before = r.text.slice(0, first).trimStart();
    if (before.length > 26) before = "…" + before.slice(before.length - 26);
    const shown = before + r.text.slice(first), shift = before.length - first;
    const ranges = r.ranges.map(([s, e]): Range => [Math.max(0, s + shift), Math.max(0, e + shift)]);
    return base.min_h(18).py(1).pl(28).pr(8)
      .child(div().flex_none().text_size(10).text_color(t.muted).child(String(r.line)))
      .child(div().flex_1().min_w(0).overflow_hidden().text_size(12).child(spans(shown, ranges, t, t.muted)));
  }

  /** Match case, whole word, regex: icons inside the search field. */
  toggleButton(id: string, icon: string, on: boolean, about: string, fn: (cx: Context) => void) {
    const t = theme() as Theme;
    return h_flex().id(id).size(18).flex_none().items_center().justify_center().rounded(4).cursor_pointer()
      .when(on, el => el.bg(t.selected).text_color(t.foreground))
      .when(!on, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(about)
      .on_click((_e, cx) => { fn(cx); cx.notify(); })
      .child(svg(ICON(icon)).size(14));
  }

  searchField(t: Theme) {
    const o = this.opts, extra: NativeElement[] = [];
    if (this.searching) extra.push(spinner(t));
    if (this.searchInput.value()) extra.push(clearButton("search-clear", "Clear search", cx => {
      this.searchInput.set_value(""); this.replaceResults(null); this.searchError = null; this.scheduleSearch(cx);
    }, t));
    extra.push(
      this.toggleButton("opt-case", "case-sensitive", o.caseSensitive, "Match Case (alt-c)", cx => this.toggleOpt("caseSensitive", cx)),
      this.toggleButton("opt-word", "whole-word", o.wholeWord, "Match Whole Word (alt-w)", cx => this.toggleOpt("wholeWord", cx)),
      this.toggleButton("opt-regex", "regex", o.regex, "Use Regular Expression (alt-r)", cx => this.toggleOpt("regex", cx)),
    );
    return field(this.searchInput, this.d.keyboard.typing === "search", "search", t, extra);
  }

  /** Files to include / exclude, folded behind the ellipsis like Orca's search details. */
  searchFilters(t: Theme) {
    const active = +Boolean(this.includeInput.value().trim()) + +Boolean(this.excludeInput.value().trim());
    const label = (text: string) => div().text_size(11).text_color(t.muted).child(text);
    return v_flex().flex_none()
      .child(h_flex().h(24).gap(4).items_center()
        .child(div().flex_1().min_w(0).when(this.opts.details, el => el.child(label("files to include"))))
        .when(active > 0, el => el.child(div().flex_none().text_size(11).text_color(t.muted).child(`${active} active`)))
        .child(iconButton("opt-details", "ellipsis", "Toggle search details", cx => this.toggleOpt("details", cx), t)))
      .when(this.opts.details, el => el.child(v_flex().gap(8).pb(8).pt(4)
        .child(field(this.includeInput, this.d.keyboard.typing === "include", null, t, null, 28))
        .child(v_flex().gap(4).child(label("files to exclude")).child(field(this.excludeInput, this.d.keyboard.typing === "exclude", null, t, null, 28)))));
  }
}
