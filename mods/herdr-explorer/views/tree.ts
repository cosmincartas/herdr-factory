// The tree: the folders that are open and their listings, git marks, the cursor, each folder's remembered folds, and
// the tree's keys and rows.
import { div } from "gpui-kit";
import type { Context, FocusHandle, NativeElement } from "gpui-kit";
import { v_flex } from "gpui-base";
import { listFolder, gitTop, gitMarks, TOTAL } from "../data/listing.ts";
import type { Entry, Mark } from "../data/listing.ts";
import { isMarkdown } from "../data/preview.ts";
import { LIST_PAD, NEW_ROW, RowList, nodeRow } from "./list.ts";
import type { Keyboard, Row } from "./list.ts";
import { ROW_H, folderAt, message, note, parentOf, placeKey } from "./ui.ts";
import type { Open, Place, Theme } from "./ui.ts";

/** Where a name is being typed, for its row. */
type Editing = { kind: "new"; parent: string } | { kind: "rename"; path: string };
type TreeDeps = {
  place: Readonly<Place>;
  keyboard: Pick<Keyboard, "pending" | "jump">;
  /** The panel's focus. */
  focus: FocusHandle;
  open: Open;
  preview: (rel: string) => void;
  /** The folder's files changed, or may have (a remote space): Find files' list is out of date. With a `cx`, Find files
   *  loads it again when it shows a query. */
  stale: (cx?: Context) => void;
  /** The name being typed, and what a, r and d start. */
  edit: {
    at: () => Editing | null;
    draw: (r: Row, t: Theme) => NativeElement;
    create: (row: Row | null, cx: Context) => void;
    rename: (row: Row | undefined) => void;
    remove: (row: Row | undefined, cx: Context) => void;
  };
};

/** How many folders one refresh lists at once (remote spaces list slower). */
const LIST_PARALLEL = 8;

/** The folder holding `path`; unlike parentOf, "/top.js" sits in "/" and not in "". */
const dirOf = (path: string) => { const at = path.lastIndexOf("/"); return at > 0 ? path.slice(0, at) : at === 0 ? "/" : ""; };

/** Lists these folders (relative to `root`, "" for the root) at most LIST_PARALLEL at a time.
 *  Resolves with { entries: Map rel -> entries, failed: [rel], error }; the root's failure rejects
 *  and `error` stays null, and only once every listing already started has settled, so no two
 *  passes list at the same time. `partial` resolves anyway, with the root's failure in `error`, and
 *  keeps listing the folders still queued, so the folders that did list are not lost.
 *  `stop()` ends the pool after the listings in flight: a root switch has nothing left to list.
 *  `gone(rel, error)` hears each child folder whose listing failed, as soon as it fails. */
async function listFolders(root: string, on: string | null, rels: string[], stop = () => false,
  gone: (rel: string, error: unknown) => void = () => {}, partial = false) {
  const entries = new Map<string, Entry[]>(), failed: string[] = [];
  let at = 0, halted = false, error: unknown = null;
  const worker = async () => {
    while (!halted && at < rels.length && !stop()) {
      const rel = rels[at++];
      try { entries.set(rel, await listFolder(rel ? folderAt(root, rel) : root, on)); }
      catch (e) { if (rel) { failed.push(rel); gone(rel, e); } else { halted = !partial; error = e; } }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LIST_PARALLEL, rels.length) }, worker));
  if (error && !partial) throw error;
  return { entries, failed, error };
}

export class Tree {
  declare d: TreeDeps;
  declare list: RowList;
  declare _rows: Row[] | null;
  declare entries: Map<string, Entry[]>;
  declare open: Set<string>;
  declare marks: Record<string, Mark>;
  declare dirty: Set<string>;
  declare cursor: string | null;
  declare showHidden: boolean;
  declare error: string | null;
  declare loading: boolean;
  declare again: boolean;
  declare againChanged: string[] | null | undefined;
  declare memory: Map<string, { open: Set<string>; cursor: string | null }>;
  declare tops: Map<string, Promise<string | null>>;

  constructor(d: TreeDeps) {
    this.d = d;
    this.list = new RowList("tree", d.keyboard, {
      count: () => this.rows().length,
      select: i => {
        const row = this.rows()[i];
        if (!row) return -1;
        this.cursor = row.path;
        return i;
      },
    });
    this._rows = null;                 // rows() built once per state change (P6)
    this.entries = new Map();  // folder (relative, "" for the root) -> its entries
    this.open = new Set();     // expanded folders, relative
    this.marks = {}; this.dirty = new Set();
    this.cursor = null; this.showHidden = true;
    this.error = null; this.loading = false; this.again = false; this.againChanged = undefined;
    this.memory = new Map();   // root -> { open, cursor }: each project keeps its folds
    this.tops = new Map();     // root -> its git checkout: one rev-parse per root, not per refresh
  }

  /** Starts over on the folder in `place`. `was`: the key of the folder left, whose folds are kept, or null. */
  reset(was: string | null) {
    if (was) this.memory.set(was, { open: this.open, cursor: this.cursor });
    const saved = this.memory.get(placeKey(this.d.place.root, this.d.place.on));
    this.entries = new Map(); this.open = new Set(saved?.open); this.cursor = saved?.cursor ?? null;
    this.invalidateRows();
    this.marks = {}; this.dirty = new Set(); this.error = null; this.loading = false; this.again = false;
    this.againChanged = undefined;
  }

  // ---- loading ----

  /** The folders a refresh lists: all of them for a full refresh; for a watch batch, the open
   *  folders (and the root) that hold a changed path, and all of them when it holds the root. */
  affected(changed?: string[] | null) {
    const all = ["", ...this.open];
    if (!changed) return all;
    if (changed.includes(this.d.place.root)) return all;
    const parents = new Set(changed.map(dirOf));
    return all.filter(rel => parents.has(folderAt(this.d.place.root, rel)));
  }

  /** The git checkout holding `root`, remembered per place: rev-parse runs once per root.
   *  The pending lookup is published before it is awaited, so a second refresh of the same place
   *  shares it; an unsuccessful probe is forgotten and tried again on the next refresh. */
  checkout(root: string, on: string | null) {
    const key = placeKey(root, on);
    let top = this.tops.get(key);
    if (top === undefined) { top = gitTop(root, on); this.tops.set(key, top); }
    return Promise.resolve(top).then(result => {
      if (result === null && this.tops.get(key) === top) this.tops.delete(key);
      return result;
    });
  }

  refresh(cx: Context, changed?: string[] | null) {
    if (!this.d.place.root) return;
    if (this.d.place.on) this.d.stale();  // no watch on remote spaces
    if (this.loading) {
      // A full refresh wins over a targeted one (null); otherwise the next pass takes every batch
      // it missed, starting with the first one queued.
      this.again = true;
      if (changed == null) this.againChanged = null;
      else if (this.againChanged !== null) this.againChanged = [...(this.againChanged ?? []), ...changed];
      return;
    }
    this.loading = true; this.again = false; this.againChanged = undefined;
    const gen = this.d.place.gen, root = this.d.place.root, on = this.d.place.on, rels = this.affected(changed);
    cx.spawn(async cx => {
      try {
        // A folder that went away closes at once, with the rows cached while it was open, so a render or
        // key during the remaining listings cannot select one of its children.
        const listed = await listFolders(root, on, rels, () => this.d.place.gen !== gen,
          rel => { if (this.d.place.gen === gen && this.open.delete(rel)) this.invalidateRows(); });
        if (this.d.place.gen !== gen) return;
        for (const rel of listed.failed) this.open.delete(rel);  // a folder that went away
        // Update in place: a folder opened while this ran (a reveal, a click) keeps its listing.
        for (const [rel, list] of listed.entries) if (rel === "" || this.open.has(rel)) this.entries.set(rel, list);
        for (const rel of [...this.entries.keys()]) if (rel && !this.open.has(rel)) this.entries.delete(rel);
        this.invalidateRows();
        this.error = null;
        // The tree shows now; git status may take its time on a large checkout and lands after.
        cx.notify();
        const top = await this.checkout(root, on);
        const git = top ? await gitMarks(top, on) : { marks: {}, dirty: new Set<string>() };
        if (this.d.place.gen !== gen) return;
        this.marks = git.marks; this.dirty = git.dirty;
      } catch (e) { if (this.d.place.gen === gen) this.error = message(e); }
      finally {
        if (this.d.place.gen === gen) {
          this.loading = false;
          if (this.again) this.refresh(cx, this.againChanged);
        }
        cx.notify();
      }
    });
  }

  async load(rel: string) {
    const gen = this.d.place.gen;
    try {
      const list = await listFolder(rel ? `${this.d.place.root}/${rel}` : this.d.place.root, this.d.place.on);
      if (this.d.place.gen === gen && (rel === "" || this.open.has(rel))) { this.entries.set(rel, list); this.invalidateRows(); }
    } catch (e) { if (this.d.place.gen === gen) this.error = message(e); }
  }

  toggle(rel: string, cx: Context) {
    if (this.open.has(rel)) {
      for (const f of [...this.open]) if (f === rel || f.startsWith(rel + "/")) { this.open.delete(f); this.entries.delete(f); }
    } else {
      this.open.add(rel);
      if (!this.entries.has(rel)) cx.spawn(async cx => { await this.load(rel); cx.notify(); });
    }
    this.invalidateRows();
  }

  /** Folds every folder (the toolbar's Collapse All); the cursor moves to its top folder. */
  collapseAll() {
    this.open = new Set();
    for (const rel of [...this.entries.keys()]) if (rel) this.entries.delete(rel);
    this.invalidateRows();
    if (this.cursor) this.cursor = this.cursor.split("/")[0];
  }

  /** Forgets the built row list (P6): every change that adds, removes or folds a row calls this. */
  invalidateRows() {
    this._rows = null;
  }

  rows() {
    if (this._rows) return this._rows;
    const out: Row[] = [], edit = this.d.edit.at();
    const walk = (rel: string, depth: number) => {
      // A new entry's name is typed at the top of the folder it goes in.
      if (edit?.kind === "new" && edit.parent === rel) out.push({ path: NEW_ROW, depth, dir: false, name: "", edit: true });
      for (const e of this.entries.get(rel) ?? []) {
        if (out.length >= TOTAL) return;
        if (!this.showHidden && e.name.startsWith(".")) continue;
        const path = rel ? `${rel}/${e.name}` : e.name;
        out.push(edit?.kind === "rename" && edit.path === path
          ? { path, depth, dir: e.dir, name: e.name, edit: true } : { path, depth, dir: e.dir, name: e.name });
        if (e.dir && this.open.has(path)) walk(path, depth + 1);
      }
    };
    walk("", 0);
    return (this._rows = out);
  }

  /** Scrolls to the first row that matches, if there is one. */
  scrollTo(match: (r: Row) => boolean) {
    const i = this.rows().findIndex(match);
    if (i >= 0) this.list.scroll.scroll_to_item(i);
  }

  toggleHidden() {
    this.showHidden = !this.showHidden;
    this.invalidateRows();
  }

  /** Shows the file `rel`: opens the folders above it, puts the cursor on it and takes the keyboard. */
  async reveal(rel: string, cx: Context) {
    const parts = rel.split("/");
    // The root and every folder above the file, listed together by the refresh helper instead of
    // one at a time: on a remote space each listing is a round trip of its own (P9).
    const gen = this.d.place.gen, root = this.d.place.root, on = this.d.place.on, ancestors = [""];
    for (let k = 1; k < parts.length; k++) ancestors.push(parts.slice(0, k).join("/"));
    for (const dir of ancestors) if (dir) this.open.add(dir);
    const missing = ancestors.filter(dir => !this.entries.has(dir));
    if (missing.length) {
      // A folder that cannot be listed says why in the tree note, as load() did. A failed root
      // listing keeps the ancestors that did list: a refresh may already have the root, and the
      // file can still be shown and scrolled to.
      const listed = await listFolders(root, on, missing, () => this.d.place.gen !== gen,
        (dir, e) => { if (this.d.place.gen === gen) this.error = message(e); }, true);
      if (this.d.place.gen !== gen) return;  // the root moved on, and its refresh owns the tree now
      if (listed.error) this.error = message(listed.error);
      for (const [dir, list] of listed.entries) if (dir === "" || this.open.has(dir)) this.entries.set(dir, list);
    }
    this.invalidateRows();
    this.cursor = rel;
    this.scrollTo(r => r.path === rel);
    this.d.focus.focus();
    cx.notify();
  }

  // ---- after a file operation ----

  /** A renamed folder keeps its open subfolders (and their listings) under its new name. */
  moveState(from: string, to: string) {
    const move = (p: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
    this.open = new Set([...this.open].map(move));
    this.entries = new Map([...this.entries].map(([rel, list]) => [move(rel), list]));
    if (this.cursor) this.cursor = move(this.cursor);
    this.invalidateRows();
  }

  /** After an operation: opens the folders above `show` and lists those that lack it, and the
   *  folders in `list`; puts the cursor on `show`; refreshes git marks and Find files' list.
   *  `changed`: the absolute paths, for the refresh. */
  async showChanged({ show = null, list = [], changed = [] }: { show?: string | null; list?: string[]; changed?: string[] }, cx: Context) {
    const gen = this.d.place.gen, root = this.d.place.root, on = this.d.place.on, folders = new Set<string>();
    if (show !== null) {
      // Every folder on the way whose listing lacks the next name: the one it was made or renamed
      // in, and the folders made on the way (or never listed).
      const parts = show.split("/");
      for (let k = 0; k < parts.length; k++) {
        const dir = parts.slice(0, k).join("/");
        if (dir) this.open.add(dir);
        if (!this.entries.get(dir)?.some(e => e.name === parts[k])) folders.add(dir);
      }
    }
    for (const dir of list) if (dir === "" || this.open.has(dir)) folders.add(dir);
    const listed = await listFolders(root, on, [...folders], () => this.d.place.gen !== gen,
      dir => { if (this.d.place.gen === gen && this.open.delete(dir)) this.invalidateRows(); }, true);
    if (this.d.place.gen !== gen) return;
    if (listed.error) this.error = message(listed.error);
    for (const [dir, entries] of listed.entries) if (dir === "" || this.open.has(dir)) this.entries.set(dir, entries);
    this.invalidateRows();
    if (show !== null) {
      this.cursor = show;
      this.scrollTo(r => r.path === show);
    }
    this.d.stale(cx);
    this.refresh(cx, changed);
  }

  /** Forgets the deleted `rel` and what was in it; a cursor there goes to `next`. */
  removed(rel: string, next: string | null) {
    for (const f of [...this.open]) if (f === rel || f.startsWith(rel + "/")) { this.open.delete(f); this.entries.delete(f); }
    if (this.cursor === rel || this.cursor?.startsWith(rel + "/")) this.cursor = next;
    this.invalidateRows();
  }

  // ---- keys ----

  /** A key on the tree, which has the keyboard. → took it. */
  key(k: string, cx: Context) {
    const rows = this.rows(), at = rows.findIndex(r => r.path === this.cursor);
    if (this.list.moveKey(k, at)) return true;
    // No cursor yet (or its row is gone): the keys act on the top row.
    const i = Math.max(0, at), row = rows[i];
    switch (k) {
      case "l": case "right":
        if (!row) break;
        if (!row.dir) this.d.open(row.path, true, cx);
        else if (!this.open.has(row.path)) this.toggle(row.path, cx);
        else this.list.to(i + 1);
        break;
      case "enter": if (row) row.dir ? this.toggle(row.path, cx) : this.d.open(row.path, true, cx); break;
      case "o": if (row && !row.dir) this.d.open(row.path, false, cx); break;
      case "p": if (row && !row.dir && isMarkdown(row.name)) this.d.preview(row.path); break;
      case "h": case "left":
        if (!row) break;
        if (row.dir && this.open.has(row.path)) this.toggle(row.path, cx);
        else if (parentOf(row.path)) this.list.to(rows.findIndex(r => r.path === parentOf(row.path)));
        break;
      case ".": this.toggleHidden(); break;
      case "shift-r": this.refresh(cx); break;
      case "a": this.d.edit.create(at < 0 ? null : row, cx); break;
      case "r": this.d.edit.rename(row); break;
      case "d": this.d.edit.remove(row, cx); break;
      default: return false;
    }
    return true;
  }

  // ---- view ----

  /** The note above the tree rows, or null. */
  listNote() {
    const rows = this.rows();
    return this.error || (rows.length ? (rows.length >= TOTAL ? "Showing the first 5,000 entries" : null)
      : this.loading ? "Loading…" : this.d.place.root ? "Empty folder" : "Focus a terminal to pick a folder");
  }

  /** The note and the rows. */
  draw(t: Theme, active: boolean) {
    const rows = this.rows(), text = this.listNote();
    const first = active && !rows.some(r => r.path === this.cursor);  // no cursor: the top row is it
    return v_flex().id("herdr-explorer-tree").flex_1().min_h(0)
      .when(Boolean(text), el => el.child(note(text, t, this.error ? t.ansi1 : null)))
      .child(this.rowList(rows, t, active, first));
  }

  /** The tree rows as a virtual list: only the visible range is built (P2). */
  rowList(rows: Row[], t: Theme, active: boolean, first: boolean) {
    return this.list.draw(div().relative().flex_1().min_h(0).px(4).py(LIST_PAD), {
      rows, sizes: ROW_H,
      onClick: (key, cx) => this.clickTree(key, cx),
      build: range => rows.slice(range.start, range.end).map((r, n) => {
        const i = range.start + n;
        return r.edit ? this.d.edit.draw(r, t) : this.treeRow(r, i, t, active, first && i === 0);
      }),
    });
  }

  /** `first`: the top row while focused with no cursor, where the first key lands. */
  treeRow(r: Row, i: number, t: Theme, active: boolean, first: boolean) {
    return nodeRow(r, {
      id: `row-${r.path}`, open: this.open.has(r.path), selected: first || r.path === this.cursor, active,
      label: this.list.labelFor(i), jumping: this.list.jumping(),
    }, this.d.place, this, t);
  }

  /** A tree row's click, from the virtual list's `on_item_click` (keyed by row path). */
  clickTree(path: string, cx: Context) {
    const row = this.rows().find(r => r.path === path);
    if (row?.edit) return;  // a click in the name being typed stays there
    this.d.keyboard.jump = this.d.keyboard.pending = null;
    this.cursor = path;
    this.d.focus.focus();
    if (row?.dir) this.toggle(path, cx);
    else if (row && this.list.onEye(row)) this.d.preview(path);
    else if (row) this.d.open(path, true, cx);
    cx.notify();
  }
}
