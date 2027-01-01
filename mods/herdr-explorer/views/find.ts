// Find files: the checkout's file list, the query's matches shown as a tree with its folds, and the keys of that list
// and of its input.
import { div } from "gpui-kit";
import type { Context, FocusHandle, NativeElement } from "gpui-kit";
import { v_flex } from "gpui-base";
import type { InputState } from "gpui-base";
import { listFiles } from "../data/search.ts";
import { isMarkdown } from "../data/preview.ts";
import { findFiles, MAX_FILE_RESULTS } from "../logic/search.ts";
import type { FileMatch, Range } from "../logic/search.ts";
import { LIST_PAD, RowList, nodeRow } from "./list.ts";
import type { Git, Keyboard, Row } from "./list.ts";
import { clamp, messageOf } from "../../../shared/ui/text.ts";
import { ROW_H, clearButton, field, note, parentOf, placeKey, spinner, textInput } from "./ui.ts";
import type { Open, Place } from "./ui.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

/** Find files' list of a checkout. */
type Files = { key: string | null; paths: string[]; stale: boolean; loading: boolean; error?: string };
/** Find files matches by folder. */
type Folder = { dirs: Map<string, Folder>; files: FileMatch[] };
type FindDeps = {
  place: Readonly<Place>;
  keyboard: Keyboard;
  /** The panel's focus: the clear button gives the keyboard back to it. */
  focus: FocusHandle;
  open: Open;
  preview: (rel: string) => void;
  /** The marks the rows show. */
  git: () => Git;
};

export class FindFiles {
  declare d: FindDeps;
  declare list: RowList;
  declare files: Files;
  declare findQuery: string;
  declare found: FileMatch[];
  declare fsel: number;
  declare frows: Row[];
  declare fclosed: Set<string>;
  declare fqFor: string | null;
  declare findInput: InputState;

  constructor(d: FindDeps) {
    this.d = d;
    this.list = new RowList("find", d.keyboard,
      { count: () => this.frows.length, select: i => (this.fsel = clamp(i, this.frows.length - 1)) });
    this.files = { key: null, paths: [], stale: true, loading: false };
    this.findQuery = ""; this.found = []; this.fsel = 0;
    this.frows = []; this.fclosed = new Set(); this.fqFor = null;  // Find files matches, shown as a tree
    this.findInput = textInput(d.keyboard, "find", "Find files", cx => {
      this.findQuery = this.findInput.value();
      this.ensureFiles(cx); this.filterFiles();
    }, (e, cx) => this.activate(!e.shift, cx));
  }

  /** The folder's files changed, or may have: the list is out of date. With a `cx`, a query that shows loads it again. */
  stale(cx?: Context) {
    this.files.stale = true;
    if (cx && this.findQuery) this.ensureFiles(cx);
  }

  /** Filters by `text`. */
  ask(text: string) {
    this.findInput.set_value(text); this.findQuery = text; this.filterFiles();
  }

  clearFind() {
    this.findInput.set_value(""); this.findQuery = ""; this.found = []; this.frows = []; this.fqFor = null;
  }

  /** Forgets the matches, which are of the folder the panel left. */
  reset() {
    this.found = []; this.frows = []; this.fsel = 0;
  }

  // ---- the matches ----

  /** Loads the checkout's file list if it is missing or something changed since. */
  ensureFiles(cx: Context) {
    if (!this.d.place.root) return;
    const key = placeKey(this.d.place.root, this.d.place.on);
    if (this.files.key !== key) this.files = { key, paths: [], stale: true, loading: false };
    if (!this.files.stale || this.files.loading) return;
    const files = this.files, root = this.d.place.root, on = this.d.place.on;
    files.loading = true;
    cx.spawn(async cx => {
      try { const paths = await listFiles(root, on); if (this.files === files) { files.paths = paths; files.stale = false; } }
      catch (e) { if (this.files === files) files.error = messageOf(e); }
      finally { files.loading = false; if (this.files === files) this.filterFiles(); cx.notify(); }
    });
  }

  /** Matches the query again. A new query unfolds everything and selects the best match;
   *  a new file list (a refresh) keeps the folds and the selected row. */
  filterFiles() {
    this.found = findFiles(this.findQuery, this.files.paths);
    const fresh = this.fqFor !== this.findQuery, was = this.frows[this.fsel]?.path;
    if (fresh) { this.fqFor = this.findQuery; this.fclosed = new Set(); }
    this.buildFiltered();
    const keep = fresh ? -1 : this.frows.findIndex(r => r.path === was);
    this.fsel = keep >= 0 ? keep : Math.max(0, this.frows.findIndex(r => r.path === this.found[0]?.path));
  }

  /** Find files matches as a tree, like Orca's name filter: their folders, folders first. */
  buildFiltered() {
    const top: Folder = { dirs: new Map(), files: [] };
    for (const f of this.found) {
      const parts = f.path.split("/");
      let node = top;
      for (const name of parts.slice(0, -1)) {
        if (!node.dirs.has(name)) node.dirs.set(name, { dirs: new Map(), files: [] });
        node = node.dirs.get(name);
      }
      node.files.push(f);
    }
    const out: Row[] = [];
    const walk = (node: Folder, rel: string, depth: number) => {
      for (const [name, child] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
        const path = rel ? `${rel}/${name}` : name;
        out.push({ path, name, depth, dir: true });
        if (!this.fclosed.has(path)) walk(child, path, depth + 1);
      }
      for (const f of [...node.files].sort((a, b) => a.path.localeCompare(b.path))) {
        const base = f.path.lastIndexOf("/") + 1;
        // Matched letters in the name, runs of neighbours joined: [[start, end]].
        const hits: Range[] = [];
        for (const h of f.hits) if (h >= base) {
          const last = hits[hits.length - 1];
          if (last && last[1] === h - base) last[1]++; else hits.push([h - base, h - base + 1]);
        }
        out.push({ path: f.path, name: f.path.slice(base), depth, dir: false, hits });
      }
    };
    walk(top, "", 0);
    this.frows = out;
  }

  /** Folds or unfolds a folder among the Find files matches, keeping it selected. */
  toggleFiltered(path: string) {
    if (this.fclosed.has(path)) this.fclosed.delete(path); else this.fclosed.add(path);
    this.buildFiltered();
    this.fsel = clamp(this.frows.findIndex(r => r.path === path), this.frows.length - 1);
  }

  // ---- keys ----

  /** A key on the matches, which have the keyboard. → took it. */
  key(k: string, cx: Context) {
    if (this.list.moveKey(k, this.fsel)) return true;
    switch (k) {
      case "enter": case "l": case "right": this.activate(true, cx); break;
      case "o": this.activate(false, cx); break;
      case "p": {
        const r = this.frows[this.fsel];
        if (r && !r.dir && isMarkdown(r.name)) this.d.preview(r.path); else return false;
        break;
      }
      case "h": case "left": {
        const r = this.frows[this.fsel];
        if (r?.dir && !this.fclosed.has(r.path)) this.toggleFiltered(r.path);
        else if (r && parentOf(r.path)) this.fsel = clamp(this.frows.findIndex(x => x.path === parentOf(r.path)), this.frows.length - 1);
        else return false;
        break;
      }
      default: return false;
    }
    return true;
  }

  /** A key while the input has the keyboard; Esc is the panel's. → took it. */
  typingKey(k: string) {
    return this.list.typingKey(k, this.fsel);
  }

  /** Enter on the selected row: a folder folds, a file opens. */
  activate(focus: boolean, cx: Context) {
    const r = this.frows[this.fsel];
    if (r?.dir) this.toggleFiltered(r.path);
    else if (r) this.d.open(r.path, focus, cx);
  }

  // ---- view ----

  findField(t: Theme) {
    const extra: NativeElement[] = [];
    if (this.findQuery && this.files.loading) extra.push(spinner(t));
    if (this.findQuery) extra.push(clearButton("find-clear", "Clear file filter", () => { this.clearFind(); this.d.focus.focus(); }, t));
    return field(this.findInput, this.d.keyboard.typing === "find", "list-filter", t, extra);
  }

  /** The note above the rows, or null. */
  listNote() {
    return this.files.error ? this.files.error
      : this.frows.length ? (this.found.length >= MAX_FILE_RESULTS ? `Best ${MAX_FILE_RESULTS} matches: keep typing` : null)
      : this.files.loading ? "Listing files…" : "No files match this filter";
  }

  /** The note and the matches. */
  draw(t: Theme, active: boolean) {
    const text = this.listNote();
    return v_flex().id("herdr-explorer-found").flex_1().min_h(0)
      .when(Boolean(text), el => el.child(note(text, t, this.files.error ? t.blocked : null)))
      .child(this.rowList(t, active));
  }

  /** The rows as a virtual list: only the visible range is built (P2). */
  rowList(t: Theme, active: boolean) {
    const rows = this.frows;
    return this.list.draw(div().relative().flex_1().min_h(0).px(4).py(LIST_PAD), {
      rows, sizes: ROW_H,
      onClick: (key, cx) => this.clickFound(key, cx),
      build: range => {
        const git = this.d.git();
        return rows.slice(range.start, range.end).map((r, n) => this.foundRow(r, range.start + n, t, active, git));
      },
    });
  }

  foundRow(r: Row, i: number, t: Theme, active: boolean, git: Git) {
    return nodeRow(r, {
      id: `found-${r.path}`, open: r.dir && !this.fclosed.has(r.path), selected: i === this.fsel, active, hits: r.hits,
      label: this.list.labelFor(i), jumping: this.list.jumping(),
    }, this.d.place, git, t);
  }

  /** A Find files row's click, from its virtual list's `on_item_click` (keyed by row path). */
  clickFound(path: string, cx: Context) {
    this.d.keyboard.jump = this.d.keyboard.pending = null;
    const i = this.frows.findIndex(r => r.path === path);
    if (i < 0) return;
    const row = this.frows[i];
    this.fsel = i;
    if (row.dir) this.toggleFiltered(path); else if (this.list.onEye(row)) this.d.preview(path); else this.d.open(path, true, cx);
    cx.notify();
  }
}
