// The claim files of a run: who began to send an answer to a question or to a review, so that it is sent only once.

import { open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { isObject } from "./gates.ts";
import { place } from "./log.ts";
import { LS_TIMEOUT, SEND_TIMEOUT } from "./terminals.ts";

// How long a button answer can be on its way: two looks and two sends.
export const CLAIM_FOR = 2 * (LS_TIMEOUT + SEND_TIMEOUT);
const CLAIM_WAIT = 2000, CLAIM_EVERY = 20; // how long a claim may be in the way and gone when read

/** What a claim file has of the answer that was begun. */
export type Begun = { option?: number | null; text?: string; at?: number; answer?: "approved" | "comment"; via?: "button" | "terminal" };
export const isBegun = (x: unknown): x is Begun => isObject(x);

/** The file that says someone began to send an answer to a question. */
export const claimPath = (dir: string, question: string) => join(dir, `answer-${question}.json`);

/**
 * Made before the answer is sent, by one sender only, and kept: without an answer event it says that
 * nobody knows whether the answer arrived. Only its maker removes it, when nothing was typed.
 */
export async function claim(path: string, answer: object) {
  let file: FileHandle;
  try { file = await open(path, "wx"); }
  catch (e) { throw (e as NodeJS.ErrnoException).code === "EEXIST" ? new Error("An answer was sent already, or is on its way: look at the orchestrator's terminal") : e; }
  try { await file.writeFile(JSON.stringify(answer)); await file.sync(); }
  catch (e) { await rm(path, { force: true }); throw e; }
  finally { await file.close(); }
}

/** As claimPath, for the answer to a review. */
export const reviewClaim = (dir: string, review: string) => join(dir, `review-${review}.json`);

/** Whether the claim of a review is a button answer that may still be on its way; null when the claim is gone. */
export async function beingSent(path: string) {
  let text: string, file: Stats;
  try { [text, file] = [await readFile(path, "utf8"), await stat(path)]; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  let via = "button";
  try { const found: unknown = JSON.parse(text); if (isBegun(found)) via = found.via ?? via; } catch {}
  return via === "button" && Date.now() - file.mtimeMs < CLAIM_FOR;
}

/**
 * Takes the claim for an answer given in the terminal, or finds an abandoned one, which stays. `answered`: one is
 * on record, so no send goes on. Throws `busy` while a button answer may still be on its way.
 */
export async function terminalClaim(path: string, given: object, answered: unknown, busy: string) {
  for (const until = Date.now() + CLAIM_WAIT; ;) {
    try { return await place(path, JSON.stringify(given)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    const sending = await beingSent(path);
    if (sending === null) { // removed meanwhile, as nothing was typed: take it. A link to nothing stays.
      if (Date.now() >= until) throw new Error(`${path} is there but can't be read, so this answer isn't recorded: look at what it is, then record the answer again.`);
      await new Promise((go) => setTimeout(go, CLAIM_EVERY));
      continue;
    }
    if (sending && !answered) throw new Error(busy);
    return;
  }
}
