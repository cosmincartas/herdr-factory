// The review window: the document a run waits to have approved, as the orchestrator reported it, with
// Approve and Add Comment. It keeps showing the revision the person is reading until they ask for a
// newer one, keeps a typed comment, and says "approved" only when the answer was delivered.
// helper/runs.mjs checks and delivers the answer.

import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { closeOverlay, readTextFile, terminals } from "herdr";
import { orchestratorOf, titleOf } from "./run-state.js";
import { answeredOf, join, refresh, review, reviewOf, runsError, runsNow } from "./run-store.js";
import { button, hold, markdown, openTerminal } from "./run-ui.js";

const MAX_DOC = 64 << 10; // bytes; helper/runs.mjs refuses a longer document, so this only guards
const MAX_COMMENT = 8000; // as in helper/runs.mjs
const bytes = (s) => encodeURIComponent(s).replace(/%../g, "_").length;

export class ReviewView {
  /** `under`: the overlay it was opened from, if any. `focus`: the window's focus handle. `close` closes it. */
  constructor(run, under, focus, close) {
    this.id = run;
    this.under = under;
    this.focus = focus;
    this.close = close;
    this.shown = null; // the review the person is reading
    this.doc = null; // { text } or { problem }; null while it is read
    this.commenting = false;
    this.sent = null; // the review this window sent a comment for
    this.comment = TextareaState.new({ placeholder: "What should change?", rows: 6 });
    this.comment.on("change", (_e, cx) => cx.notify());
  }

  open(cx) {
    this.focus.focus();
    join(cx, (cx) => this.follow(cx));
    refresh();
    this.follow(cx);
  }

  run() { return runsNow()?.find((r) => r.id === this.id) ?? null; }

  /** Takes up the first review there is to show. A newer one waits for the person's press. */
  follow(cx) {
    if (this.shown) return;
    const r = this.run(), first = r?.review ?? r?.reviews?.at(-1);
    if (first) this.show(r, first, cx);
  }

  show(r, shown, cx) {
    this.shown = shown;
    this.doc = null;
    const path = `${r.dir}/${shown.doc}`;
    cx.spawn(async (cx) => {
      let doc;
      try {
        const text = await readTextFile(path), size = text === null ? 0 : bytes(text);
        doc = text === null ? { problem: `The document isn't there: ${path}` }
          : size > MAX_DOC ? { problem: `The document has ${size} bytes, too many to show here: ${path}` } : { text };
      } catch (e) { doc = { problem: `Couldn't read ${path}: ${e.message}` }; }
      if (this.shown !== shown) return;
      this.doc = doc;
      cx.notify();
    });
  }

  /** To the orchestrator's terminal: what this window lies over would cover it. */
  terminal(address) {
    if (this.under) closeOverlay(this.under);
    openTerminal(address);
    this.close(); // last: it ends this copy's tasks
  }

  send(r, answer, cx) {
    const id = this.shown.id;
    if (answer === "comment") this.sent = id;
    cx.spawn(async () => review(r, id, answer, answer === "comment" ? this.comment.value() : ""));
  }

  render(t, cx) {
    const r = this.run(), s = this.shown;
    const root = v_flex().id("review-window").size_full().p(18).gap(10).bg(t.surface).text_color(t.foreground).text_size(13);
    const line = (id, text, ink = t.foreground) => div().id(id).flex_none().text_size(12.5).text_color(ink).child(text);
    const off = (b, is) => b.when(is, (el) => el.opacity(0.45));

    const pending = r && s ? reviewOf(r, s.id) : null, sending = !!pending?.sending;
    const answered = r && s && !sending ? answeredOf(r, s.id) : null;
    const newer = s && r?.review && r.review.id !== s.id ? r.review : null;
    const open = !!s && r?.status === "needs-you" && r.review?.id === s.id;
    const canSend = open && !answered && !sending;
    // The comment that went from here is with the orchestrator: nothing is left to keep on screen.
    const mineWent = !!answered?.delivered && answered.answer === "comment" && this.sent === s.id;
    const typed = this.comment.value().trim(), length = [...typed].length; // characters, as the helper counts them
    const writing = this.commenting && !mineWent;
    const lead = r ? orchestratorOf(r, terminals()) : null;
    const newerName = newer && (newer.gate === s.gate ? `revision ${newer.rev}` : `${newer.title}, revision ${newer.rev}`);

    const says = [];
    if (!r || !s) says.push(line("state", !runsNow() ? "Loading…" : "This review isn't open any more", t.muted));
    else if (sending) says.push(line("state", "Sending… This waits while someone types in the orchestrator's terminal.", t.muted));
    else if (answered && !answered.delivered) says.push(line("state", "Not sure that your answer arrived: look at the orchestrator's terminal", t.blocked));
    else if (answered && answered.via === "terminal") says.push(line("state", answered.answer === "approved" ? "Approved in the orchestrator's terminal" : "Commented there", t.done));
    else if (answered) says.push(line("state", answered.answer === "approved" ? "Approved" : "Comment sent: the orchestrator revises the document", t.done));
    else {
      if (pending?.error) says.push(line("refused", pending.error, t.blocked));
      if (!open && !newer) says.push(line("state", r.status === "stopped" ? "This run was stopped" : "This review isn't open any more", t.muted));
    }
    if (runsError()) says.push(line("list-error", runsError(), t.blocked));

    return root
      .track_focus(this.focus).on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); if (!sending) this.close(); } })
      .child(v_flex().flex_none().gap(3)
        .child(div().text_size(15).font_semibold().child(s ? `${s.title}, revision ${s.rev}` : "Review"))
        .when(!!r, (el) => el.child(div().truncate().text_size(12.5).text_color(t.muted).child(titleOf(r))))
        .when(!!s?.note, (el) => el.child(div().text_size(12.5).child(s.note))))
      .child(div().id("review-doc").flex_1().min_h(0).p(12).rounded(7).border(1).border_color(t.border).bg(t.background).overflow_y_scrollbar()
        .child(this.doc?.text !== undefined ? markdown(`review-${this.id}-${s.id}`, this.doc.text)
          : div().text_color(this.doc ? t.blocked : t.muted).child(this.doc?.problem ?? (s || !runsNow() ? "Loading…" : ""))))
      .when(!!newer, (el) => el.child(h_flex().flex_none().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_color(t.blocked).child(`The orchestrator sent ${newerName}.` + (typed && !mineWent ? " Your comment wasn't sent." : "")))
        .child(button("newer", `Show ${newerName}`, (_e, cx) => {
          if (mineWent) { this.comment.set_value(""); this.commenting = false; }
          this.show(r, newer, cx);
          cx.notify();
        }, t, true))))
      .children(says)
      .when(writing, (el) => el.child(div().flex_none().on_mouse_down("left", hold)
        .child(Textarea.new(this.comment).w_full().h(120).p(8).rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground))))
      .when(writing && length > MAX_COMMENT, (el) => el.child(line("length", `At most ${MAX_COMMENT} characters: this has ${length}.`, t.blocked)))
      .child(h_flex().flex_none().gap(8).items_center()
        .when(lead?.state === "live", (el) => el.child(button("lead", "Open the orchestrator's terminal", () => this.terminal(lead.address), t)))
        .child(div().flex_1())
        .child(off(button("close", "Close", () => { if (!sending) this.close(); }, t), sending))
        .when(!!s && !answered && !writing, (el) => el
          .child(off(button("comment", "Add Comment", (_e, cx) => { if (!canSend) return; this.commenting = true; this.comment.focus(); cx.notify(); }, t), !canSend))
          .child(off(button("approve", "Approve", (_e, cx) => { if (canSend && this.doc?.text !== undefined) this.send(r, "approve", cx); }, t, true), !canSend || this.doc?.text === undefined)))
        .when(!!s && !answered && writing, (el) => el
          .child(off(button("cancel", "Cancel", (_e, cx) => { if (sending) return; this.commenting = false; cx.notify(); }, t), sending))
          .child(off(button("send", "Send comment", (_e, cx) => {
            const now = this.comment.value().trim(); // typed since the last draw
            if (canSend && now && [...now].length <= MAX_COMMENT) this.send(r, "comment", cx);
          }, t, true), !canSend || !typed || length > MAX_COMMENT))));
  }
}
