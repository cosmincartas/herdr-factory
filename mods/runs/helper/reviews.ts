// Approval gates: the orchestrator stops at one with its document, and the person's answer to that review, sent with a
// button or given in the terminal.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exec } from "./repos.ts";
import { append, locked, place, readEvents } from "./log.ts";
import type { Made, NewEvent } from "./log.ts";
import type { AnsweredReview, Run } from "../../../shared/runs/contract.ts";
import { MAX_TEXT, buttonAnswer, fold, folder, judged, known, paths, unsure } from "./state.ts";
import { CLAIM_FOR, claim, reviewClaim, terminalClaim } from "./claims.ts";
import { NOT_SENT, SEND_TIMEOUT, leadOf, printedBy, refusal } from "./terminals.ts";
import type { Terminal } from "./terminals.ts";

const MAX_DOC = 60000, MAX_COMMENT = 8000; // bytes a review shows; characters of a comment

type Review = NonNullable<Run["review"]>;

/** An answer to a review, before it is written down. */
type Given = { answer: "approved" | "comment"; text?: string; via: "button" | "terminal"; at: number };

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const reviewDoc = (review: string) => `reviews/${review}.md`;
const answerDoc = (review: string) => `reviews/${review}.answer.md`;
const readRun = async (made: Made, dir: string) => fold(made, await readEvents(dir));

/**
 * The orchestrator stops at a gate → the review's id. Its document is copied: later stages change the
 * original, and an approval must keep its text.
 */
export async function gate(id: string, name: string, text?: string, at = paths()) {
  const dir = folder(at, id), made = await known(dir, id), r = await readRun(made, dir);
  const found = r.gates.find((g) => g.id === name);
  if (!found) throw new Error(`this run has no approval gate "${name ?? ""}": ${r.gates.map((g) => g.id).join(", ") || "it has none"}`);
  const doc = await readFile(join(dir, found.file)).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") throw new Error(`${found.file} isn't in the run folder: write it first`); throw e; });
  if (!doc.toString().trim()) throw new Error(`${found.file} is empty`);
  if (doc.length > MAX_DOC) throw new Error(`${found.file} has ${doc.length} bytes; a review shows at most ${MAX_DOC}: shorten it`);
  // A name of its own, and never removed: two reports at once can't touch each other's document.
  const copy = reviewDoc(`${name}-${randomUUID().slice(0, 8)}`);
  const write = async () => {
    await mkdir(join(dir, "reviews"), { recursive: true, mode: 0o700 });
    await writeFile(join(dir, copy), doc, { flag: "wx", mode: 0o600 });
    return append(dir, { type: "gate", gate: name, doc: copy, sha256: sha256(doc), text: text?.slice(0, MAX_TEXT) || undefined });
  };
  if (made.flow) {
    await buttonAnswer(dir, made);
    await judged(dir, made, { type: "gate", gate: name }, undefined, write);
  } else await locked(dir, write, { must: false });
  const events = await readEvents(dir), mine = events.findIndex((e) => e.type === "gate" && e.doc === copy);
  return `${name}-${events.slice(0, mine + 1).filter((e) => e.type === "gate" && e.gate === name).length}`;
}

// Keeps new lines and tabs: a comment goes to a file, never into the terminal.
const plain = (s: string | null | undefined) => (s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trim();

/** Writes a review's answer for the orchestrator to read. */
function writeAnswer(dir: string, id: string, review: Review, { answer, text, via, at }: Given, file = answerDoc(review.id)) {
  const where = via === "button" ? "with the Review window in Herdr" : "in the orchestrator's terminal";
  const lines = [`# Answer to review ${review.id} of factory run ${id}`, "", `Answer: ${answer}`, `Given: ${new Date(at).toISOString().replace(/\.\d+Z$/, "Z")}, ${where}`,
    `Document: ${review.doc} (sha256 ${review.sha256})`, "", ...(answer === "comment" ? ["## Comment", "", text, ""] : [])];
  return place(join(dir, file), lines.join("\n"));
}

const reviewEvent = (review: Review, { answer, text, via }: Given, more: { file?: string; delivered: boolean; typed?: string | null }): NewEvent => ({
  type: "review", review: review.id, gate: review.gate, rev: review.rev, answer, text: text?.slice(0, MAX_TEXT), file: answerDoc(review.id), sha256: review.sha256, via, ...more,
});

/**
 * Records an answer the person gave in the orchestrator's terminal → { review, answer, file, already }: the
 * answer that counts and its file. `already`: it is one the review had. Refused while a button answer is being sent.
 */
export async function gateAnswer(id: string, name: string, answer: string, text?: string, at = paths()) {
  if (answer !== "approved" && answer !== "comment") throw new Error("an answer is approved or comment");
  const comment = answer === "comment" ? plain(text) : undefined;
  if (comment === "") throw new Error("the comment is empty");
  const dir = folder(at, id), made = await known(dir, id);
  const counts = (x: AnsweredReview, already: boolean) => ({ review: x.id, answer: x.answer!.answer, file: x.answer!.file, already });
  /** → { done } when the review's answer stands, else { open, last }. */
  const look = async () => {
    const r = await readRun(made, dir), open = r.review?.gate === name ? r.review : null;
    const last = r.reviews.findLast((x) => (open ? x.id === open.id : x.gate === name));
    if (last?.answer && !(open && unsure(last.answer))) return { done: counts(last, true) };
    if (!open) throw new Error(`no review of the gate "${name ?? ""}" is open`);
    return { open, last };
  };
  const first = await look();
  if (first.done) return first.done;
  const { open, last } = first, given: Given = { answer, text: comment, via: "terminal", at: Date.now() };
  // Written only under a claim of its own, or an abandoned one: that and its answer file stay.
  await terminalClaim(reviewClaim(dir, open.id), given, last?.answer, `An answer from the Review window to ${open.id} is being sent, so this one isn't recorded. Wait for the message "Factory run ${id}: review ${open.id} has an answer" and follow it. If none has come in ${Math.ceil(CLAIM_FOR / 60e3)} minutes, record this answer again.`);
  return locked(dir, async () => {
    const now = await look(); // it can have been answered before the claim was ours
    if (now.done) return now.done;
    if (now.open.id !== open.id) throw new Error(`${open.id} isn't open any more: ${now.open.id} waits`);
    const file = answerDoc(`${open.id}.terminal-${randomUUID().slice(0, 8)}`);
    await writeAnswer(dir, id, open, given, file);
    await append(dir, reviewEvent(open, given, { file, delivered: true }));
    const entry = (await readRun(made, dir)).reviews.find((x) => x.id === open.id)!;
    return counts(entry, entry.answer!.file !== file);
  }, { must: false });
}

/**
 * Sends the person's answer to the open review, once. Their text goes to a file; the terminal gets one
 * fixed line that points at it and that no shell would act on. So unlike an option it is also sent when
 * the orchestrator's last message hasn't been looked at: from a button outside, that is the usual state.
 * `answer`: "approve", or "comment" with its `text`.
 */
export async function review(id: string, { review: wanted, answer, text }: { review: string; answer: string; text?: string }, at = paths(), run = exec) {
  const dir = folder(at, id), made = await known(dir, id);
  const check = async () => {
    const r = await readRun(made, dir);
    if (r.status !== "needs-you" || !r.review) throw new Error("The run isn't waiting any more");
    if (r.review.id !== wanted) throw new Error("This review isn't open any more: a newer version of the document waits");
    if (r.answered) throw new Error("This review already has an answer");
    return r.review;
  };
  const open = await check();
  const unchanged = async () => {
    if (answer === "approve" && (await readFile(join(dir, open.file!)).then(sha256, () => null)) !== open.sha256)
      throw new Error(`${open.file} changed after it was shown: the orchestrator must report the gate again`);
  };
  if (answer !== "approve" && answer !== "comment") throw new Error("an answer is approve or comment");
  const comment = plain(text), approved = answer === "approve";
  if (approved && comment) throw new Error("an approval takes no text");
  if (!approved && !comment) throw new Error("the comment is empty");
  if ([...comment].length > MAX_COMMENT) throw new Error(`a comment has at most ${MAX_COMMENT} characters`);
  await unchanged();

  const lead = await leadOf(id, run);
  if (lead?.status === "working") throw new Error("The orchestrator is already working: look at its terminal");
  if (lead?.status !== "idle" && lead?.status !== "done") throw new Error(refusal(lead)!);

  const given: Given = { answer: approved ? "approved" : "comment", text: approved ? undefined : comment, via: "button", at: Date.now() };
  const mine = reviewClaim(dir, open.id);
  await claim(mine, given);
  try {
    await check(); // it can have changed meanwhile
    await writeAnswer(dir, id, open, given).catch((e: NodeJS.ErrnoException) => { throw e.code === "EEXIST" ? new Error(`${answerDoc(open.id)} exists already: look at the orchestrator's terminal`) : e; });
  } catch (e) { await rm(mine, { force: true }); throw e; }
  const drop = async () => { await rm(join(dir, answerDoc(open.id)), { force: true }); await rm(mine, { force: true }); }; // nothing was typed

  const line = `Factory run ${id}: review ${open.id} has an answer from the person. Read ${answerDoc(open.id)} in the run folder and follow the approval gate rules.`;
  const send = (to: Terminal, ...only: string[]) => run("hc", ["send", to.address, ...only, "--", line], { timeout: SEND_TIMEOUT }); // never --force
  let sent = await send(lead, ...(lead.status === "idle" ? ["--if", "idle"] : []));
  // It can have gone from idle to done, which --if can't name. The first try took time: look at everything again.
  if (lead.status === "idle" && sent.code === 10) {
    let now: Terminal | undefined;
    try {
      now = await leadOf(id, run);
      if (now?.status === "done") { await check(); await unchanged(); }
    } catch (e) { await drop(); throw e; }
    if (now?.status === "done") sent = await send(now);
  }
  const nothing = NOT_SENT[String(sent.code)];
  if (nothing) { await drop(); throw new Error(nothing); }
  // Any other failure, or a program that was busy when the line went in: never sent again, never shown as approved.
  let typed: string | null = null;
  try { const { status } = printedBy(sent.out); if (typeof status === "string") typed = status; } catch {}
  await locked(dir, async () => {
    if ((await readEvents(dir)).some((e) => e.type === "review" && e.review === open.id)) return; // answered in the terminal meanwhile
    await append(dir, reviewEvent(open, given, { delivered: sent.ok && (typed === "idle" || typed === "done"), typed }));
  }, { must: false });
}
