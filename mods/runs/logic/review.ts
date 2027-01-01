// What the review window shows of a document, and what a review's state lets a person do.

import type { Answer, Run } from "../../../shared/runs/contract.ts";

const MAX_DOC = 64 << 10; // bytes; helper/reviews.ts refuses a longer document, so this only guards
export const MAX_COMMENT = 8000; // as in helper/reviews.ts
const bytes = (s: string) => encodeURIComponent(s).replace(/%../g, "_").length;

/** The document as the window shows it: its text, or why not. */
export type Doc = { text: string; problem?: undefined } | { text?: undefined; problem: string };

/** `text`: what was read from `path`; null when the file isn't there. */
export function docOf(text: string | null, path: string): Doc {
  const size = text === null ? 0 : bytes(text);
  return text === null ? { problem: `The document isn't there: ${path}` }
    : size > MAX_DOC ? { problem: `The document has ${size} bytes, too many to show here: ${path}` } : { text };
}

/** What is known of the answer to the review being read, and what this window holds. */
type Known = {
  pending: { sending: boolean } | null; // the answer pressed for it, see reviewOf
  listed: Answer | null; // the answer the list has
  past: Answer | null | undefined; // the answer its history has
  sent: { id: string; text: string } | null; // the comment this window's command delivered, as it was submitted
  comment: string; // as typed now
  commenting: boolean;
};

/** `r`: the run, null when it isn't listed; `s`: the review the person is reading, null before there is one. */
export function standing(r: Run | null, s: { id: string } | null, { pending, listed, past, sent, comment, commenting }: Known) {
  const sending = !!pending?.sending && !(past && !past.claimed); // the history can know before the list
  const answered = s && !sending ? listed ?? past ?? null : null;
  const newer = s && r?.review && r.review.id !== s.id ? r.review : null;
  const open = !!s && r?.status === "needs-you" && r.review?.id === s.id;
  const canSend = open && !answered && !sending;
  // The comment that went from here is with the orchestrator, and nothing was typed since: nothing is left to keep.
  const mineWent = !!answered?.delivered && answered.via === "button" && answered.answer === "comment" && sent?.id === s!.id && sent!.text === comment;
  const typed = comment.trim(), length = [...typed].length; // characters, as the helper counts them
  const writing = commenting && !mineWent;
  return { sending, answered, newer, open, canSend, mineWent, typed, length, writing };
}
