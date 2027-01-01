// The transcript's fenced code blocks and their read-only editors, which live from one frame to the next. main.ts calls
// startFrame() before a frame draws its blocks and endFrame(cx) after it, and says when the Sessions list hides them.

import { div } from "gpui-kit";
import type { Context } from "gpui-kit";
import type { EditorState as Code } from "gpui-base";
import { v_flex, h_flex, EditorState, Editor } from "gpui-base";
import { theme } from "herdr";
import { diffText, monoFont, prose } from "./ui.ts";
import type { Copied } from "./ui.ts";
import { editorLanguage } from "../logic/segments.ts";
import type { Segment } from "../logic/segments.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

/** What a code block's editor is made from. */
type Wanted = { src: string; lang: string; look: string };
/** A segment of code. */
type Fenced = Extract<Segment, { kind: "code" }>;

type Deps = {
  copied: Copied;             // which Copy button says "✓ Copied"
  replaced: () => boolean;    // the Sessions list is shown in place of the transcript: a frame that drew no block must drop no editor
};

export class CodeBlocks {
  declare d: Deps;
  declare codes: Map<string, Wanted & { state: Code }>;
  declare codesSeen: Set<string>;
  declare codesWanted: Map<string, Wanted>;

  constructor(d: Deps) {
    this.d = d;
    // Code blocks' editors by block id: { state, src, lang, look }; see draw.
    this.codes = new Map();
    this.codesSeen = new Set();
    this.codesWanted = new Map();
  }

  startFrame() { this.codesSeen.clear(); }

  endFrame(cx: Context) { if (this.codesWanted.size) cx.timer.after(0, (cx) => this.makeCodes(cx)); }

  // A fenced block: its language, Copy, and the code. TextView can't color code,
  // so a finished block is a read-only editor; until makeCodes has made that
  // (one frame), and while the block is being written, it's plain text in the
  // same place. A diff is TextView's, with tinted lines.
  draw(s: Fenced, id: string, t: Theme) {
    const uid = `code-${id}`;
    if (/^(diff|patch)$/.test(s.lang)) return div().w_full().pl(s.indent * 8).child(diffText(uid, s.src, t));
    const copied = this.d.copied.is(uid);
    const code = s.closed ? this.editor(uid, s, t) : null;
    const { size, line } = codeSize();
    const height = s.src.split("\n").length * line;
    return v_flex().id(uid).w_full().pl(s.indent * 8).child(
      v_flex().w_full().rounded(8).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
        .child(h_flex().h(28).pl(12).pr(6).items_center().text_size(12).line_height("18px").text_color(t.muted)
          .child(div().flex_1().child(s.lang || "text"))
          .when(s.closed, (el) => el.child(div().id(`${uid}-copy`).px(6).rounded(4).cursor_pointer()
            .text_color(copied ? t.done : t.muted).hover((h) => h.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.d.copied.copy(uid, s.src, cx))
            .child(copied ? "✓ Copied" : "Copy"))))
        // An editor scrolls past its last line, by half its height or three
        // lines, and would keep the wheel for that. Taller than it needs and
        // clipped to the code, it has nothing to scroll: the transcript does.
        .child(!code
          ? div().w_full().pl(12).pr(8).pb(10).when(s.closed, (el) => el.h(height + 10).overflow_hidden())
            .font_family(monoFont()).text_size(size).line_height(`${line}px`).child(s.src)
          : div().w_full().h(height + 10).pl(7).overflow_hidden().child(div().w_full().h(height * 2 + line * 4).line_height(`${line}px`)
            .child(Editor.new(code).font_family(monoFont()).text_size(size).size_full()))));
  }

  // The editor for a block, or null until there is one. States can't be made
  // while drawing, so a new block (or a new theme or size) asks for one here.
  editor(uid: string, s: Fenced, t: Theme) {
    const look = [monoFont(), codeSize().size, t.foreground, t.muted, t.ansi1, t.ansi2, t.ansi3, t.ansi4, t.ansi5, t.ansi6].join();
    const have = this.codes.get(uid);
    this.codesSeen.add(uid);
    if (!have || have.look !== look || have.src !== s.src || have.lang !== s.lang) this.codesWanted.set(uid, { src: s.src, lang: s.lang, look });
    return have?.src === s.src ? have.state : null;
  }

  // Makes the editors the last frame asked for, and lets go of those it didn't draw.
  makeCodes(cx: Context) {
    if (!this.codesWanted.size) return;
    const t = theme();
    for (const [uid, w] of this.codesWanted) {
      this.codes.get(uid)?.state.release();
      this.codes.set(uid, { ...w, state: EditorState.new({
        language: editorLanguage(w.lang), value: w.src, readonly: true, line_numbers: false, folding: false,
        font_family: monoFont(), font_size: codeSize().size,
        syntax: {
          keyword: t.ansi5, string: t.ansi2, comment: t.muted, function: t.ansi4, type: t.ansi3, number: t.ansi1,
          constant: t.ansi6, boolean: t.ansi1, variable: t.foreground, operator: t.muted, punctuation: t.muted, "string.escape": t.ansi6,
        },
      }) });
    }
    this.codesWanted.clear();
    if (!this.d.replaced()) for (const [uid, c] of this.codes) {
      if (!this.codesSeen.has(uid)) { c.state.release(); this.codes.delete(uid); }
    }
    cx.notify();
  }
}

function codeSize() {
  const size = prose().size - 2;
  return { size, line: Math.round(size * 1.55) };
}
