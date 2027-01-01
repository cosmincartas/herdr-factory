// What the tree, Find files and Search do alike as lists of rows: the keys that move, g and the gw labels, the virtual
// list, and the row of a file or folder. A list never sees what its rows are: its owner keeps the selection.
import { div, svg } from "gpui-kit";
import type { Context, ItemRange, NativeElement } from "gpui-kit";
import { h_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from "gpui-base";
import type { Mark } from "../data/listing.ts";
import { isMarkdown } from "../data/preview.ts";
import type { Range } from "../logic/search.ts";
import { clamp } from "../../../shared/ui/text.ts";
import { CLEAR } from "../../../shared/ui/elements.ts";
import { ICON, ROW_H, spans } from "./ui.ts";
import type { InputName, Place } from "./ui.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

/** A row of the tree or of the Find files matches. */
export type Row = { path: string; name: string; depth: number; dir: boolean; edit?: boolean; hits?: Range[] };
type Jump = { list: "tree" | "find"; at: Map<string, number>; byIndex: Map<number, string>; typed: string };
/** Where the next key goes before a list sees it. One for the panel. */
export type Keyboard = { typing: InputName | null; pending: "g" | null; jump: Jump | null };
export type Git = { marks: Record<string, Mark>; dirty: Set<string> };
/** What a list gives: how many rows it has now, and how to select one. */
type Source = {
  count: () => number;
  /** Selects row i, or the nearest row the list allows. → the index it selected, -1 when it selected none. */
  select: (i: number) => number;
};

/** `gw` labels, like Helix's jump-label-alphabet: one letter while the rows fit, else two. */
const JUMP_ALPHABET = "abcdefghijklmnopqrstuvwxyz";
const jumpLabels = (n: number) => n <= JUMP_ALPHABET.length ? [...JUMP_ALPHABET].slice(0, n)
  : [...JUMP_ALPHABET].flatMap(a => [...JUMP_ALPHABET].map(b => a + b)).slice(0, n);
/** Padding around the tree and Find files rows, and under the search results. */
export const LIST_PAD = 8;
/** The tree row key of the name being typed for a new entry (no path holds a NUL). */
export const NEW_ROW = "\0new";
/** A press this close to a row list's right edge lands on a Markdown row's eye (its row's 8 px
 *  right padding, the 16 px eye, and the list's 4 px padding). */
const EYE_ZONE = 30;

export class RowList {
  declare name: "tree" | "find" | "search";
  declare keyboard: Pick<Keyboard, "pending" | "jump">;
  declare rows: Source;
  declare scroll: VirtualListScrollHandle;
  /** How far from the row list's right edge the last press was. */
  declare pressFromRight?: number | null;

  constructor(name: "tree" | "find" | "search", keyboard: Pick<Keyboard, "pending" | "jump">, rows: Source) {
    this.name = name;
    this.keyboard = keyboard;
    this.rows = rows;
    this.scroll = VirtualListScrollHandle.new();
  }

  /** Clamps n to the rows, selects, and scrolls to what was selected. */
  to(n: number) {
    this.land(clamp(n, this.rows.count() - 1));
  }

  land(i: number) {
    const at = this.rows.select(i);
    if (at >= 0) this.scroll.scroll_to_item(at);
  }

  /** A key that moves, or g, on a list that has the keyboard. `at`: the selected row, -1 for none, and then the first
   *  key that moves lands on the top row. → took the key. */
  moveKey(k: string, at: number) {
    const count = this.rows.count(), by = (n: number) => this.to(at < 0 ? 0 : at + n);
    switch (k) {
      case "j": case "down": by(1); break;
      case "k": case "up": by(-1); break;
      case "g": this.keyboard.pending = "g"; break;
      case "home": this.to(at - count); break;
      case "shift-g": case "end": this.to(count - 1); break;
      case "ctrl-d": case "pagedown": by(15); break;
      case "ctrl-u": case "pageup": by(-15); break;
      default: return false;
    }
    return true;
  }

  /** The keys that move while the list's input has the keyboard: letters type. → took the key. */
  typingKey(k: string, at: number) {
    switch (k) {
      case "down": case "ctrl-n": this.to(at + 1); break;
      case "up": case "ctrl-p": this.to(at - 1); break;
      case "pagedown": this.to(at + 15); break;
      case "pageup": this.to(at - 15); break;
      default: return false;
    }
    return true;
  }

  // After `g`, like Helix's goto mode: gg the top, ge the end, gw jump labels. Any other key cancels.
  gotoKey(k: string) {
    this.keyboard.pending = null;
    if (k === "g") this.to(0);
    else if (k === "e") this.to(this.rows.count() - 1);
    else if (k === "w") this.startJump();
    return true;
  }

  /** gw: labels the tree or Find files rows on screen. Search results vary in height, so not there. */
  startJump() {
    const name = this.name;
    if (name === "search") return;
    const count = this.rows.count();
    if (!count) return;
    const [first, last] = this.visibleRange(count);
    const labels = jumpLabels(last - first + 1), at = new Map<string, number>(), byIndex = new Map<number, string>();
    labels.forEach((l, n) => { at.set(l, first + n); byIndex.set(first + n, l); });
    this.keyboard.jump = { list: name, at, byIndex, typed: "" };
  }

  /** The rows at least half on screen. The list holds only rows, so no note or padding is above them. */
  visibleRange(count: number) {
    const fallback = [0, Math.min(count, JUMP_ALPHABET.length) - 1];
    if (typeof this.scroll.offset !== "function") return fallback;
    const y = this.scroll.offset().y, h = this.scroll.viewport_size().height;
    if (!(h > 0)) return fallback;
    const first = clamp(Math.ceil((y - ROW_H / 2) / ROW_H), count - 1);
    const last = clamp(Math.floor((y + h - ROW_H / 2) / ROW_H), count - 1);
    return [first, Math.max(first, last)];
  }

  /** A key while this list's labels show. */
  jumpKey(k: string) {
    const jump = this.keyboard.jump, typed = jump.typed + k;
    const hits = /^[a-z]$/.test(k) ? [...jump.at.keys()].filter(l => l.startsWith(typed)) : [];
    if (hits.length === 1 && hits[0] === typed) {
      this.keyboard.jump = null;
      this.land(jump.at.get(typed));
    } else if (hits.length) jump.typed = typed;
    else this.keyboard.jump = null;  // Esc or a key that is no label
    return true;
  }

  /** The gw label still to type on row `i`, or null. */
  labelFor(i: number) {
    const jump = this.keyboard.jump;
    const l = jump?.list === this.name ? jump.byIndex.get(i) : null;
    return l && l.startsWith(jump.typed) ? l.slice(jump.typed.length) : null;
  }

  /** Whether the gw labels are on this list. */
  jumping() {
    return this.keyboard.jump?.list === this.name;
  }

  /** True when the press that led to this click was on `row`'s eye (a Markdown file's). */
  onEye(row: Row) {
    const x = this.pressFromRight;
    this.pressFromRight = null;
    return !row.dir && isMarkdown(row.name) && x != null && x <= EYE_ZONE;
  }

  /** A virtual row area's shared wiring (P2): the list — `sizes` is one height or one per row —
   *  its paired scrollbar, and clicks keyed by row, inside `area`. */
  draw(area: NativeElement, { rows, sizes, onClick, build }: {
    rows: { key?: string; path: string }[]; sizes: number | number[];
    onClick: (key: string, cx: Context) => void; build: (range: ItemRange) => NativeElement[];
  }) {
    const id = `herdr-explorer-${this.name}-rows`;
    return area
      // Rows can't have handlers of their own, so the eye's click is told apart by where the
      // press was (onEye): this sees it before the list's on_item_click.
      .on_mouse_down("left", e => {
        const b = e.bounds, at = e.local_position;
        this.pressFromRight = b && at ? b.width - at.x : null;
      })
      .child(v_virtual_list(id, rows.length, sizes,
        i => rows[i]?.key ?? rows[i]?.path ?? String(i), build)
        .size_full().track_scroll(this.scroll)
        .on_item_click((key, cx) => onClick(key, cx)))
      .child(Scrollbar.vertical(id).absolute().inset_0());
  }
}

const markColor = (mark: Mark, t: Theme) => (mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.ansi3);

/** One row of the tree or of the Find files matches: chevron, folder or file icon, name, git mark. */
/** `label`: its gw label, drawn over the start of the name like Helix's; `jumping` dims the rest. */
export function nodeRow(r: Row, { id, open, selected, active, hits, label, jumping }:
  { id: string; open: boolean; selected: boolean; active: boolean; hits?: Range[]; label: string | null; jumping: boolean },
  place: Readonly<Place>, git: Git, t: Theme) {
  const abs = `${place.root}/${r.path}`, mark = git.marks[abs], dirty = r.dir && git.dirty.has(abs);
  const color = jumping ? t.muted : mark ? markColor(mark, t) : dirty ? t.ansi3 : t.foreground;
  const name = label ? h_flex().min_w(0).overflow_hidden()
      .child(div().flex_none().font_semibold().text_color(t.accent).child(label))
      .child(div().min_w(0).truncate().text_color(color).child(r.name.slice(label.length)))
    : hits?.length && !jumping ? spans(r.name, hits, t, color)
    : div().min_w(0).truncate().text_color(color).child(r.name);
  return h_flex().id(id).h(ROW_H).flex_none().w_full().pl(8 + r.depth * 16).pr(8).gap(4).items_center()
    .rounded(4).border_1().border_color(selected ? t.border : CLEAR).cursor_pointer().text_size(12)
    .when(selected, el => el.bg(active ? t.selected : t.hover))
    .when(!selected, el => el.hover(s => s.bg(t.hover)))
    .drag_paths([abs], { on: place.on })
    .child(r.dir ? svg(ICON(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.muted) : div().size(12).flex_none())
    .child(svg(ICON(r.dir ? (open ? "folder-open" : "folder") : "file")).size(12).flex_none().text_color(t.muted))
    .child(name)
    .when(Boolean(mark) || dirty, el => el.child(div().ml_auto().mr(8).flex_none().text_size(10).font_semibold()
      .text_color(color).child(mark || "•")))
    .when(!r.dir && isMarkdown(r.name), el => el.child(h_flex().flex_none().size(16).justify_center().items_center()
      .rounded(3).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .when(!mark && !dirty, el => el.ml_auto())
      .child(svg(ICON("eye")).size(12))));
}
