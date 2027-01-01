// The message box: its text, the attached pictures, the `/` list of commands, Claude's suggested message and its keys.
// main.ts sends the message, says when Send and Stop apply, and hands in the question form and the controls to draw.

import { div } from "gpui-kit";
import type { Context, Element } from "gpui-kit";
import type { ScrollHandle as Scroll, TextareaState as Textbox } from "gpui-base";
import { v_flex, h_flex, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { exec, appHome, notify } from "herdr";
import { newId, LARGE } from "./ui.ts";
import { button, wash } from "../../../shared/ui/elements.ts";
import { baseOf, messageOf, oneLine } from "../../../shared/ui/text.ts";
import { slashMatches, completion, commandRanges, kindLabel } from "../logic/slash.ts";
import type { Transcript } from "../logic/transcript.ts";
import type { Command, FromView } from "../../../shared/acp/contract.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

const SLASH_KEYS = [
  ["up", "acp_slash_up"], ["ctrl-p", "acp_slash_up"],
  ["down", "acp_slash_down"], ["ctrl-n", "acp_slash_down"],
  ["tab", "acp_slash_complete"], ["escape", "acp_slash_close"],
];
const PLACEHOLDER = "Message Claude — Enter to send, Shift+Enter for a new line, paste or drop images to attach";

type Deps = {
  transcript: Transcript;                         // the commands, the suggested message, a permission that waits, whether Claude exited
  send: (msg: FromView) => boolean | undefined;   // the message; not true: not connected, and the text stays
  live: () => boolean;                            // connected: Send works
  working: () => number;                          // turns that run: Stop in place of Send, and no suggestion
  asking: () => boolean;                          // a question is open: no suggestion
  stop: () => void;                               // Stop (main's cancel)
  sent: () => void;                               // a message went: the transcript follows its end again
};

export class Composer {
  declare d: Deps;
  declare input: Textbox;
  declare attachments: string[];
  declare pasting: Promise<void> | null;
  declare slashIndex: number;
  declare slashClosed: string | null;
  declare slashScroll: Scroll;
  declare marked: string;

  constructor(d: Deps) {
    this.d = d;
    this.attachments = [];
    this.pasting = null;
    // The `/` panel: the highlighted command, and the text Esc closed it on.
    this.slashIndex = 0;
    this.slashClosed = null;
    this.slashScroll = ScrollHandle.new();
    // The composer's text when its commands were last marked; see markCommands.
    this.marked = "";

    // No placeholder of its own: the composer draws it, or Claude's suggested next message.
    this.input = TextareaState.new({});
    this.input.set_auto_grow(1, 10);
    this.input.on("submit", (e, cx) => {
      if (e?.shift) return;
      const list = this.slashList();
      if (list?.length) this.chooseSlash(list[Math.min(this.slashIndex, list.length - 1)], true, cx);
      else this.submit(cx);
    });
    this.input.on("change", (_e, cx) => {
      this.slashIndex = 0;
      if (this.input.value() !== this.slashClosed) this.slashClosed = null;
      // Marking is a step of its own for Undo and leaves the text as it was:
      // marking again after that step is undone would trap Undo there.
      if (this.input.value() !== this.marked) this.markCommands();
      cx.notify();
    });
    // A paste with no text in it: attach the clipboard's image.
    this.input.on("paste_other", (_e, cx) => this.pasteImage(cx));
  }

  // The bindings are the application's: main.ts has them made once, from init.
  bindKeys(cx: Context) {
    // The `/` panel's keys. "AcpSlash > Input" matches at the textarea itself,
    // as deep as its own bindings, and a later binding wins a tie. Each context
    // is bound on its own: a list is all-or-nothing, so one predicate the app
    // can't parse must not take the other down with it.
    for (const context of ["AcpSlash > Input", "AcpSlash"]) {
      try {
        cx.bind_keys(SLASH_KEYS.map(([keystroke, action]) => ({ keystroke, action, context })));
      } catch {}
    }
    // Tab takes the suggested message while the composer is empty and shows one.
    for (const context of ["AcpSuggest > Input", "AcpSuggest"]) {
      try {
        cx.bind_keys([{ keystroke: "tab", action: "acp_suggest_accept", context }]);
      } catch {}
    }
  }

  focus() { this.input.focus(); }

  submit(cx: Context) {
    // An image still being pasted belongs to this message.
    if (this.pasting) {
      cx.spawn(async (cx) => { await this.pasting; this.submit(cx); });
      return;
    }
    const text = this.input.value().replace(/\s+$/, "");
    if (!text && !this.attachments.length) return;
    if (!this.d.send({ t: "prompt", text, images: this.attachments })) return;
    this.input.set_value("");
    this.marked = "";
    this.attachments = [];
    this.d.sent();
    cx.notify();
  }

  // Claude's predicted next message, while the composer is empty and it's the person's turn.
  suggested() {
    const tr = this.d.transcript;
    if (this.d.working() || tr.exited || this.d.asking() || tr.pendingPermission || this.input.value()) return null;
    return tr.suggestion;
  }

  takeSuggestion(cx: Context) {
    const text = this.suggested();
    if (!text) return;
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.markCommands();
    this.input.focus();
    cx.notify();
  }

  // The commands the `/` panel offers for the composer's text, or null when it's closed.
  slashList() {
    const text = this.input.value();
    if (text === this.slashClosed) return null;
    return slashMatches(this.d.transcript.commands, text);
  }

  // Enter (run) sends a command that takes no input, or one whose whole name
  // is typed already; otherwise, and on Tab or a click, the name goes in the
  // composer for its arguments to follow.
  chooseSlash(c: Command, run: boolean, cx: Context) {
    if (run && (!c.input || this.input.value() === `/${c.name}`)) {
      this.input.set_value(`/${c.name}`);
      this.submit(cx);
      return;
    }
    const text = completion(c);
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.markCommands();
    this.input.focus();
    cx.notify();
  }

  // Makes the commands named in the composer inline tokens, which it draws in
  // color; value() keeps their text. A token is deleted whole, so a name only
  // becomes one once a space or a new line follows it, and is text again when
  // more is typed onto it.
  markCommands() {
    const text = this.input.value();
    this.marked = text;
    const want = commandRanges(this.d.transcript.commands, text).filter((r) => /\s/.test(text[r.end] ?? ""));
    const have = this.input.tokens();
    const same = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start === b.start && a.end === b.end;
    const stale = have.filter((h) => !want.some((r) => same(r, h.range)));
    const fresh = want.filter((r) => !have.some((h) => same(r, h.range)));
    if (!stale.length && !fresh.length) return;
    const cursor = this.input.selected_range();
    for (const { range, token } of stale) {
      this.input.set_selected_range(range);
      this.input.replace(token.text);
    }
    for (const r of fresh) this.input.replace_range_with_token(r, { id: newId(), text: text.slice(r.start, r.end) });
    this.input.set_selected_range(cursor);
  }

  // ↑/↓ (or Ctrl+P/Ctrl+N) move the highlight, Tab completes, Esc closes.
  // These come in as actions (SLASH_KEYS), not key events: the textarea's own
  // bindings (move the cursor, indent, unselect) run before any on_key_down
  // above it, so a key handler on the composer never sees these keys.
  slashAction(what: "up" | "down" | "complete" | "close", cx: Context) {
    const list = this.slashList();
    if (!list?.length) return;
    const sel = Math.min(this.slashIndex, list.length - 1);
    if (what === "complete") this.chooseSlash(list[sel], false, cx);
    else if (what === "close") this.slashClosed = this.input.value();
    else {
      this.slashIndex = (sel + (what === "down" ? 1 : -1) + list.length) % list.length;
      this.slashScroll.scroll_to_item(this.slashIndex);
    }
    cx.notify();
  }

  attach(paths: string[]) {
    for (const p of paths) if (/\.(png|jpe?g|gif|webp)$/i.test(p) && !this.attachments.includes(p)) this.attachments.push(p);
  }

  dropAttachments() { this.attachments = []; }

  // The mod API reads only text from the clipboard, so a script saves the image to a file.
  pasteImage(cx: Context) {
    if (this.pasting) return;
    this.pasting = exec("sh", [`${appHome()}/mods/acp-view/clipboard-image.sh`], { timeout: 10000 })
      .catch((e) => ({ code: 1, stdout: "", stderr: messageOf(e) }))
      .then((r) => {
        this.pasting = null;
        if (r.code === 0) this.attach([r.stdout.trim()]);
        else notify({ title: "Could not paste an image", body: r.stderr.trim() || "Reading the clipboard failed", level: "warning" });
      });
    cx.spawn(async (cx) => { await this.pasting; cx.notify(); });
  }

  draw(t: Theme, form: Element | null, controls: Element | null) {
    const live = this.d.live() && !this.d.transcript.exited;
    const pendingPerm = this.d.transcript.pendingPermission;
    const slash = this.slashList();
    const suggestion = this.suggested();
    return v_flex().px(14).pt(8).pb(12).gap(6).border_t_1().border_color(t.border).bg(t.chrome)
      .when(this.attachments.length > 0, (el) => el.child(h_flex().gap(6).flex_wrap().children(this.attachments.map((p, j) =>
        h_flex().id(`att-${j}`).gap(6).px(8).py(2).rounded(6).bg(t.raised).text_size(12).items_center()
          .child(div().child(baseOf(p)))
          .child(div().id(`attx-${j}`).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.attachments.splice(j, 1); cx.notify(); }).child("✕"))))))
      .when(Boolean(pendingPerm), (el) => el.child(div().text_size(12).text_color(t.blocked).child("Claude is waiting for a permission answer above.")))
      .when(Boolean(form), (el) => el.child(form))
      .when(Boolean(slash?.length), (el) => el.child(this.slashPanel(slash, t)))
      .child(h_flex().gap(8).items_end()
        .child(div().id("composer-box")
          // Only while the panel is open, so ↑/↓/Tab/Esc are the textarea's otherwise.
          .when(Boolean(slash?.length), (el) => el.key_context("AcpSlash"))
          .when(Boolean(suggestion), (el) => el.key_context("AcpSuggest"))
          .on_action("acp_suggest_accept", (_e, cx) => this.takeSuggestion(cx))
          .on_action("acp_slash_up", (_e, cx) => this.slashAction("up", cx))
          .on_action("acp_slash_down", (_e, cx) => this.slashAction("down", cx))
          .on_action("acp_slash_complete", (_e, cx) => this.slashAction("complete", cx))
          .on_action("acp_slash_close", (_e, cx) => this.slashAction("close", cx))
          .relative().flex_1().min_w(0).rounded(8).border_1().border_color(t.input).bg(t.background).px(10).py(6)
          .child(Textarea.new(this.input).w_full().text_size(13.5).text_color(t.foreground)
            .token((s) => div().rounded(3).bg(s.selected ? t.selected : wash(t.accent, 0.2) ?? t.raised).text_color(t.accent).child(s.token.text)))
          .when(!this.input.value(), (el) => el.child(h_flex().absolute().left(10).right(10).top(0).bottom(0).gap(8).items_center().text_size(13.5).text_color(t.dim)
            .child(div().flex_1().min_w(0).truncate().child(suggestion ? oneLine(suggestion) : PLACEHOLDER))
            .when(Boolean(suggestion), (e) => e.child(div().id("suggest").flex_shrink_0().px(6).rounded(4).border_1().border_color(t.border).bg(t.raised)
              .text_size(12).text_color(t.muted).cursor_pointer().hover((h) => h.text_color(t.foreground))
              .tooltip("Use Claude's suggested message").on_click((_e, cx) => this.takeSuggestion(cx)).child("Tab"))))))
        .child(this.d.working()
          ? button("btn-stop", "Stop", () => this.d.stop(), t, LARGE)
          : button("btn-send", "Send", (_e, cx) => this.submit(cx), t, { ...LARGE, primary: true, off: !live })))
      .when(Boolean(controls), (el) => el.child(controls));
  }

  // The session's slash commands that fit what is typed, above the composer.
  slashPanel(list: Command[], t: Theme) {
    const sel = Math.min(this.slashIndex, list.length - 1);
    return v_flex().gap(4)
      .child(v_flex().id("slash").max_h(264).overflow_y_scrollbar().track_scroll(this.slashScroll)
        .p(4).rounded(8).border_1().border_color(t.border).bg(t.popover ?? t.raised).text_size(12.5)
        .children(list.map((c, i) => h_flex().id(`slash-${c.name}`).gap(10).px(8).py(4).rounded(5).items_center().cursor_pointer()
          .when(i === sel, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.chooseSlash(c, false, cx))
          .child(div().flex_shrink_0().text_color(i === sel ? t.accent : t.foreground).child(`/${c.name}`))
          .when(Boolean(c.input?.hint), (el) => el.child(div().flex_shrink_0().max_w(200).truncate().text_color(t.dim).child(c.input.hint)))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(c.description ?? ""))
          .when(Boolean(kindLabel(c)), (el) => el.child(div().flex_shrink_0().text_size(11).text_color(c.kind === "claude" ? t.dim : t.accent).child(kindLabel(c)))))))
      .child(div().px(4).text_size(12).text_color(t.muted).child("↑↓ choose · Tab complete · Enter run · Esc close"));
  }
}
