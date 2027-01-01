// The review window: the document a run waits to have approved, as the orchestrator reported it, with
// Approve and Add Comment. It keeps showing the revision the person is reading until they ask for a
// newer one, keeps a typed comment, and says "approved" only when the answer was delivered.
// helper/reviews.ts checks and delivers the answer.

import { div } from "gpui-kit";
import type { Context, FocusHandle, NativeElement } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { closeOverlay, readTextFile } from "herdr";
import { MAX_COMMENT, docOf, standing } from "../logic/review.ts";
import type { Doc } from "../logic/review.ts";
import type { AnsweredReview, Run, RunReviews } from "../../../shared/runs/contract.ts";
import { machineOf, orchestratorOf, titleOf } from "../../../shared/runs/state.ts";
import { answeredOf, command, join, listTerminals, refresh, review, reviewOf, runsError, runsNow } from "../../../shared/runs/store.ts";
import { mark, openTerminal } from "../../../shared/runs/ui.ts";
import { button, errorLine, warnLine, quiet, markdown, stop } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";
import { messageOf } from "../../../shared/ui/text.ts";

/** The review being read: one the list has as open, or one of its history, with its answer. */
type Read = NonNullable<Run["review"]> | AnsweredReview;

export class ReviewView {
  declare id: string;
  declare under: string | undefined;
  declare focus: FocusHandle;
  declare close: () => void;
  declare shown: Read | null;
  declare doc: Doc | null;
  declare commenting: boolean;
  declare sent: { id: string; text: string } | null;
  declare past: AnsweredReview | null;
  declare pastError: string;
  declare reads: number;
  declare comment: TextareaState;

  /** `under`: the overlay it was opened from, if any. `focus`: the window's focus handle. `close` closes it. */
  constructor(run: string, under: string | undefined, focus: FocusHandle, close: () => void) {
    this.id = run;
    this.under = under;
    this.focus = focus;
    this.close = close;
    this.shown = null; // the review the person is reading
    this.doc = null; // { text } or { problem }; null while it is read
    this.commenting = false;
    this.sent = null; // { id, text }: the comment this window's command delivered, as it was submitted
    this.past = null; // the read review from the history, once the list has dropped it
    this.pastError = "";
    this.reads = 0; // only the last read of the history counts
    this.comment = TextareaState.new({ placeholder: "What should change?", rows: 6 });
    this.comment.on("change", (_e, cx) => cx.notify());
  }

  open(cx: Context) {
    this.focus.focus();
    join(cx, (cx) => this.follow(cx));
    refresh();
    this.follow(cx);
  }

  run() { return runsNow()?.find((r) => r.id === this.id) ?? null; }

  /** Takes up the first review there is to show. A newer one waits for the person's press. */
  follow(cx: Context) {
    if (this.shown) return this.recall(cx);
    const r = this.run(), first = r?.review ?? r?.reviews?.at(-1);
    if (first) this.show(r, first, cx);
  }

  /** The list keeps only a run's last reviews: once the read one has left it, its answer comes from the history. */
  recall(cx: Context) {
    const s = this.shown, r = this.run();
    if (this.past?.answer || r?.review?.id === s.id || r?.reviews?.some((x) => x.id === s.id)) return;
    const n = ++this.reads;
    cx.spawn(async (cx) => {
      let past: AnsweredReview | null = null, error = "";
      // Asserted, not checked: an answer of another shape shows as it did.
      try { past = (await command(["reviews", this.id]) as RunReviews).reviews.find((x) => x.id === s.id) ?? null; } catch (e) { error = messageOf(e); }
      if (n !== this.reads || this.shown !== s) return;
      this.past = past;
      this.pastError = error;
      cx.notify();
    });
  }

  show(r: Run, shown: Read, cx: Context) {
    this.shown = shown;
    this.doc = null;
    this.past = null;
    this.pastError = "";
    const path = `${r.dir}/${shown.doc}`;
    cx.spawn(async (cx) => {
      let doc: Doc;
      try { doc = docOf(await readTextFile(path, { on: r.machine }), path); }
      catch (e) { doc = { problem: `Couldn't read ${path}: ${messageOf(e)}` }; }
      if (this.shown !== shown) return;
      this.doc = doc;
      cx.notify();
    });
  }

  /** To the orchestrator's terminal: what this window lies over would cover it. */
  terminal(address: string) {
    if (this.under) closeOverlay(this.under);
    openTerminal(address);
    this.close(); // last: it ends this copy's tasks
  }

  send(r: Run, answer: "approve" | "comment", cx: Context) {
    const id = this.shown.id, text = answer === "comment" ? this.comment.value() : "";
    cx.spawn(async (cx) => {
      if (!(await review(r, id, answer, text)) || answer !== "comment") return;
      this.sent = { id, text };
      cx.notify();
    });
  }

  render(t: Theme, cx: Context) {
    const r = this.run(), s = this.shown;
    const root = v_flex().id("review-window").size_full().p(18).gap(10).bg(t.surface).text_color(t.foreground).text_size(13);
    const line = (id: string, el: NativeElement) => el.id(id).flex_none().text_size(13);
    const done = (text: string) => h_flex().gap(6).items_start().line_height("20px").child(mark(t, "done").mt(3)).child(div().flex_1().min_w(0).child(text));
    const off = (b: NativeElement, is: boolean) => b.when(is, (el) => el.opacity(0.5));

    const past = this.past?.answer;
    const pending = r && s ? reviewOf(r, s.id) : null;
    const { sending, answered, newer, open, canSend, mineWent, typed, length, writing } = standing(r, s, {
      pending, listed: r && s ? answeredOf(r, s.id) : null, past,
      sent: this.sent, comment: this.comment.value(), commenting: this.commenting,
    });
    const lead = r ? orchestratorOf(r, listTerminals()) : null;
    const newerName = newer && (newer.gate === s.gate ? `revision ${newer.rev}` : `${newer.title}, revision ${newer.rev}`);

    const says: NativeElement[] = [];
    if (!s || (!r && !answered)) says.push(line("state", quiet(t, !runsNow() ? "Loading…" : "This review isn't open any more")));
    else if (sending) says.push(line("state", quiet(t, "Sending… This waits while someone types in the orchestrator's terminal.")));
    else if (answered && !answered.delivered) says.push(line("state", warnLine(t, "Not sure that your answer arrived: look at the orchestrator's terminal")));
    else if (answered && answered.via === "terminal") says.push(line("state", done(answered.answer === "approved" ? "Approved in the orchestrator's terminal" : "Commented there")));
    else if (answered) says.push(line("state", done(answered.answer === "approved" ? "Approved" : "Comment sent: the orchestrator revises the document")));
    else {
      if (pending?.error) says.push(line("refused", errorLine(t, pending.error)));
      if (!open && !newer) says.push(line("state", quiet(t, r.status === "stopped" ? "This run was stopped" : "This review isn't open any more")));
    }
    if (!answered && this.pastError) says.push(line("history-error", errorLine(t, `Couldn't read what was answered: ${this.pastError}`)));
    const listError = runsError(machineOf(this.id));
    if (listError) says.push(line("list-error", errorLine(t, listError)));

    return root
      .track_focus(this.focus).on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); if (!sending) this.close(); } })
      .child(v_flex().flex_none().gap(3)
        .child(div().text_size(15).font_semibold().child(s ? `${s.title}, revision ${s.rev}` : "Review"))
        .when(!!r, (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(titleOf(r))))
        .when(!!s?.note, (el) => el.child(div().text_size(13).child(s.note))))
      .child(div().id("review-doc").flex_1().min_h(0).p(12).rounded(7).border(1).border_color(t.border).bg(t.background).overflow_y_scrollbar()
        .child(this.doc?.text !== undefined ? markdown(`review-${this.id}-${s.id}`, this.doc.text)
          : this.doc ? errorLine(t, this.doc.problem) : quiet(t, s || !runsNow() ? "Loading…" : "")))
      .when(!!newer, (el) => el.child(h_flex().flex_none().gap(8).items_center()
        .child(warnLine(t, `The orchestrator sent ${newerName}.` + (typed && !mineWent && !sending ? " Your comment wasn't sent." : "")).flex_1())
        .child(off(button("newer", `Show ${newerName}`, (_e, cx) => {
          if (sending) return;
          if (mineWent) { this.comment.set_value(""); this.commenting = false; }
          this.show(r, newer, cx);
          cx.notify();
        }, t, { primary: true }), sending))))
      .children(says)
      .when(writing, (el) => el.child(div().flex_none().on_mouse_down("left", stop)
        .child(Textarea.new(this.comment).w_full().h(120).p(8).rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground))))
      .when(writing && length > MAX_COMMENT, (el) => el.child(line("length", errorLine(t, `At most ${MAX_COMMENT} characters: this has ${length}.`))))
      .child(h_flex().flex_none().gap(8).items_center()
        // Not while it sends: a refusal would have no window left to show it, and the comment would be lost.
        .when(lead?.state === "live", (el) => el.child(off(button("lead", "Open the orchestrator's terminal", () => { if (!s || !reviewOf(r, s.id)?.sending || past) this.terminal(lead.address); }, t), sending)))
        .child(div().flex_1())
        .child(off(button("close", "Close", () => { if (!sending) this.close(); }, t), sending))
        .when(!!s && !answered && !writing, (el) => el
          .child(off(button("comment", "Add Comment", (_e, cx) => { if (!canSend) return; this.commenting = true; this.comment.focus(); cx.notify(); }, t), !canSend))
          .child(off(button("approve", "Approve", (_e, cx) => { if (canSend && this.doc?.text !== undefined) this.send(r, "approve", cx); }, t, { primary: true }), !canSend || this.doc?.text === undefined)))
        .when(!!s && !answered && writing, (el) => el
          .child(off(button("cancel", "Cancel", (_e, cx) => { if (sending) return; this.commenting = false; cx.notify(); }, t), sending))
          .child(off(button("send", "Send comment", (_e, cx) => {
            const now = this.comment.value().trim(); // typed since the last draw
            if (canSend && now && [...now].length <= MAX_COMMENT) this.send(r, "comment", cx);
          }, t, { primary: true }), !canSend || !typed || length > MAX_COMMENT))));
  }
}
