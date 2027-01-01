// The open question as a form: the picks and text boxes in progress, the keys, and what it answers. main.ts says which
// question is open, shows the form above the message box, and takes the keyboard back when it closes.

import { div } from "gpui-kit";
import type { ClickEvent, Context, FocusHandle, KeyEvent } from "gpui-kit";
import type { TextareaState as Textbox } from "gpui-base";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { md, LARGE } from "./ui.ts";
import { button, errorText } from "../../../shared/ui/elements.ts";
import { clamp } from "../../../shared/ui/text.ts";
import { initialPicks, pick, formContent, missing } from "../logic/questions.ts";
import type { Field, Picks } from "../logic/questions.ts";
import type { QuestionItem, Transcript } from "../logic/transcript.ts";
import type { Answer, FromView } from "../../../shared/acp/contract.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

/** The open question's answers in progress. */
type Ask = { id: string; picks: Picks; inputs: Map<string, Textbox>; active: number; error: string | null };

type Deps = {
  transcript: Transcript;                                 // its open question
  focus: FocusHandle;                                     // the form's own: its keys count only while it has the keyboard
  send: (msg: FromView) => boolean | undefined;           // the answer
  size: () => { width: number; height: number } | null;   // the pane's, at each draw: the form takes at most 60% of its height
  done: () => void;                                       // the question is closed: the keyboard goes back to the message box
};

export class QuestionForm {
  declare d: Deps;
  declare ask: Ask | null;

  constructor(d: Deps) {
    this.d = d;
    // The open question's answers in progress: { id, picks, inputs, active, error }.
    this.ask = null;
  }

  get open() { return Boolean(this.ask); }

  // Keeps this.ask on the question that is open (q, or null): a new one gets
  // fresh picks and text boxes and the keyboard; an answered one lets them go.
  syncAsk(q: QuestionItem | null) {
    if (this.ask && this.ask.id === q?.id) return;
    const hadOne = Boolean(this.ask);
    for (const s of this.ask?.inputs.values() ?? []) s.release();
    this.ask = null;
    if (!q) {
      if (hadOne) this.d.done();
      return;
    }
    const inputs = new Map<string, Textbox>();
    const box = (key: string, placeholder: string) => {
      const s = TextareaState.new({ placeholder });
      s.set_auto_grow(1, 4);
      s.on("submit", (e, cx) => { if (!e?.shift) this.askEnter(cx); });
      inputs.set(key, s);
    };
    for (const f of q.fields) {
      if (f.kind === "text" || f.kind === "number" || f.kind === "integer") box(f.key, f.description ?? (f.kind === "text" ? "Type your answer" : "A number"));
      if (f.other) box(f.other.key, f.other.description ?? "Type your own answer (optional)");
    }
    this.ask = { id: q.id, picks: initialPicks(q.fields), inputs, active: 0, error: null };
    this.d.focus.focus();
  }

  answerAsk(action: Answer["action"], cx: Context) {
    const q = this.d.transcript.pendingQuestion;
    const a = this.ask;
    if (!q || !a || a.id !== q.id) return;
    if (action === "accept") {
      const texts: Record<string, string> = {};
      for (const [k, s] of a.inputs) texts[k] = s.value();
      const content = formContent(q.fields, a.picks, texts);
      const miss = missing(q.fields, content);
      if (miss.length) {
        a.error = `Still needs an answer: ${miss.join(", ")}`;
        const first = q.fields.findIndex((f) => miss.includes(f.title ?? f.key));
        if (first >= 0) a.active = first;
        cx.notify();
        return;
      }
      this.d.send({ t: "answer", id: q.id, action, content });
    } else this.d.send({ t: "answer", id: q.id, action });
    cx.notify();
  }

  // One question per tab. Switching tabs gives the keyboard back to the form.
  askTab(i: number, cx: Context) {
    const q = this.d.transcript.pendingQuestion;
    if (!this.ask || !q) return;
    this.ask.active = clamp(i, q.fields.length - 1);
    this.d.focus.focus();
    cx.notify();
  }

  // Enter: the next question's tab, or Submit on the last one.
  askEnter(cx: Context) {
    const q = this.d.transcript.pendingQuestion;
    const a = this.ask;
    if (!q || !a) return;
    if (a.active < q.fields.length - 1) return this.askTab(a.active + 1, cx);
    this.answerAsk("accept", cx);
  }

  // Whether a question has an answer yet (a ✓ on its tab).
  askAnswered(f: Field) {
    const a = this.ask;
    const v = a.picks[f.key];
    const typed = (key: string) => Boolean(a.inputs.get(key)?.value().trim());
    if (f.other && typed(f.other.key)) return true;
    if (f.kind === "multi") return Boolean((v as unknown[] | undefined)?.length);
    if (f.kind === "single") return v !== undefined && v !== null;
    if (f.kind === "boolean") return true;
    return typed(f.key);
  }

  // Keys while the form itself (not one of its text boxes) has the keyboard:
  // 1–9 pick in the shown question (one choice moves on to the next tab),
  // ←/→ switch tabs, Enter goes to the next tab or submits, Esc skips.
  askKey(e: KeyEvent, q: QuestionItem, cx: Context) {
    const a = this.ask;
    if (!a || !this.d.focus.is_focused()) return;
    const k = e.keystroke;
    const f = q.fields[a.active];
    if (/^[1-9]$/.test(k) && f?.options.length) {
      const o = f.options[Number(k) - 1];
      if (!o) return;
      pick(a.picks, f, o.value);
      a.error = null;
      if (f.kind === "single" && a.picks[f.key] !== undefined && a.active < q.fields.length - 1) return this.askTab(a.active + 1, cx);
    } else if (k === "right" || k === "l") return this.askTab(a.active + 1, cx);
    else if (k === "left" || k === "h") return this.askTab(a.active - 1, cx);
    else if (k === "enter") return this.askEnter(cx);
    else if (k === "escape") return this.answerAsk("decline", cx);
    else return;
    cx.notify();
  }

  draw(t: Theme) {
    const q = this.ask ? this.d.transcript.pendingQuestion : null;
    return q ? this.askPanel(q, t) : null;
  }

  // The open question, docked above the composer like a popover. Several
  // questions get one tab each (✓ once answered); the shown one has its
  // options as rows (● one, ☑ several), an "Other" box, then Skip and
  // Back/Next or Submit.
  askPanel(q: QuestionItem, t: Theme) {
    const a = this.ask;
    const n = q.fields.length;
    const several = n > 1;
    const last = a.active >= n - 1;
    const f = q.fields[a.active];
    return v_flex().id(`ask-${q.id}`).track_focus(this.d.focus).on_key_down((e, cx) => this.askKey(e, q, cx))
      .max_h(Math.max(240, Math.round((this.d.size()?.height ?? 640) * 0.6))).overflow_y_scrollbar()
      .p(12).gap(10).rounded(8).border_1().border_color(t.blocked).bg(t.popover ?? t.raised).shadow_md().text_size(12.5)
      .child(h_flex().gap(8).items_center()
        .child(div().text_color(t.blocked).font_semibold().child("?"))
        .child(div().font_semibold().child(several ? `Claude has ${n} questions` : "Claude asks"))
        .when(several, (el) => el.child(div().text_size(12).text_color(t.dim).child(`${a.active + 1} of ${n}`))))
      .when(several, (el) => el.child(h_flex().id("ask-tabs").gap(2).flex_wrap().border_b_1().border_color(t.border)
        .children(q.fields.map((g, j) => {
          const on = j === a.active;
          const done = this.askAnswered(g);
          return h_flex().id(`askt-${j}`).px(10).py(5).gap(6).items_center().cursor_pointer()
            .border_b_2().border_color(on ? t.accent : t.popover ?? t.raised)
            .text_color(on ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => this.askTab(j, cx))
            .child(div().text_color(done ? t.done : t.dim).child(done ? "✓" : String(j + 1)))
            .child(div().max_w(160).truncate().when(on, (el) => el.font_semibold()).child(g.title ?? `Question ${j + 1}`));
        }))))
      .when(Boolean(q.message) && !several, (el) => el.child(md(`askm-${q.id}`, q.message)))
      .child(this.askField(q, f, a.active, t))
      .when(Boolean(a.error), (el) => el.child(errorText(t, a.error).text_size(12)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted)
          .child(several ? "1–9 pick · ←→ question · Enter next · Esc skip" : "1–9 pick · Enter submit · Esc skip"))
        .child(button("btn-ask-skip", "Skip", (_e, cx) => this.answerAsk("decline", cx), t, LARGE))
        .when(several && a.active > 0, (el) => el.child(button("btn-ask-back", "Back", (_e, cx) => this.askTab(a.active - 1, cx), t, LARGE)))
        .child(last
          ? button("btn-ask-submit", "Submit", (_e, cx) => this.answerAsk("accept", cx), t, { ...LARGE, primary: true })
          : button("btn-ask-next", "Next", (_e, cx) => this.askTab(a.active + 1, cx), t, { ...LARGE, primary: true })));
  }

  // One question: its header and text, then options, preview and text boxes.
  askField(q: QuestionItem, f: Field, j: number, t: Theme) {
    const a = this.ask;
    const several = q.fields.length > 1;
    const v = a.picks[f.key];
    const on = (o: Field["options"][number]) => (f.kind === "multi" ? ((v ?? []) as unknown[]).includes(o.value) : v === o.value);
    const choose = (fn: () => void) => (_e: ClickEvent, cx: Context) => { a.error = null; fn(); this.d.focus.focus(); cx.notify(); };
    const picked = f.options.filter(on);
    const preview = picked.find((o) => o.preview)?.preview;
    const textBox = (key: string) => div().id(`askx-${j}-${key}`).w_full().rounded(6).border_1().border_color(t.input).bg(t.background).px(8).py(4)
      .child(Textarea.new(a.inputs.get(key)).w_full().text_size(12.5).text_color(t.foreground));
    const question = several ? f.description : !f.options.length && f.kind !== "boolean" ? f.description : null;
    return v_flex().id(`askf-${q.id}-${j}`).gap(6)
      .when(Boolean(f.title) && !several, (el) => el.child(h_flex().child(div().px(6).py(1).rounded(4).bg(t.raised).text_size(12).text_color(t.muted).child(f.title + (f.required ? " *" : "")))))
      .when(Boolean(question), (el) => el.child(div().font_medium().child(question + (several && f.required ? " *" : ""))))
      .when(f.kind === "multi", (el) => el.child(div().text_size(12).text_color(t.muted).child("Pick any that apply.")))
      .children(f.options.map((o, k) => h_flex().id(`asko-${j}-${k}`).px(8).py(5).gap(8).rounded(6).items_start().cursor_pointer()
        .when(on(o), (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click(choose(() => pick(a.picks, f, o.value)))
        .child(div().w(14).flex_shrink_0().text_color(on(o) ? t.accent : t.dim).child(f.kind === "multi" ? (on(o) ? "☑" : "☐") : on(o) ? "●" : "○"))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_color(on(o) ? t.accent : t.foreground).child(o.label))
          .when(Boolean(o.description), (el) => el.child(div().text_size(12).text_color(t.muted).child(o.description))))
        .when(k < 9, (el) => el.child(div().flex_shrink_0().text_size(12).text_color(t.dim).child(String(k + 1))))))
      .when(Boolean(preview), (el) => el.child(div().pl(22).child(md(`askp-${j}`, preview))))
      .when(f.kind === "boolean", (el) => el.child(h_flex().id(`askb-${j}`).px(8).py(5).gap(8).rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(choose(() => pick(a.picks, f, null)))
        .child(div().w(14).text_color(v ? t.accent : t.dim).child(v ? "☑" : "☐"))
        .child(div().child(f.description ?? f.title ?? "Yes"))))
      .when(a.inputs.has(f.key), (el) => el.child(textBox(f.key)))
      .when(Boolean(f.other), (el) => el.child(textBox(f.other.key)));
  }
}
