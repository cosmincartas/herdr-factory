// The transcript as it is drawn: its rows (messages, tools, permissions, questions, pictures), the plan, and how it
// follows its end. main.ts says what arrived from the bridge and places its parts.

import { div, image } from "gpui-kit";
import type { ClickEvent, Color, Context, Element } from "gpui-kit";
import type { ScrollHandle as Scroll } from "gpui-base";
import { v_flex, h_flex, TextView, ScrollHandle } from "gpui-base";
import { settings, exec, appHome, writeTextFile } from "herdr";
import { SPIN, md, monoFont, prose, mono, diffText, tinted, meter, fmtK, shortPath } from "./ui.ts";
import type { Copied } from "./ui.ts";
import type { CodeBlocks } from "./code-blocks.ts";
import { segments, hashKey, fence } from "../logic/segments.ts";
import { commandRanges } from "../logic/slash.ts";
import { rows, gapBefore, groupTitle, running, diffStat, duration, turnTokens } from "../logic/groups.ts";
import { answerLines } from "../logic/questions.ts";
import type { Segment } from "../logic/segments.ts";
import type { Group, Row } from "../logic/groups.ts";
import type { BannerItem, ChunkItem, PermissionItem, QuestionItem, ToolItem, Transcript, TurnItem } from "../logic/transcript.ts";
import type { Block, Command, FromView, Render, ToolContent, ToView } from "../../../shared/acp/contract.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

/** A picture asked for with `render`, and its `asset` once it is there. */
type Asset = { state: "pending" | "ok" | "error"; path?: string; width?: number; height?: number; error?: string };
/** A segment of HTML or Mermaid. */
type Drawn = Extract<Segment, { kind: "mermaid" | "html" }>;

const KIND: Record<string, string> = { read: "≡", edit: "✎", delete: "⌫", move: "⇄", search: "⌕", execute: "❯", think: "◌", fetch: "⇣", switch_mode: "⇆", other: "◇" };
const MAX_TOOL_TEXT = 6000;
// What may be wider than the text column: diffs, diagrams, pictures.
const WIDE = 960;
const CLEAR = "#00000000";

type Deps = {
  transcript: Transcript;                                 // the messages: one object for the pane's life, emptied in place
  send: (msg: FromView) => boolean | undefined;           // a picture to draw, a permission's answer; not true: not connected
  cwd: () => string | null;                               // the session's folder; on another machine it comes with hello
  size: () => { width: number; height: number } | null;   // the pane's, at each draw
  copied: Copied;                                         // which Copy button says "✓ Copied"
  code: CodeBlocks["draw"];                               // a fenced block
};

export class TranscriptView {
  declare d: Deps;
  declare assets: Map<string, Asset>;
  declare toggled: Set<string>;
  declare follow: boolean;
  declare scroll: Scroll;

  constructor(d: Deps) {
    this.d = d;
    this.assets = new Map();
    this.toggled = new Set();
    this.follow = true;
    this.scroll = ScrollHandle.new();
  }

  // The scrolled area under the header: the rows, or `instead` in their place.
  area(t: Theme, instead: Element | null) {
    const items = this.d.transcript.items;
    const list = rows(items);
    return v_flex().id("scroll").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
      .on_scroll_wheel((e, cx) => {
        if ((e.delta?.y ?? 0) > 0 && this.follow) { this.follow = false; cx.notify(); }
      })
      .px(22).pt(16).pb(10)
      .children(instead ? [instead] : [
        ...(items.length ? [] : [this.empty(t)]),
        ...list.map((it, i) => this.row(it, gapBefore(list[i - 1], it, (x) => x.kind === "tool" && this.isOpen(x)), t)),
        div().id("end").h(2),
      ]);
  }

  // Back to the end, once the person has scrolled up.
  jump(t: Theme) {
    return h_flex().justify_center().pb(4)
      .child(h_flex().id("jump").px(10).py(3).rounded(10).bg(t.raised).border_1().border_color(t.border).text_size(12).text_color(t.muted)
        .cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.toEnd(); cx.notify(); })
        .child("↓ Latest"));
  }

  toEnd() { this.follow = true; this.scrollToEnd(); }

  scrollToEnd() {
    // The "end" sentinel: after the rows (or after the empty-state card).
    this.scroll.scroll_to_item(Math.max(1, rows(this.d.transcript.items).length));
  }

  assetArrived(msg: Extract<ToView, { t: "asset" }>) {
    this.assets.set(msg.key, msg.error ? { state: "error", error: msg.error } : { state: "ok", path: msg.path, width: msg.width, height: msg.height });
  }

  permit(id: string, optionId: string) {
    this.d.send({ t: "permit", id, optionId });
  }

  asset(key: string, request: Pick<Render, "kind" | "src" | "colors">) {
    let a = this.assets.get(key);
    if (!a) {
      a = { state: "pending" };
      if (this.d.send({ t: "render", key, ...request })) this.assets.set(key, a);
    }
    return a;
  }

  // One row of the transcript, in a centered column of a readable width.
  row(it: Row, gap: number, t: Theme) {
    const wide = it.kind === "agent" // its segments pick their own width
      || (it.kind === "tool" && this.isOpen(it) && (it.children?.length || hasDiff(it)));
    return h_flex().id(`r-${it.uid}`).w_full().flex_shrink_0().justify_center().pt(gap)
      .child(div().w_full().min_w(0).max_w(wide ? WIDE : prose().width).child(this.item(it, t)));
  }

  empty(t: Theme) {
    return v_flex().pt(40).gap(6).items_center().text_color(t.dim)
      .child(div().text_size(28).text_color(t.accent).child("✻"))
      .child(div().text_size(14).text_color(t.muted).child("Claude Code, rendered"))
      .child(div().text_size(12).child("Markdown, Mermaid diagrams and images show inline."));
  }

  // `nested`: a step inside a subagent's card, not a row of the transcript.
  item(it: Row, t: Theme, nested = false): Element {
    switch (it.kind) {
      case "user": return this.user(it, t);
      case "agent": return this.agent(it, t, nested);
      case "thought": return this.thought(it, t);
      case "group": return this.group(it, t);
      case "tool": return it.children?.length ? this.subagent(it, t) : this.tool(it, t);
      case "permission": return this.permission(it, t);
      case "question": return this.question(it, t);
      case "turn": return this.turn(it, t);
      case "banner": return this.banner(it, t);
      case "notice": return div().id(`n-${it.uid}`).text_size(12).text_color(t.dim).child(it.text);
      case "error": return div().id(`e-${it.uid}`).px(10).py(6).rounded(6).bg(t.raised).text_size(12).text_color(t.blocked).child(it.text);
      default: return div();
    }
  }

  user(it: ChunkItem, t: Theme) {
    const i = it.uid;
    return h_flex().id(`u-${i}`).justify_end().child(
      readable(v_flex()).max_w(this.columnWidth() * 0.85).px(12).py(8).gap(6).rounded(10).bg(t.raised).border_1().border_color(t.border)
        .children(it.text ? segments(it.text).map((s, j) => this.segment(s, `u${i}-${j}`, t, this.d.transcript.commands)) : [])
        .children(it.images.map((a, j) => this.picture(`ui-${i}-${j}`, a, t, 240))));
  }

  agent(it: ChunkItem, t: Theme, nested: boolean) {
    const i = it.uid;
    const col = prose().width;
    const box = (el: Element, w: number) => div().w_full().min_w(0).max_w(w > col ? WIDE : col).child(el);
    return readable(v_flex()).id(`a-${i}`).gap(12).w_full().when(!nested, (el) => el.items_center())
      .children(segments(it.text).map((s, j) => box(this.segment(s, `${i}-${j}`, t), this.naturalWidth(s, t))))
      .children(it.images.map((a, j) => box(this.picture(`ai-${i}-${j}`, a, t), a.width ?? 0)));
  }

  // How wide a segment would like to be: a diagram's or a picture's own width, once known.
  naturalWidth(s: Segment, t: Theme) {
    if (s.kind === "mermaid" && s.closed) return (this.asset(...mermaidAsset(s, t)).width ?? 0) + 18;
    if (s.kind === "img") return this.asset(`f:${s.src}`, { kind: "file", src: s.src }).width ?? 0;
    return 0;
  }

  // Under each finished turn: how long it took, its tokens, and Copy for the reply.
  turn(it: TurnItem, t: Theme) {
    const tok = turnTokens(it.usage);
    const parts = [
      it.note,
      it.ms !== null ? duration(it.ms) : null,
      tok ? `↑ ${fmtK(tok.input)}${tok.cached ? ` (${tok.cached}% cached)` : ""}  ↓ ${fmtK(tok.output)}` : null,
    ].filter(Boolean);
    const copied = this.d.copied.is(it.uid);
    return h_flex().id(`turn-${it.uid}`).gap(8).items_center().text_size(12).text_color(t.dim)
      .when(parts.length > 0, (el) => el.child(div().child(parts.join(" · "))))
      .when(Boolean(it.reply), (el) => el.child(div().id(`turnc-${it.uid}`).px(6).py(1).rounded(4).cursor_pointer()
        .text_color(copied ? t.done : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Copy Claude's last reply as Markdown")
        .on_click((_e, cx) => this.d.copied.copy(it.uid, it.reply, cx))
        .child(copied ? "✓ Copied" : "Copy")));
  }

  // A notice from Claude Code: a hook's message, an MCP server that failed, a model fallback.
  banner(it: BannerItem, t: Theme) {
    const [mark, color]: [string, Color] = ({ warning: ["!", t.working], error: ["✕", t.blocked], success: ["✓", t.done] } as Partial<Record<string, [string, Color]>>)[it.severity] ?? ["i", t.accent];
    return h_flex().id(`b-${it.uid}`).w_full().px(10).py(6).gap(8).items_start().rounded(6).bg(t.surface).border_1().border_color(color).text_size(12)
      .child(div().w(10).flex_shrink_0().font_semibold().text_color(color).child(mark))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_medium().child(it.title))
        .when(Boolean(it.description), (el) => el.child(div().text_color(t.muted).child(it.description))));
  }

  // `commands`: the ones to highlight where the text names them.
  segment(s: Segment, id: string, t: Theme, commands: Command[] = null): Element {
    if (s.kind === "md") {
      const view = tinted(md(`md-${id}`, s.text), commandRanges(commands, s.text), t.accent);
      return s.indent ? div().w_full().pl(s.indent * 8).child(view) : view;
    }
    if (s.kind === "img") {
      const a = this.asset(`f:${s.src}`, { kind: "file", src: s.src });
      if (a.state === "ok") return this.picture(`img-${id}`, a, t);
      return div().id(`img-${id}`).text_size(12).text_color(a.state === "error" ? t.blocked : t.dim)
        .child(a.state === "error" ? `[image ${s.alt || s.src}: ${a.error}]` : `Loading ${s.alt || s.src}…`);
    }
    if (s.kind === "html") return this.htmlBlock(s, id, t);
    if (s.kind === "code") return this.d.code(s, id, t);
    // mermaid
    const box = (inner: Element) => v_flex().id(`mm-${id}`).w_full().p(8).rounded(8).bg(t.surface).border_1().border_color(t.border).gap(4)
      .child(div().text_size(12).text_color(t.dim).child("mermaid"))
      .child(inner);
    if (!s.closed) return box(h_flex().gap(6).text_size(12).text_color(t.dim).child(div().frames(SPIN, 90).child(SPIN[0])).child("Drawing diagram…"));
    const a = this.asset(...mermaidAsset(s, t));
    if (a.state === "ok") return box(this.picture(`mmi-${id}`, a, t, this.maxWidth() - 18, true));
    if (a.state === "error") return box(v_flex().gap(4)
      .child(div().text_size(12).text_color(t.blocked).child(`Could not draw this diagram: ${a.error}`))
      .child(mono(`mms-${id}`, fence("", s.src))));
    return box(h_flex().gap(6).text_size(12).text_color(t.dim).child(div().frames(SPIN, 90).child(SPIN[0])).child("Drawing diagram…"));
  }

  // ```html: drawn as native HTML text (structure, no CSS or scripts). Source
  // shows the code; Open shows the page with its CSS in the browser. While the
  // block is still being written it shows as code.
  htmlBlock(s: Drawn, id: string, t: Theme) {
    const key = `hs-${id}`;
    const source = !s.closed || this.toggled.has(key);
    const btn = (bid: string, label: string, fn: (e: ClickEvent, cx: Context) => void) => div().id(bid).px(6).h(18).rounded(4).flex().items_center()
      .text_size(12).text_color(t.dim).cursor_pointer().hover((e) => e.bg(t.hover).text_color(t.foreground))
      .on_click(fn).child(label);
    return v_flex().id(`ht-${id}`).w_full().p(8).rounded(8).bg(t.surface).border_1().border_color(t.border).gap(4)
      .child(h_flex().gap(4).items_center()
        .child(div().flex_1().text_size(12).text_color(t.dim).child(s.closed ? "html" : "html · writing…"))
        .when(s.closed, (el) => el
          .child(btn(`hts-${id}`, source ? "Rendered" : "Source", (_e, cx) => { toggle(this.toggled, key); cx.notify(); }))
          .child(btn(`hto-${id}`, "Open", () => this.openHtml(s.src)))))
      .child(source
        ? mono(`htc-${id}`, fence("html", s.src))
        : TextView.html(`htv-${id}`, htmlText(s.src)).selectable(true));
  }

  // The block as a page in the browser: a content-named file next to the pictures.
  async openHtml(src: string) {
    const page = /<html[\s>]/i.test(src) ? src : `<!doctype html>\n<meta charset="utf-8">\n${src}\n`;
    const path = `${appHome()}/mods/acp-view-assets/${hashKey(page)}.html`;
    await writeTextFile(path, page, null).catch(() => {}); // already there: same content
    exec("xdg-open", [path]).catch(() => {});
  }

  // A picture at its natural size (rendered at 2x for diagrams), shrunk to fit.
  picture(id: string, a: { path?: string; width?: number; height?: number }, t: Theme, maxW = this.maxWidth(), retina = false) {
    let w = a.width || 320, h = a.height || 240;
    if (retina) { w = w / 1; h = h / 1; }
    const scale = Math.min(1, maxW / w);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
    return div().id(id).w(w).h(h).rounded(4).overflow_hidden().cursor_pointer()
      .on_click(() => { exec("xdg-open", [`${appHome()}/${a.path}`]).catch(() => {}); })
      .child(image(a.path).size_full());
  }

  thought(it: ChunkItem, t: Theme) {
    const i = it.uid;
    const open = this.toggled.has(`th-${i}`);
    const first = it.text.trim().split("\n")[0] ?? "";
    return v_flex().id(`th-${i}`).gap(4).px(10).text_color(t.muted)
      .child(h_flex().id(`thh-${i}`).min_h(26).items_center().gap(8).text_size(12.5).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { toggle(this.toggled, `th-${i}`); cx.notify(); })
        .child(div().w(14).flex_shrink_0().text_color(t.dim).child(KIND.think)).child(div().flex_shrink_0().child("Thinking"))
        .child(div().truncate().flex_1().min_w(0).text_color(t.dim).child(open ? "" : first))
        .child(div().text_color(t.dim).child(open ? "▾" : "▸")))
      .when(open, (el) => el.child(readable(div(), 13).ml(6).pl(15).pb(4).border_l_1().border_color(t.border).child(md(`thm-${i}`, it.text))));
  }

  // Reads and searches in a row, as one quiet line that opens to their cards.
  group(g: Group, t: Theme) {
    const open = this.toggled.has(g.uid);
    const now = g.items.findLast(running);
    return v_flex().id(`g-${g.uid}`).w_full().gap(4)
      .child(h_flex().id(`gh-${g.uid}`).h(26).px(10).rounded(6).gap(8).items_center().text_size(12.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { toggle(this.toggled, g.uid); cx.notify(); })
        .child(div().w(14).flex_shrink_0().text_color(t.dim).child(KIND.read))
        .child(div().flex_shrink_0().child(groupTitle(g.items)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(oneLine(now?.title ?? "")))
        .child(now ? div().text_color(t.working).frames(SPIN, 90).child(SPIN[0]) : div().text_color(t.dim).child("✓"))
        .child(div().text_color(t.dim).child(open ? "▾" : "▸")))
      .when(open, (el) => el.child(v_flex().ml(16).pl(8).gap(4).border_l_1().border_color(t.border).children(g.items.map((it) => this.tool(it, t)))));
  }

  // A subagent's card: its steps nested inside, and what it is doing now while closed.
  subagent(it: ToolItem, t: Theme) {
    const key = it.toolCallId;
    const open = this.toggled.has(key);
    // Its report, when it has one, is the card's body: the call's own result only points to it.
    const report = it.children.find(isReport);
    const inside = it.children.filter((c) => c !== report);
    const steps = inside.filter((c) => c.kind === "tool");
    const now = running(it) ? steps.at(-1) : null;
    return v_flex().id(`t-${it.uid}`).w_full().rounded(8).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
      .child(this.toolHead(it, open, t, div().flex_shrink_0().text_color(t.dim).text_size(12).child(`${steps.length} ${steps.length === 1 ? "step" : "steps"}`)))
      .when(Boolean(now) && !open, (el) => el.child(h_flex().px(10).pb(6).pl(32).text_size(12).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(oneLine(now.title || "Working…")))))
      .when(open, (el) => el.child(v_flex().px(10).pb(10).pt(8).gap(8).border_t_1().border_color(t.border)
        .child(v_flex().pl(10).gap(6).border_l_2().border_color(t.accent).children(rows(inside).map((c) => this.item(c, t, true))))
        .children(this.toolBody((report ?? it) as ToolItem, it.uid, t))));
  }

  // A tool card's top line; a click opens or closes it. `extra` sits before the status mark.
  toolHead(it: ToolItem, open: boolean, t: Theme, extra: Element = null) {
    const key = it.toolCallId;
    // Quiet unless it needs a look: running, or failed.
    const color = ({ completed: t.dim, failed: t.blocked, in_progress: t.working, pending: t.dim } as Partial<Record<string, Color>>)[it.status] ?? t.dim;
    const mark = it.status === "completed" ? "✓" : it.status === "failed" ? "✕" : null;
    return h_flex().id(`th-${key}`).h(open ? 30 : 26).px(10).gap(8).items_center().text_size(12.5).cursor_pointer()
      .text_color(open ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { toggle(this.toggled, key); cx.notify(); })
      .child(div().w(14).flex_shrink_0().text_color(open ? t.accent : t.dim).child(KIND[it.toolKind] ?? KIND.other))
      .child(div().flex_1().min_w(0).truncate().font_family(monoFont()).child(oneLine(it.title || it.name || "Tool")))
      .when(Boolean(extra), (el) => el.child(extra))
      .child(mark ? div().text_color(color).child(mark) : div().text_color(color).frames(SPIN, 90).child(SPIN[0]))
      .child(div().text_color(t.dim).child(open ? "▾" : "▸"));
  }

  // Cards start closed, except the ones with a diff.
  isOpen(it: ToolItem) {
    return (hasDiff(it) && !it.children?.length) !== this.toggled.has(it.toolCallId);
  }

  // Closed, it's one plain line; only an open one gets a card's frame.
  tool(it: ToolItem, t: Theme) {
    const open = this.isOpen(it);
    const stat = diffStat(it);
    const counts = stat && h_flex().flex_shrink_0().gap(5).text_size(12)
      .child(div().text_color(t.ansi2 ?? t.done).child(`+${stat.added}`))
      .child(div().text_color(t.ansi1 ?? t.blocked).child(`−${stat.removed}`));
    return v_flex().id(`t-${it.uid}`).w_full().rounded(8).border_1().border_color(open ? t.border : CLEAR).when(open, (el) => el.bg(t.surface)).overflow_hidden()
      .child(this.toolHead(it, open, t, counts))
      .when(open, (el) => el.child(v_flex().px(10).pb(10).pt(8).gap(8).border_t_1().border_color(t.border).children(this.toolBody(it, it.uid, t))));
  }

  toolBody(it: ToolItem, i: number, t: Theme): Element[] {
    if (isReport(it)) return [readable(div()).child(md(`tr-${i}`, it.rawInput.message))];
    const out: Element[] = [];
    const cmd = it.rawInput?.command;
    if (cmd) out.push(mono(`tc-${i}`, fence("sh", "$ " + cmd)));
    // Takes the content for a list, which the agent need not send (a string would throw here).
    ((it.content ?? []) as ToolContent[]).forEach((c, j) => {
      if (c.type === "diff") {
        out.push(div().text_size(12).text_color(t.muted).child(`${c.isNew ? "new file " : ""}${shortPath(c.path, this.d.cwd())}`));
        out.push(diffText(`td-${i}-${j}`, c.unified.replace(/^(---|\+\+\+) .*\n?/gm, ""), t));
      } else if (c.type === "content") {
        const b: Block | Record<string, never> = c.content ?? {};
        if (b.type === "image" && b.path) out.push(this.picture(`tim-${i}-${j}`, b, t));
        else if (b.type === "text" && b.text?.trim()) out.push(mono(`tt-${i}-${j}`, fenced(b.text)));
      } else if (c.type === "terminal") {
        out.push(div().text_size(12).text_color(t.dim).child("(terminal output)"));
      }
    });
    if (!out.length || (out.length === 1 && cmd)) {
      if (typeof it.rawOutput === "string" && it.rawOutput.trim()) out.push(mono(`to-${i}`, fenced(it.rawOutput)));
      else if (!cmd && it.rawInput && Object.keys(it.rawInput).length) out.push(mono(`ti-${i}`, fence("json", JSON.stringify(it.rawInput, null, 2).slice(0, MAX_TOOL_TEXT))));
    }
    if (!out.length) out.push(div().text_size(12).text_color(t.dim).child("No output."));
    return out;
  }

  permission(it: PermissionItem, t: Theme) {
    const i = it.uid;
    const answered = it.answer !== undefined;
    const chosen = it.options.find((o) => o.optionId === it.answer);
    const tc = it.toolCall ?? {};
    return v_flex().id(`p-${i}`).w_full().p(12).gap(8).rounded(8).border_1().border_color(answered ? t.border : t.blocked).bg(t.surface)
      .child(h_flex().gap(8).text_size(12.5)
        .child(div().text_color(t.blocked).child("⚑"))
        .child(div().font_semibold().child("Permission"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).font_family(monoFont()).child(oneLine(tc.title ?? ""))))
      .when(Boolean(tc.rawInput?.command), (el) => el.child(mono(`pc-${i}`, fence("sh", "$ " + tc.rawInput.command))))
      .when(answered, (el) => el.child(div().text_size(12).text_color(t.dim).child(chosen ? `Answered: ${chosen.name}` : "Cancelled")))
      .when(!answered, (el) => el.child(h_flex().gap(6).flex_wrap().children(it.options.map((o) => {
        const allow = o.kind?.startsWith("allow");
        return h_flex().id(`po-${i}-${o.optionId}`).h(28).px(12).items_center().rounded(6).text_size(12).cursor_pointer()
          .bg(allow ? t.solid : t.raised).text_color(allow ? t.solid_foreground : t.foreground).border_1().border_color(allow ? t.solid : t.input)
          .hover((s) => s.opacity(0.85))
          .on_click(() => this.permit(it.id, o.optionId))
          .child(o.name);
      }))));
  }

  // The transcript's record of a question: where to answer it, then what was answered.
  question(it: QuestionItem, t: Theme) {
    const i = it.uid;
    const answered = it.answer !== undefined;
    const card = v_flex().id(`q-${i}`).w_full().p(12).gap(6).rounded(8).border_1().border_color(answered ? t.border : t.blocked).bg(t.surface)
      .child(h_flex().gap(8).text_size(12.5).items_center()
        .child(div().text_color(answered ? t.accent : t.blocked).font_semibold().child("?"))
        .child(div().font_semibold().child(answered ? "Claude asked" : "Claude asks"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(it.fields.length > 1 ? `${it.fields.length} questions` : it.message)));
    if (!answered) return card.child(div().text_size(12).text_color(t.muted).child("Answer it below, above the message box."));
    return card.children(answerLines(it.fields, it.answer).map((l, j) => h_flex().id(`qa-${i}-${j}`).gap(8).text_size(12)
      .when(Boolean(l.title), (el) => el.child(div().flex_shrink_0().max_w(320).truncate().text_color(t.muted).child(l.title)))
      .child(div().flex_1().min_w(0).text_color(it.answer.action === "accept" ? t.foreground : t.dim).child(l.text))));
  }

  // The current plan, pinned above the message box: progress and the current
  // step on one line, every step when opened.
  plan(entries: Transcript["plan"], t: Theme) {
    const mark: Record<string, string> = { completed: "✓", in_progress: "◐", pending: "○" };
    const open = this.toggled.has("plan");
    const done = entries.filter((e) => e.status === "completed").length;
    const all = done === entries.length;
    const now = entries.find((e) => e.status === "in_progress") ?? entries.find((e) => e.status !== "completed");
    return v_flex().id("plan").px(14).py(6).gap(6).border_t_1().border_color(t.border).bg(t.chrome).text_size(12)
      .child(h_flex().id("plan-head").gap(8).items_center().cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { toggle(this.toggled, "plan"); cx.notify(); })
        .child(div().text_color(t.dim).child(open ? "▾" : "▸"))
        .child(div().flex_shrink_0().font_medium().child(`Plan ${done}/${entries.length}`))
        .child(meter(72, done / entries.length, all ? t.done : t.accent, t))
        .child(div().flex_1().min_w(0).truncate().text_color(all ? t.done : t.dim).child(all ? "Done" : now?.content ?? "")))
      .when(open, (el) => el.child(v_flex().id("plan-list").max_h(200).overflow_y_scrollbar().pl(18).gap(3)
        .children(entries.map((e, j) => h_flex().id(`ple-${j}`).gap(8).items_start()
          .child(div().w(12).flex_shrink_0().text_color(e.status === "completed" ? t.done : e.status === "in_progress" ? t.working : t.dim).child(mark[e.status] ?? "○"))
          .child(div().flex_1().min_w(0).text_color(e.status === "completed" ? t.dim : t.foreground).child(e.content))))));
  }

  maxWidth() {
    return Math.min(WIDE, Math.max(160, (this.d.size()?.width ?? 760) - 52));
  }

  columnWidth() {
    return Math.min(prose().width, this.maxWidth());
  }
}

// --- helpers ---------------------------------------------------------------------------

// What TextView.html can draw: the body's markup, without comments and the
// elements that only mean something with CSS, scripts or a canvas.
function htmlText(src: string) {
  let s = src.replace(/<!--[\s\S]*?-->/g, "");
  const body = /<body[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(s);
  if (body) s = body[1];
  s = s.replace(/<(script|style|head|title|template|noscript|svg|canvas|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|link|meta|base)\b[^>]*>/gi, "")
    // What TextView.html drops or draws unreadably (white on yellow):
    .replace(/<\/?mark\b[^>]*>/gi, "")
    .replace(/<hr\b[^>]*>/gi, "<p>\u2015\u2015\u2015</p>")
    .replace(/<br\b[^>]*>/gi, "</p><p>");
  return s.trim() || "<p><em>Nothing to show without CSS or scripts: use Open.</em></p>";
}

function fenced(text: string) {
  const s = text.length > MAX_TOOL_TEXT ? text.slice(0, MAX_TOOL_TEXT) + "\n…" : text;
  return fence("", s.replace(/\n+$/, ""));
}

// A title of several lines (a script, say) on the one line there is for it.
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

// Takes the content for a list, which the agent need not send (a string would throw here).
const hasDiff = (it: ToolItem) => ((it.content ?? []) as ToolContent[]).some((c) => c.type === "diff");

// Sets an element's text up for reading. Herdr's own Geist has one weight, so
// bold and italic look like the rest in it; fonts/ has the same face with both.
// A layout's or the person's own ui_font is used as it is.
function readable(el: Element, size = prose().size) {
  const own = settings().ui_font_family as string | undefined;
  return el.text_size(size).line_height(`${Math.round(size * 1.6)}px`).font_family(!own || own === "Geist" ? "Geist Prose" : own);
}

function mermaidAsset(s: Drawn, t: Theme): [string, Pick<Render, "kind" | "src" | "colors">] {
  const colors = mermaidColors(t);
  return [`m:${hashKey(s.src + JSON.stringify(colors))}`, { kind: "mermaid", src: s.src, colors }];
}

// A subagent's last step: what it reports back, as Markdown.
const isReport = (it: { kind: string; name?: unknown; rawInput?: ToolItem["rawInput"] }) => it.name === "SubagentHandback" && typeof it.rawInput?.message === "string";

function toggle(set: Set<string>, key: string) {
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

function mermaidColors(t: Theme) {
  const c = (x: string) => (typeof x === "string" ? x.slice(0, 7) : undefined);
  return { bg: c(t.surface), fg: c(t.foreground), line: c(t.muted), accent: c(t.accent), muted: c(t.dim), surface: c(t.raised), border: c(t.border) };
}
