// The name being typed in the tree (a new entry or a rename), the delete that waits for its confirm dialog, and the
// three file operations.
import { div, svg } from "gpui-kit";
import type { Context, FocusHandle } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import type { InputState } from "gpui-base";
import { notify, openOverlay } from "herdr";
import { parseName, createEntry, renameEntry, trashTool, deleteEntry } from "../data/fileops.ts";
import { NEW_ROW } from "./list.ts";
import type { Keyboard, Row } from "./list.ts";
import { errorText, quiet } from "../../../shared/ui/elements.ts";
import { messageOf } from "../../../shared/ui/text.ts";
import { ICON, ROW_H, folderAt, parentOf, textInput } from "./ui.ts";
import type { Open, Place } from "./ui.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

type NewEntry = { kind: "new"; parent: string };
type Rename = { kind: "rename"; path: string; dir: boolean };
/** A name being typed in the tree. */
type Edit = (NewEntry | Rename) & { error: string | null; busy: boolean };
type PendingDelete = { rel: string; abs: string; on: string | null; tool: string; gen: number; at: number };
/** What the edit row asks of the tree. */
type TreeOps = {
  readonly open: ReadonlySet<string>;
  rows(): Row[];
  toggle(rel: string, cx: Context): void;
  invalidateRows(): void;
  scrollTo(match: (r: Row) => boolean): void;
  moveState(from: string, to: string): void;
  removed(rel: string, next: string | null): void;
  showChanged(what: { show?: string | null; list?: string[]; changed?: string[] }, cx: Context): Promise<void>;
};
type EditDeps = {
  place: Readonly<Place>;
  keyboard: Keyboard;
  /** The panel's focus. */
  focus: FocusHandle;
  open: Open;
  tree: TreeOps;
};

/** A delete confirmed later than this after its dialog opened is ignored. */
const CONFIRM_MAX_AGE = 5 * 60 * 1000;

export class EditRow {
  declare d: EditDeps;
  declare edit: Edit | null;
  declare pendingDelete: PendingDelete | null;
  declare editInput: InputState;

  constructor(d: EditDeps) {
    this.d = d;
    // A name being typed in the tree: { kind: "new", parent } or { kind: "rename", path, dir },
    // plus error (shown below the tree) and busy (the operation runs).
    this.edit = null;
    this.pendingDelete = null; // the entry the confirm dialog asks about, until it answers

    this.editInput = textInput(d.keyboard, "edit", "Name", () => { if (this.edit) this.edit.error = null; }, (_e, cx) => this.commitEdit(cx));
    // Clicking away ends the edit without taking the keyboard back.
    this.editInput.on("blur", (_e, cx) => { if (this.edit && !this.edit.busy) this.cancelEdit(false); cx.notify(); });
  }

  /** The folder changed: the name being typed and the delete asked about were of the old one. */
  reset() {
    this.cancelEdit(false);
    this.pendingDelete = null;
  }

  forgetDelete() {
    this.pendingDelete = null;
  }

  // ---- file operations: a (new), r (rename), d (delete) ----

  /** a: types a new entry's name at the top of the selected folder, else of the selected file's. */
  startCreate(row: Row | null, cx: Context) {
    if (!this.d.place.root) return;
    const parent = !row ? "" : row.dir ? row.path : parentOf(row.path);
    if (parent && !this.d.tree.open.has(parent)) this.d.tree.toggle(parent, cx);
    this.beginEdit({ kind: "new", parent });
  }

  /** r: types a new name over the selected row, with the name before its extension selected. */
  startRename(row: Row | undefined) {
    if (!this.d.place.root || !row || row.edit) return;
    this.beginEdit({ kind: "rename", path: row.path, dir: row.dir }, row.name);
    const dot = row.dir ? -1 : row.name.lastIndexOf(".");
    this.editInput.set_selected_range({ start: 0, end: dot > 0 ? dot : row.name.length });
  }

  beginEdit(edit: NewEntry | Rename, value = "") {
    this.edit = { ...edit, error: null, busy: false };
    this.d.keyboard.pending = this.d.keyboard.jump = null;
    this.editInput.set_value(value);
    this.d.tree.invalidateRows();
    this.d.tree.scrollTo(r => r.edit);
    this.editInput.focus();
  }

  /** Ends the edit; `refocus`: the tree takes the keyboard back (not when a click moved it away). */
  cancelEdit(refocus = true) {
    if (!this.edit) return;
    this.edit = null;
    this.d.tree.invalidateRows();
    if (refocus) this.d.focus.focus();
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
    const gen = this.d.place.gen, root = this.d.place.root, on = this.d.place.on, to = folderAt(root, rel);
    edit.busy = true;
    cx.spawn(async cx => {
      try {
        if (edit.kind === "new") await createEntry(to, name.dir, on);
        else await renameEntry(folderAt(root, edit.path), to, on);
      } catch (e) {
        if (this.edit === edit) { edit.busy = false; edit.error = messageOf(e); }
        cx.notify();
        return;
      }
      if (this.edit === edit) { this.edit = null; this.d.tree.invalidateRows(); if (this.d.keyboard.typing === "edit") this.d.focus.focus(); }
      if (this.d.place.gen !== gen) return;
      if (edit.kind === "new") {
        await this.d.tree.showChanged({ show: rel, changed: [to] }, cx);
        if (!name.dir) this.d.open(rel, true, cx);
      } else {
        this.d.tree.moveState(edit.path, rel);
        await this.d.tree.showChanged({ show: rel, list: [parentOf(edit.path)], changed: [folderAt(root, edit.path), to] }, cx);
      }
      cx.notify();
    });
  }

  /** d: asks Herdr's confirm dialog, which says whether the entry goes to the Trash or for good,
   *  and answers with herdr-explorer.delete-confirmed. */
  askDelete(row: Row | undefined, cx: Context) {
    if (!this.d.place.root || !row || row.edit) return;
    const gen = this.d.place.gen, on = this.d.place.on, abs = folderAt(this.d.place.root, row.path);
    cx.spawn(async cx => {
      let tool;
      try { tool = await trashTool(on); }
      catch (e) { notify({ level: "error", title: "Explorer", body: messageOf(e) }); return; }
      if (this.d.place.gen !== gen) return;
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
    if (!p || p.gen !== this.d.place.gen || Date.now() - p.at > CONFIRM_MAX_AGE) return;
    const rows = this.d.tree.rows(), at = rows.findIndex(r => r.path === p.rel);
    const inside = (r: Row) => r.path === p.rel || r.path.startsWith(p.rel + "/");
    const next = at < 0 ? null
      : rows.slice(at + 1).find(r => !inside(r) && !r.edit) ?? rows.slice(0, at).reverse().find(r => !r.edit);
    try { await deleteEntry(p.abs, p.tool, p.on); }
    catch (e) { notify({ level: "error", title: "Couldn't delete", body: messageOf(e) }); cx.notify(); return; }
    if (this.d.place.gen !== p.gen) return;
    this.d.tree.removed(p.rel, next?.path ?? null);
    await this.d.tree.showChanged({ list: [parentOf(p.rel)], changed: [p.abs] }, cx);
    this.d.focus.focus();
    cx.notify();
  }

  // ---- view ----

  /** The name being typed: a new entry at the top of its folder, or a rename over its row. */
  draw(r: Row, t: Theme) {
    const error = Boolean(this.edit?.error);
    const dir = r.path === NEW_ROW ? this.editInput.value().trim().endsWith("/") : r.dir;
    return h_flex().id(`edit-${r.path}`).h(ROW_H).flex_none().w_full().pl(8 + r.depth * 16).pr(4).gap(4).items_center()
      .child(div().size(12).flex_none())
      .child(svg(ICON(dir ? "folder" : "file")).size(12).flex_none().text_color(t.muted))
      .child(h_flex().flex_1().min_w(0).h(22).px(4).items_center().rounded(4).border_1()
        .border_color(error ? t.ansi1 : t.accent).bg(t.input)
        .child(Input.new(this.editInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground)));
  }

  /** The line below the list while a name is typed: what Enter does, or why it failed. */
  status(t: Theme) {
    const line = this.edit.error ? errorText(t, this.edit.error) : quiet(t, this.edit.busy ? "Working…"
      : this.edit.kind === "new" ? "Enter creates · end with / for a folder · Esc cancels" : "Enter renames · Esc cancels");
    return line.flex_none().px(8).py(4).border_t(1).border_color(t.border).text_size(11);
  }
}
