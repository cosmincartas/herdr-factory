// md-preview: a pane that shows a Markdown file rendered, and follows it as it changes.
//
// Opened by herdr-explorer (the eye on a .md row, or `p`) with
//   run("pane.split", { direction: "right", mod: "md-preview", props: { tab, file, on } })
// One preview per tab: later requests for the same tab go through the shared value
// "md-preview.show" ({ [tab]: { file, on, at } }), so the open pane switches files instead of
// another pane opening. A pane without a tab in its props shows props.file only.
import { div, svg, View } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { checking, props, readTextFile, shared, theme, watchFolder } from "herdr";
import type { AsyncContext, Color, Context } from "gpui-kit";
import type { FolderWatch } from "herdr";

export const SHOW = "md-preview.show";
const ICON = (name: string) => `mods/md-preview/${name}.svg`;
/** How often the file is read again besides the folder watch (remote files, ignored folders). */
const POLL = 3000;

const dirOf = (path: string) => { const at = path.lastIndexOf("/"); return at > 0 ? path.slice(0, at) : "/"; };
const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The file to show, and when it was asked for. */
type Want = { file: string | null; on: string | null; at: number };

/** The colors of `theme()`, by name: Herdr's types say only that they are strings. */
type Theme = Record<string, Color>;

export default class MarkdownPreview extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare tab: string | null;
  declare want: Want;
  declare file: string | null;
  declare on: string | null;
  declare text: string | null;
  declare error: string | null;
  declare loading: boolean;
  declare watch: FolderWatch | null;
  declare gen: number;

  init(_props: unknown, cx: AsyncContext) {
    const p: { tab?: string; file?: string; on?: string | null } = props() ?? {};
    this.tab = p.tab ?? null;
    this.want = { file: p.file ?? null, on: p.on ?? null, at: 0 };
    this.file = null; this.on = null;
    this.text = null; this.error = null; this.loading = false;
    this.watch = null; this.gen = 0;
    if (checking()) return;
    // Render notes the file to show (wanted); loading starts from a timer, not from render.
    cx.timer.every(200, cx => this.settle(cx));
    cx.timer.every(POLL, cx => { if (this.file) this.load(cx); });
  }

  /** The file this pane should show: the newest request for its tab, else its props. */
  wanted() {
    // shared() is unknown: SHOW holds a request per tab.
    const req = this.tab ? (shared(SHOW) as Record<string, Want> | null)?.[this.tab] : null;
    if (req?.file && req.at > this.want.at) this.want = { file: req.file, on: req.on ?? null, at: req.at };
    return this.want;
  }

  settle(cx: AsyncContext) {
    const w = this.wanted();
    if (!w.file || (w.file === this.file && w.on === this.on)) return;
    this.file = w.file; this.on = w.on;
    this.text = null; this.error = null;
    this.watch?.cancel(); this.watch = null;
    const gen = ++this.gen;
    this.load(cx);
    if (!this.on) cx.spawn(async cx => this.follow(gen, cx));
    cx.notify();
  }

  /** Reloads on changes in the file's folder (this computer only; POLL covers the rest). */
  async follow(gen: number, cx: AsyncContext) {
    const dir = dirOf(this.file), name = this.file;
    while (gen === this.gen) {
      try {
        this.watch = watchFolder(dir);
        const changed = await this.watch;
        if (gen !== this.gen) return;
        if (changed.some(p => p === name || p === dir)) await this.load(cx);
      } catch { await cx.sleep(POLL); }
    }
  }

  async load(cx: Context) {
    if (this.loading) return;
    this.loading = true;
    const file = this.file, on = this.on;
    try {
      const text = await readTextFile(file, { on });
      if (file !== this.file || on !== this.on) return;
      const error = text === null ? "File not found" : null;
      if (text !== this.text || error !== this.error) { this.text = text; this.error = error; cx.notify(); }
    } catch (e) {
      if (file === this.file) { this.error = String((e as Error)?.message ?? e); cx.notify(); }  // whatever was thrown
    } finally { this.loading = false; }
  }

  render(cx: Context) {
    this.wanted();
    const t = theme() as Theme;
    const name = this.file ? baseOf(this.file) : "Markdown preview";
    const where = this.file ? dirOf(this.file) + (this.on ? ` on ${this.on}` : "") : "";
    const header = h_flex().flex_none().h(32).px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .child(svg(ICON("eye")).size(14).flex_none().text_color(t.muted))
      .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(where))
      .child(h_flex().id("md-preview-reload").flex_none().p(4).rounded(4).cursor_pointer().text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Reload")
        .on_click((_e, cx) => { this.load(cx); })
        .child(svg(ICON("refresh-cw")).size(12)));
    const body = this.error ? div().p(16).text_size(12).text_color(t.ansi1).child(this.error)
      : this.text === null ? div().p(16).text_size(12).text_color(t.muted).child(this.file ? "Loading…" : "No file")
      : TextView.markdown("md-preview-text", this.text).selectable(true);
    return v_flex().id("md-preview").size_full().min_h(0).overflow_hidden()
      .bg(t.background).text_color(t.foreground)
      .child(header)
      .child(div().id("md-preview-scroll").flex_1().min_h(0).overflow_y_scrollbar()
        .child(div().w_full().max_w(880).mx_auto().px(24).py(16).text_size(14).child(body)));
  }

  async close() {
    this.gen++;
    this.watch?.cancel();
  }
}
