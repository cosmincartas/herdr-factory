// The person's answers to questions: an option sent to the orchestrator with a button, and what they said in its terminal.

import { rm } from "node:fs/promises";
import { exec } from "./repos.ts";
import { append, locked, readEvents } from "./log.ts";
import { questionId } from "./flow.ts";
import { MAX_TEXT, clean, fold, folded, folder, known, paths, record } from "./state.ts";
import { CLAIM_FOR, claim, claimPath, terminalClaim } from "./claims.ts";
import { NOT_SENT, SEND_TIMEOUT, leadOf, refusal } from "./terminals.ts";
import type { Terminal } from "./terminals.ts";

const LOOKED_WAIT = 6000, LOOKED_EVERY = 400; // how long "done" may take to become "idle" once its terminal is shown

/** The run's orchestrator, once it waits for text. Throws why it can't get any. */
async function waitingLead(id: string, run: typeof exec, wait: number): Promise<Terminal> {
  for (const until = Date.now() + wait; ;) {
    const lead = await leadOf(id, run), no = refusal(lead);
    if (!no) return lead!;
    // "done" becomes "idle" when the person sees the terminal, which the button just showed.
    if (lead?.status !== "done" || Date.now() >= until) throw new Error(no);
    await new Promise((go) => setTimeout(go, LOOKED_EVERY));
  }
}

/** Sends an option of the open question to the orchestrator, once. `asked`: the question the person saw. */
export async function answer(id: string, { asked, option }: { asked: number; option: number | null }, at = paths(), run = exec, wait = LOOKED_WAIT) {
  const dir = folder(at, id), made = await known(dir, id);
  const check = async () => {
    const r = fold(made, await readEvents(dir));
    if (r.status !== "needs-you" || r.asked !== asked) throw new Error("This question isn't open any more");
    if (r.answered) throw new Error("This question already has an answer");
    const text = Number.isInteger(option) ? r.options[option!] : undefined;
    if (text === undefined) throw new Error("The question has no such option");
    return text;
  };
  const text = await check(), lead = await waitingLead(id, run, wait), mine = claimPath(dir, questionId(asked));
  await claim(mine, { option, text, at: Date.now(), via: "button" });
  try { await check(); } catch (e) { await rm(mine, { force: true }); throw e; } // it can have changed meanwhile

  const message = `Answer to question ${questionId(asked)} of factory run ${id}: "${text}". The person chose it with a button in Herdr. Go on, and report the stage that is worked on as working; don't restart a finished one.`;
  // hc itself checks that the orchestrator still waits: after it ended, a shell would run the text.
  // Never --force. After -- a text that starts with a dash stays text.
  const sent = await run("hc", ["send", lead.address, "--if", "idle", "--", message], { timeout: SEND_TIMEOUT });
  const nothing = NOT_SENT[String(sent.code)];
  if (nothing) { await rm(mine, { force: true }); throw new Error(nothing); }
  // Any other failure may have come after the typing: don't offer to send it again.
  await record(dir, { type: "answer", asked, option, text, delivered: sent.ok, via: "button" });
}

/**
 * As gateAnswer, for the answer to a question → { question, text, already }. In a run with a flow a question is
 * still open after `finish failed`: it holds the stages until it is answered.
 */
export async function questionAnswer(id: string, words: string, at = paths()) {
  const text = clean(words).slice(0, MAX_TEXT);
  if (!text) throw new Error("the answer is empty");
  const dir = folder(at, id), made = await known(dir, id);
  /** → { done } when the question's answer stands, else { question, asked, answered }. */
  const look = async () => {
    const events = await readEvents(dir), { view, st } = folded(made, events);
    if (view.review && !view.answered) throw new Error(`${view.review.id} waits for approval: record its answer with gate-answer.`);
    const question = view.status === "needs-you" && !view.review ? questionId(view.asked!)
      : view.status !== "stopped" && st?.question && !st.question.answered ? st.question.id : null;
    if (!question) throw new Error("No question is open.");
    const asked = parseInt(question.slice(1), 36);
    const answers = events.filter((e) => e.type === "answer").filter((e) => e.asked === asked), sure = answers.find((e) => e.via === "terminal" || e.delivered);
    return sure ? { done: { question, text: sure.text, already: true } } : { question, asked, answered: answers.length > 0 };
  };
  const first = await look();
  if (first.done) return first.done;
  const { question, asked, answered } = first;
  await terminalClaim(claimPath(dir, question), { option: null, text, at: Date.now(), via: "terminal" }, answered,
    `An answer from Herdr to question ${question} is being sent, so this one isn't recorded. Wait for the message "Answer to question ${question}…" and follow it. If none has come in ${Math.ceil(CLAIM_FOR / 60e3)} minutes, record this answer again.`);
  return locked(dir, async () => {
    const now = await look();
    if (now.done) return now.done;
    if (now.question !== question) throw new Error(`${question} isn't open any more: ${now.question} waits`);
    await append(dir, { type: "answer", asked, option: null, text, delivered: true, via: "terminal" });
    // Past a leftover lock another can have written first: read which one counts.
    const sure = (await readEvents(dir)).find((e) => e.type === "answer" && e.asked === asked && (e.via === "terminal" || e.delivered))!;
    return { question, text: sure.text, already: sure.text !== text };
  }, { must: false });
}
