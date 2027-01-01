// Explorer: a keyboard-driven file tree that opens files in an editor pane beside it,
// with Find files (fuzzy, by name) and Search (file contents, ripgrep), like Orca's.
//
// The tree is rooted at the git checkout (else folder) of the terminal last focused.
// Files open in the paired editor pane (see router.js). The editor can ask the explorer to
// reveal its current file with `herdr-explorer reveal` (see bin/herdr-explorer).
import { View, div, svg } from "gpui-kit";
import type { AsyncContext, Context, FocusHandle, KeyEvent, NativeElement } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popover } from "gpui-base";
import { spaces, panes, focused, theme, nextCommand, notify, checking, exec, readTextFile, watchFolder, openOverlay, props } from "herdr";
import type { FolderWatch } from "herdr";
import { gitTop } from "./data/listing.ts";
import { columnOf, MAX_MATCHES } from "./logic/search.ts";
import type { Match } from "./logic/search.ts";
import { Router } from "./data/router.ts";
import { parseName, createEntry, renameEntry, trashTool, deleteEntry } from "./data/fileops.ts";
import { previewMarkdown } from "./data/preview.ts";
import { NEW_ROW } from "./views/list.ts";
import type { Keyboard, Row } from "./views/list.ts";
import { FindFiles } from "./views/find.ts";
import { Search } from "./views/search.ts";
import { Tree } from "./views/tree.ts";
import { ICON, ROW_H, folderAt, iconButton, message, parentOf, placeKey, textInput } from "./views/ui.ts";
import type { Open, Place, Theme } from "./views/ui.ts";

/** The folder the tree should follow. */
type Want = { cwd: string; on: string | null; key: string };
type NewEntry = { kind: "new"; parent: string };
type Rename = { kind: "rename"; path: string; dir: boolean };
/** A name being typed in the tree. */
type Edit = (NewEntry | Rename) & { error: string | null; busy: boolean };
type PendingDelete = { rel: string; abs: string; on: string | null; tool: string; gen: number; at: number };

/** How long the editor gets to take a queued file before the explorer says the binding is missing. */
const TAKE_TIMEOUT = 5000;
/** A Find files / Search request older than this (bin/herdr-explorer) is a leftover, not a wish. */
const PENDING_MAX_AGE = 5000;
/** localStorage key: the request this mod already applied, so a fresh copy does not apply it again. */
const HANDLED_COMMAND = "herdr-explorer.command.handled";
/** A delete confirmed later than this after its dialog opened is ignored. */
const CONFIRM_MAX_AGE = 5 * 60 * 1000;
export default class Explorer extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare handle: FocusHandle;
  declare tree: Tree;
  declare find: FindFiles;
  declare search: Search;
  declare router: Router;
  declare place: Place;
  declare seen: string | null;
  declare want?: Want;
  declare runtime: string | null;
  declare lastReveal: string | null;
  declare readingCommand: boolean;
  declare commandAgain: boolean;
  declare lastCommand: string | null;
  declare rootWatch?: FolderWatch | null;
  declare view: "tree" | "search";
  declare keyboard: Keyboard;
  declare menuOpen: boolean;
  declare edit: Edit | null;
  declare pendingDelete: PendingDelete | null;
  declare editInput: InputState;

  init(_props: unknown, cx: AsyncContext) {
    this.handle = cx.focus_handle();
    this.router = new Router();
    this.place = { root: null, on: null, gen: 0 };
    // pending: "g" after a g, waiting for gg / ge / gw (Helix's goto mode). jump: the gw labels on screen.
    this.keyboard = { typing: null, pending: null, jump: null };
    const open: Open = (rel, focus, cx, at) => this.openFile(rel, focus, cx, at);
    const preview = (rel: string) => this.preview(rel);
    this.tree = new Tree({ place: this.place, keyboard: this.keyboard, focus: this.handle, open, preview,
      stale: cx => this.find.stale(cx), edit: {
        at: () => this.edit, draw: (r, t) => this.editRow(r, t), create: (row, cx) => this.startCreate(row, cx),
        rename: row => this.startRename(row), remove: (row, cx) => this.askDelete(row, cx),
      } });
    this.find = new FindFiles({ place: this.place, keyboard: this.keyboard, focus: this.handle, open, preview,
      git: () => this.tree });
    this.search = new Search({ place: this.place, keyboard: this.keyboard, open });
    this.seen = null;          // the focused terminal folder the root was last picked from
    this.runtime = null; this.lastReveal = null; this.readingCommand = false; this.commandAgain = false;
    // localStorage outlives a reload or another copy of this mod: a request already applied must not
    // reopen the panel when init runs again.
    this.lastCommand = localStorage.getItem(HANDLED_COMMAND) ?? null;

    this.view = "tree";        // "tree" (with Find files over it) or "search"
    this.menuOpen = false;
    // A name being typed in the tree: { kind: "new", parent } or { kind: "rename", path, dir },
    // plus error (shown below the tree) and busy (the operation runs).
    this.edit = null;
    this.pendingDelete = null; // the entry the confirm dialog asks about, until it answers

    this.editInput = textInput(this.keyboard, "edit", "Name", () => { if (this.edit) this.edit.error = null; }, (_e, cx) => this.commitEdit(cx));
    // Clicking away ends the edit without taking the keyboard back.
    this.editInput.on("blur", (_e, cx) => { if (this.edit && !this.edit.busy) this.cancelEdit(false); cx.notify(); });

    cx.spawn(async cx => { for (;;) { const c = await nextCommand(); this.command(c, cx); cx.notify(); } });
    if (checking()) return;
    cx.spawn(async cx => this.watchReveals(cx));
    // Render only notes which folder the tree should show (follow); this picks it up. Work
    // started from render stalls until the next event, so it starts from a timer instead.
    cx.timer.every(250, cx => this.settleRoot(cx));
    cx.timer.every(10000, cx => this.tree.refresh(cx));
  }

  // keys.json: "alt-e": "herdr-explorer.toggle-focus" (also "focus", "find-files", "search", "reveal").
  // "find-files:<text>" and "search:<text>" start with that text (bin/herdr-explorer find|search TEXT,
  // which leaves the request for "pending" to apply).
  command(c: string, cx: Context) {
    const at = c.indexOf(":"), name = at < 0 ? c : c.slice(0, at), text = at < 0 ? null : c.slice(at + 1);
    // An internal wake only looks for a request: clearing the g / gw prefix here would cancel the
    // key the user pressed just before it. Only Find files and Search (which a request re-enters
    // through) clear it.
    if (name === "pending") { cx.spawn(async cx => this.pendingCommand(cx)); return; }
    if (name === "focus") this.handle.focus();
    else if (name === "toggle-focus") { if (!(this.handle.is_focused() || this.keyboard.typing) || !this.router.focusEditor()) this.handle.focus(); }
    else if (name === "find-files") {
      this.keyboard.pending = this.keyboard.jump = null;
      this.startFind(cx);
      if (text !== null) this.find.ask(text);
    } else if (name === "search") {
      this.keyboard.pending = this.keyboard.jump = null;
      if (text !== null) this.search.ask(text);
      this.startSearch(cx);
      if (text !== null) this.search.scheduleSearch(cx);
    } else if (name === "reveal") cx.spawn(async cx => this.reveal(cx));
    else if (name === "delete-confirmed") cx.spawn(async cx => this.deleteConfirmed(cx));
  }

  // ---- where the tree is rooted ----

  follow(_cx?: Context): void;  // a type only: render passes its cx, which follow doesn't read
  /** On render: notes the folder the tree should follow (the focused terminal's, else the
   *  space's until there is a root). settleRoot does the rest. */
  follow() {
    this.router.observe();
    const f = focused(), space = spaces().find(s => s.active), on = space?.machine ?? null;
    const pane = f?.terminal && f.pane ? panes().find(p => p.pane === f.pane) : null;
    if (pane?.cwd) this.want = { cwd: pane.cwd, on, key: placeKey(pane.cwd, on) };
    else if (!this.place.root && !this.want && space?.folder) this.want = { cwd: space.folder, on, key: placeKey(space.folder, on) };
  }

  /** Roots the tree at the git checkout (else folder) of the folder follow() noted. */
  settleRoot(cx: Context) {
    const want = this.want;
    if (!want || want.key === this.seen) return;
    this.seen = want.key;
    cx.spawn(async cx => {
      const top = (await gitTop(want.cwd, want.on)) ?? want.cwd;
      if (this.seen === want.key) { this.setRoot(top, want.on, cx); cx.notify(); }
    });
  }

  setRoot(root: string, on: string | null, cx: Context) {
    if (root === this.place.root && on === this.place.on) return;
    const was = this.place.root ? placeKey(this.place.root, this.place.on) : null;
    this.place.root = root; this.place.on = on; this.place.gen++;
    this.tree.reset(was); this.find.reset(); this.search.reset();
    this.cancelEdit(false); this.pendingDelete = null;
    this.watchRoot(cx);
    this.tree.refresh(cx);
    if (this.find.findQuery) this.find.ensureFiles(cx);
    if (this.view === "search") this.search.scheduleSearch(cx);
  }

  watchRoot(cx: Context) {
    this.rootWatch?.cancel();
    this.rootWatch = null;
    if (this.place.on || checking()) return;  // folder watches are local only; the timer covers remote spaces
    const gen = this.place.gen, root = this.place.root;
    cx.spawn(async cx => {
      while (this.place.gen === gen) {
        this.rootWatch = watchFolder(root);
        let changed;
        try { changed = await this.rootWatch; } catch { return; }  // too big to watch: the 10 s timer refreshes
        if (this.place.gen !== gen) return;
        this.find.stale(cx);
        this.tree.refresh(cx, changed);
      }
    });
  }

  // ---- moving between the tree, Find files and Search ----

  /** Focuses an input that a key ("/" or "?") opened, dropping the key if it got typed. */
  focusInput(input: InputState, typed: string | undefined, cx: Context) {
    const before = input.value();
    input.focus();
    if (typed) cx.timer.after(30, () => { if (input.value() === before + typed) input.set_value(before); });
  }

  startFind(cx: Context, typed?: string) {
    this.view = "tree";
    this.find.ensureFiles(cx);
    this.focusInput(this.find.findInput, typed, cx);
  }

  startSearch(cx: Context, typed?: string) {
    this.view = "search";
    this.focusInput(this.search.searchInput, typed, cx);
    this.search.shown(cx);
  }

  /** Back from an input or a results list: Find files clears; Search goes back to the tree. */
  back() {
    if (this.view === "search") this.view = "tree";
    else if (this.find.findQuery) this.find.clearFind();
    this.handle.focus();
  }

  // ---- file operations: a (new), r (rename), d (delete) ----

  /** a: types a new entry's name at the top of the selected folder, else of the selected file's. */
  startCreate(row: Row | null, cx: Context) {
    if (!this.place.root) return;
    const parent = !row ? "" : row.dir ? row.path : parentOf(row.path);
    if (parent && !this.tree.open.has(parent)) this.tree.toggle(parent, cx);
    this.beginEdit({ kind: "new", parent });
  }

  /** r: types a new name over the selected row, with the name before its extension selected. */
  startRename(row: Row | undefined) {
    if (!this.place.root || !row || row.edit) return;
    this.beginEdit({ kind: "rename", path: row.path, dir: row.dir }, row.name);
    const dot = row.dir ? -1 : row.name.lastIndexOf(".");
    this.editInput.set_selected_range({ start: 0, end: dot > 0 ? dot : row.name.length });
  }

  beginEdit(edit: NewEntry | Rename, value = "") {
    this.edit = { ...edit, error: null, busy: false };
    this.keyboard.pending = this.keyboard.jump = null;
    this.editInput.set_value(value);
    this.tree.invalidateRows();
    this.tree.scrollTo(r => r.edit);
    this.editInput.focus();
  }

  /** Ends the edit; `refocus`: the tree takes the keyboard back (not when a click moved it away). */
  cancelEdit(refocus = true) {
    if (!this.edit) return;
    this.edit = null;
    this.tree.invalidateRows();
    if (refocus) this.handle.focus();
  }

  /** Enter in the name being typed: creates or renames, then selects the result. A failure keeps
   *  the name open with the reason below the tree, so it can be fixed. */
  commitEdit(cx: Context) {
    const edit = this.edit;
    if (!edit || edit.busy) return;
    const name = parseName(this.editInput.value());
    if (name.error) { edit.error = name.error; return; }
    const parent = edit.kind === "new" ? edit.parent : parentOf(edit.path);
    const rel = parent ? `${parent}/${name.rel}` : name.rel;
    if (edit.kind === "rename" && rel === edit.path) return this.cancelEdit();
    const gen = this.place.gen, root = this.place.root, on = this.place.on, to = folderAt(root, rel);
    edit.busy = true;
    cx.spawn(async cx => {
      try {
        if (edit.kind === "new") await createEntry(to, name.dir, on);
        else await renameEntry(folderAt(root, edit.path), to, on);
      } catch (e) {
        if (this.edit === edit) { edit.busy = false; edit.error = message(e); }
        cx.notify();
        return;
      }
      if (this.edit === edit) { this.edit = null; this.tree.invalidateRows(); if (this.keyboard.typing === "edit") this.handle.focus(); }
      if (this.place.gen !== gen) return;
      if (edit.kind === "new") {
        await this.tree.showChanged({ show: rel, changed: [to] }, cx);
        if (!name.dir) this.openFile(rel, true, cx);
      } else {
        this.tree.moveState(edit.path, rel);
        await this.tree.showChanged({ show: rel, list: [parentOf(edit.path)], changed: [folderAt(root, edit.path), to] }, cx);
      }
      cx.notify();
    });
  }

  /** d: asks Herdr's confirm dialog, which says whether the entry goes to the Trash or for good,
   *  and answers with herdr-explorer.delete-confirmed. */
  askDelete(row: Row | undefined, cx: Context) {
    if (!this.place.root || !row || row.edit) return;
    const gen = this.place.gen, on = this.place.on, abs = folderAt(this.place.root, row.path);
    cx.spawn(async cx => {
      let tool;
      try { tool = await trashTool(on); }
      catch (e) { notify({ level: "error", title: "Explorer", body: message(e) }); return; }
      if (this.place.gen !== gen) return;
      this.pendingDelete = { rel: row.path, abs, on, tool, gen, at: Date.now() };
      const forGood = tool === "rm", what = row.dir ? "The folder and everything in it" : "The file";
      openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 210, props: {
        title: forGood ? `Delete “${row.name}” for good?` : `Move “${row.name}” to the Trash?`,
        detail: forGood
          ? `${abs}\n\nThis machine has no Trash (no trash, gio or trash-put), so this can't be undone. ${what} will be deleted.`
          : `${abs}\n\n${what} can be restored from the Trash.`,
        command: { name: "herdr-explorer.delete-confirmed" },
      } });
      cx.notify();
    });
  }

  /** The confirm dialog's yes: deletes what askDelete asked about, then selects the row after it. */
  async deleteConfirmed(cx: Context) {
    const p = this.pendingDelete;
    this.pendingDelete = null;
    if (!p || p.gen !== this.place.gen || Date.now() - p.at > CONFIRM_MAX_AGE) return;
    const rows = this.tree.rows(), at = rows.findIndex(r => r.path === p.rel);
    const inside = (r: Row) => r.path === p.rel || r.path.startsWith(p.rel + "/");
    const next = at < 0 ? null
      : rows.slice(at + 1).find(r => !inside(r) && !r.edit) ?? rows.slice(0, at).reverse().find(r => !r.edit);
    try { await deleteEntry(p.abs, p.tool, p.on); }
    catch (e) { notify({ level: "error", title: "Couldn't delete", body: message(e) }); cx.notify(); return; }
    if (this.place.gen !== p.gen) return;
    this.tree.removed(p.rel, next?.path ?? null);
    await this.tree.showChanged({ list: [parentOf(p.rel)], changed: [p.abs] }, cx);
    this.handle.focus();
    cx.notify();
  }

  // ---- talking to the editor ----

  /** Opens `rel` in the editor, at `at.line`/`at.col` when given (Helix's :open takes path:line:col).
   *  A search row from far into a long non-ASCII line carries its column unresolved; opening it
   *  is where that exact column is computed. */
  openFile(rel: string, focus: boolean, cx: Context, at?: Match) {
    const path = `${this.place.root}/${rel}${at ? `:${at.line}:${columnOf(at)}` : ""}`;
    cx.spawn(async cx => {
      try {
        const sent = await this.router.open(path, { folder: this.place.root, focus, sleep: ms => cx.sleep(ms) });
        if (!sent) return;
        await cx.sleep(TAKE_TIMEOUT);
        const left = await exec("sh", ["-c", 'test -e "$1"', "sh", sent.queued], { on: sent.on }).catch((): null => null);
        if (left?.code === 0) notify({ level: "warning", title: "The editor didn't open the file",
          body: `Bind F12 to read the path from herdr-explorer take. See the herdr-explorer README.` });
      } catch (e) { notify({ level: "error", title: "Explorer", body: message(e) }); }
      cx.notify();
    });
  }

  /** Shows the Markdown file `rel` in this tab's preview pane, beside the tab's editor (else its
   *  last terminal) when one opens. */
  preview(rel: string) {
    const tab = focused()?.tab;
    const beside = this.router.target(tab)?.pane ?? (tab ? this.router.lastPane.get(tab) : null);
    try { previewMarkdown(`${this.place.root}/${rel}`, this.place.on, { beside }); }
    catch (e) { notify({ level: "error", title: "Markdown preview", body: message(e) }); }
  }

  async watchReveals(cx: Context) {
    const r = await exec("sh", ["-c", 'd="${XDG_RUNTIME_DIR:-/tmp}/herdr-explorer"; mkdir -p "$d" && printf "%s" "$d"']).catch((): null => null);
    if (r?.code !== 0) return;
    this.runtime = r.stdout;
    this.router.runtime = this.runtime;  // lets the router queue files without a shell
    await this.pendingCommand(cx);  // a find/search asked for before the panel started
    for (;;) {
      let changed;
      try { changed = await watchFolder(this.runtime); } catch { await cx.sleep(5000); continue; }
      if (changed.some(p => p === this.runtime || p.endsWith("/command"))) await this.pendingCommand(cx);
      if (changed.some(p => p === this.runtime || p.endsWith("/reveal"))) await this.reveal(cx);
    }
  }

  /** The text of a request file bin/herdr-explorer wrote (a temp file renamed into place) once:
   *  null when it is missing, or is the one `last` already handled. */
  async readRequest(name: string, last: string | null) {
    if (!this.runtime) return null;
    const text = await readTextFile(`${this.runtime}/${name}`).catch((): null => null);
    return text && text !== last ? text : null;
  }

  /** Applies the Find files / Search request bin/herdr-explorer left behind, if it is new and
   *  recent: the CLI does not wait for the panel to start, and skips the mod when it already ran.
   *  A wake or watch batch that arrives while a read is in flight asks for one more read, so a
   *  request renamed into place mid-read is not missed. */
  async pendingCommand(cx: Context) {
    if (this.readingCommand) { this.commandAgain = true; return; }
    this.readingCommand = true;
    try {
      const text = await this.readRequest("command", this.lastCommand);
      if (!text) return;
      this.lastCommand = text;
      // Framing (bin/herdr-explorer): command, 1/0 for a text argument, timestamp, then the text,
      // which may hold tabs of its own. A timestamp is not read as text or the other way round.
      const line = text.replace(/\n$/, "");
      const a = line.indexOf("\t"), b = line.indexOf("\t", a + 1), c = line.indexOf("\t", b + 1);
      if (a < 0 || b < 0 || c < 0) return;
      const name = line.slice(0, a), present = line.slice(a + 1, b), stamp = line.slice(b + 1, c);
      const arg = line.slice(c + 1);
      if (!(Date.now() - Number(stamp) <= PENDING_MAX_AGE)) return;
      localStorage.setItem(HANDLED_COMMAND, text);
      this.command(present === "1" ? `${name}:${arg}` : name, cx);
      cx.notify();
    } finally {
      this.readingCommand = false;
      if (this.commandAgain) { this.commandAgain = false; cx.spawn(async cx => this.pendingCommand(cx)); }
    }
  }

  /** Shows the file an editor asked for (bin/herdr-explorer reveal) and pairs with that editor. */
  async reveal(cx: Context) {
    const text = await this.readRequest("reveal", this.lastReveal);
    if (!text) return;
    this.lastReveal = text;
    const [id, path] = text.replace(/\n$/, "").split("\t");
    if (!path?.startsWith("/")) return;
    if (id) this.router.pair(id);
    if (!this.place.root || this.place.on || !path.startsWith(this.place.root + "/")) {
      const dir = parentOf(path) || "/";
      this.setRoot((await gitTop(dir, null)) ?? dir, null, cx);
    }
    if (this.view === "search" || this.find.findQuery) { this.view = "tree"; this.find.clearFind(); }
    await this.tree.reveal(path.slice(this.place.root.length + 1), cx);
  }

  // ---- keyboard ----

  key(e: KeyEvent, cx: Context) {
    const k = e.key_char === "G" ? "shift-g" : e.key_char === "R" ? "shift-r" : e.keystroke;
    this.pendingDelete = null;  // a key in the explorer means the confirm dialog was dismissed
    if (this.took(k, e, cx)) { cx.stop_propagation(); cx.notify(); }
  }

  /** Passes a key on to what has the keyboard. → whether it took it. */
  took(k: string, e: KeyEvent, cx: Context): boolean {
    const kb = this.keyboard;
    if (kb.typing) return this.typingKey(k, cx);
    const list = this.view === "search" ? "search" : this.find.findQuery ? "find" : "tree";
    if (kb.jump) return (kb.jump.list === "find" ? this.find : this.tree).list.jumpKey(k);
    const part = list === "tree" ? this.tree : list === "find" ? this.find : this.search;
    if (kb.pending === "g") return part.list.gotoKey(k);
    if (part.key(k, cx)) return true;
    switch (k) {
      case "/": this.startFind(cx, e.key_char); return true;
      case "?": case "shift-/": this.startSearch(cx, e.key_char); return true;
      case "escape": case "q": if (list === "tree") this.router.focusEditor(); else this.back(); return true;
    }
    return false;  // anything else (Herdr's own keys) passes through
  }

  // Keys while an input has the keyboard: letters type; these move through the results.
  typingKey(k: string, cx: Context) {
    const typing = this.keyboard.typing;
    if (typing === "edit") {  // the input takes every key but Esc
      if (k !== "escape") return false;
      this.cancelEdit();
      return true;
    }
    if (k === "escape") { this.back(); return true; }
    return typing === "find" ? this.find.typingKey(k) : this.search.typingKey(k, cx);
  }

  // ---- view (modelled on Orca's right sidebar Files pane) ----

  /** The name being typed: a new entry at the top of its folder, or a rename over its row. */
  editRow(r: Row, t: Theme) {
    const error = Boolean(this.edit?.error);
    const dir = r.path === NEW_ROW ? this.editInput.value().trim().endsWith("/") : r.dir;
    return h_flex().id(`edit-${r.path}`).h(ROW_H).flex_none().w_full().pl(8 + r.depth * 16).pr(4).gap(4).items_center()
      .child(div().size(12).flex_none())
      .child(svg(ICON(dir ? "folder" : "file")).size(12).flex_none().text_color(t.muted))
      .child(h_flex().flex_1().min_w(0).h(22).px(4).items_center().rounded(4).border_1()
        .border_color(error ? t.ansi1 : t.accent).bg(t.input)
        .child(Input.new(this.editInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground)));
  }

  toolbar(t: Theme, focusLine = false) {
    const target = this.router.target();
    const where = target ? `Opens in ${target.name || target.program?.key || "editor"} · ${target.terminal}` : "Opening a file starts Neovim";
    const more = Popover.new("explorer-more").anchor("top_right").open(this.menuOpen)
      .on_open_change((v, cx) => { this.menuOpen = v; cx.notify(); })
      .trigger(h_flex().id("explorer-more-button").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
        .text_color(this.menuOpen ? t.foreground : t.muted).when(this.menuOpen, el => el.bg(t.hover))
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("More Explorer Actions")
        .child(svg(ICON("ellipsis")).size(12)))
      .content(v_flex().id("explorer-more-menu").mt(4).p(4).min_w(192).rounded(8).bg(t.popover ?? t.raised)
        .border_1().border_color(t.border).shadow_md().text_size(12)
        .child(h_flex().id("explorer-dotfiles").h(32).px(8).gap(8).items_center().rounded(4).cursor_pointer()
          .text_color(t.foreground).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.tree.toggleHidden(); this.menuOpen = false; cx.notify(); })
          .child(div().size(14).flex_none().when(this.tree.showHidden, el => el.child(svg(ICON("check")).size(14).text_color(t.foreground))))
          .child(div().flex_1().child("Show Dotfiles"))
          .child(div().text_size(11).text_color(t.dim).child("."))));
    return h_flex().h(32).min_h(32).flex_none().px(8).gap(8).items_center().border_b(1).border_color(focusLine ? t.accent : t.border)
      .child(div().id("explorer-root").flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground)
        .tooltip(this.place.root ? `${this.place.root}\n${where}` : where)
        .child(this.place.root?.split("/").pop() || "Explorer"))
      .child(iconButton("explorer-collapse", "list-collapse", "Collapse All", () => this.tree.collapseAll(), t, this.tree.open.size === 0))
      .child(iconButton("explorer-refresh", this.tree.loading ? "loader-circle" : "refresh-cw", "Refresh Explorer (R)", cx => this.tree.refresh(cx), t, !this.place.root))
      .child(more);
  }

  /** Names | Contents, as Orca's segmented switch. */
  viewSwitch(t: Theme) {
    const segment = (id: string, label: string, on: boolean, about: string, go: (cx: Context) => void) => h_flex().id(id).flex_1().min_w(0).h(24).px(8).items_center().justify_center()
      .rounded(6).text_size(12).font_medium().cursor_pointer().tooltip(about)
      .when(on, el => el.bg(t.selected).text_color(t.foreground))
      .when(!on, el => el.text_color(t.muted).hover(s => s.text_color(t.foreground)))
      .on_click((_e, cx) => { if (!on) go(cx); cx.notify(); })
      .child(label);
    const typing = Boolean(this.keyboard.typing);
    return h_flex().flex_none().p(2).gap(4).rounded(6).bg(t.hover)
      .child(segment("view-names", "Names", this.view === "tree", "Filter files by name (/)", cx => {
        this.view = "tree";
        if (typing) this.find.findInput.focus(); else this.handle.focus();
        this.find.ensureFiles(cx);
      }))
      .child(segment("view-contents", "Contents", this.view === "search", "Search file contents (?)", cx => {
        this.view = "search";
        if (typing) this.search.searchInput.focus(); else this.handle.focus();
        this.search.shown(cx);
      }));
  }

  render(cx: Context) {
    this.follow(cx);
    const t = theme() as Theme, kb = this.keyboard, active = this.handle.is_focused() || Boolean(kb.typing);
    if (!this.handle.is_focused() && (kb.pending || kb.jump)) kb.pending = kb.jump = null;
    const mode = this.view === "search" ? "search" : this.find.findQuery ? "find" : "tree";
    const body: NativeElement[] = [];
    if (mode === "tree") {
      body.push(this.tree.draw(t, active));
    } else if (mode === "find") {
      body.push(this.find.draw(t, active));
    } else body.push(...this.search.draw(t, active));
    // bare (as for Herdr's Files and Changes): no card of its own, so the layout's surface shows
    // through; the toolbar's underline turns accent while it has the keyboard.
    const bare = props()?.bare === true;
    return v_flex().id("herdr-explorer").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).overflow_hidden()
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(active ? t.accent : t.border))
      .text_color(t.foreground).text_size(12)
      .child(this.toolbar(t, bare && active))
      .child(v_flex().flex_none().px(8).py(8).gap(8).border_b(1).border_color(t.border)
        .child(this.viewSwitch(t))
        .child(mode === "search" ? this.search.searchField(t) : this.find.findField(t))
        .when(mode === "search", el => el.child(this.search.searchFilters(t))))
      .children(body)
      .when(Boolean(kb.pending || kb.jump), el => el.child(div().flex_none().px(8).py(4).border_t(1).border_color(t.border)
        .text_size(11).text_color(t.muted)
        .child(kb.jump ? "Type a label to jump · Esc cancels"
          : mode === "search" ? "g  g top · e end" : "g  g top · e end · w jump to a row")))
      .when(Boolean(this.edit), el => el.child(div().flex_none().px(8).py(4).border_t(1).border_color(t.border)
        .text_size(11).text_color(this.edit.error ? t.ansi1 : t.muted)
        .child(this.edit.error || (this.edit.busy ? "Working…"
          : this.edit.kind === "new" ? "Enter creates · end with / for a folder · Esc cancels" : "Enter renames · Esc cancels"))));
  }
}
