// A run's folder on disk: run.json, the event log and the lock on it.

import { randomUUID } from "node:crypto";
import { link, open, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "./gates.ts";
import type { Run, RunEvent } from "../../../shared/runs/contract.ts";
import type { Flow } from "./flow.ts";
import type { Gate } from "./gates.ts";

const LOCK_EVERY = 20, MUST_WAIT = 5000, MAY_WAIT = 2000; // a holder is done in milliseconds
// Ends a line that was never finished. JSON has no such character as it is, so it can't be part of an event.
const CUT = "\x18";

// The lines of events.jsonl, one type per kind. stage, note, finish, answer, gate, review and stop are as `list` prints
// them; a check's command is whole there, and `launched` isn't printed. An older version wrote less: optional.
type Check = Extract<RunEvent, { type: "check" }>;
export type LogEvent =
  | Exclude<RunEvent, Check>
  | (Omit<Check, "command"> & { command: string[]; files?: string[] })
  | { type: "launched"; at: number; text?: string; terminal: string | null; space: string | null; detached?: boolean };
/** An event to write: `append` gives it the time. */
export type NewEvent = LogEvent extends infer E ? (E extends LogEvent ? Omit<E, "at"> & { at?: number } : never) : never;

/** run.json. Optional: what an older version didn't write, only some runs have, or (stages) a partial file lacks. */
export type Made = {
  id: string; created: number; runbook: string; runbookTitle: string; stages?: string[];
  issue?: Run["issue"]; goal?: string | null;
  repo: string; worktree: string; branch: string; base: string;
  from?: string | null; startedFrom?: string | null; adopted?: boolean; existing?: Run["existing"];
  gates?: Gate[]; machine?: string | null; flow?: Flow; stageInfo?: Record<string, string> | null;
};

// No field is checked: a partial run.json can still be stopped or noted. What needs one (stages) finds out itself.
const isMade = (x: unknown): x is Made => isObject(x);
// A kind or a field can be another version's, or be missing: no more than this is sure, and a line is never dropped for it.
const isEvent = (x: unknown): x is LogEvent => isObject(x);

export async function readMade(dir: string): Promise<Made> {
  const made: unknown = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
  if (!isMade(made)) throw new Error("run.json isn't a run");
  return made;
}

/** The events. `strict`: throws on a line that can't be read, as it could be the one that decides. */
export async function readEvents(dir: string, { strict = false } = {}): Promise<LogEvent[]> {
  // Only a log that isn't there is empty: an answer must not be decided on one that can't be read.
  const lines = (await readFile(join(dir, "events.jsonl"), "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return ""; throw e; })).split("\n");
  return lines.flatMap((line, i) => {
    if (!line) return [];
    const cut = line.endsWith(CUT);
    try {
      const event: unknown = JSON.parse(cut ? line.slice(0, -1) : line);
      if (!isEvent(event)) throw new Error("not an event"); // no version wrote one: as a broken line
      return [event];
    } catch {
      // The last one without a new line, or a cut one, was never written in full: its writer didn't get told it was.
      if (strict && !cut && i < lines.length - 1) throw new Error(`events.jsonl has a line that can't be read (line ${i + 1}): finish needs-you`);
      return [];
    }
  });
}

export async function append<E extends NewEvent>(dir: string, event: E) {
  const line: E & { at: number } = { at: Date.now(), ...event };
  const file = await open(join(dir, "events.jsonl"), "a+");
  try {
    const { size } = await file.stat();
    // An unfinished line would swallow this one.
    const unfinished = size > 0 && (await file.read(Buffer.alloc(1), 0, 1, size - 1)).buffer[0] !== 10;
    await file.appendFile((unfinished ? CUT + "\n" : "") + JSON.stringify(line) + "\n");
  } finally { await file.close(); }
  return line;
}

/** A file that is complete or not there, also when the disk is full; never over one that is there. */
export async function place(path: string, text: string): Promise<void> {
  const temp = `${path}.tmp-${randomUUID().slice(0, 8)}`;
  try { await writeFile(temp, text, { flag: "wx", mode: 0o600 }); await link(temp, path); }
  finally { await rm(temp, { force: true }); }
}

/**
 * `work` while no other process holds the run's log. A lock is never taken over: nobody can tell that safely.
 * After `wait` ms of another's lock, `must` throws and without it `work` runs anyway.
 */
export async function locked<T>(dir: string, work: () => Promise<T>, { must, wait = must ? MUST_WAIT : MAY_WAIT }: { must?: boolean; wait?: number } = {}): Promise<T> {
  const lock = join(dir, "events.lock");
  let mine = false;
  for (const until = Date.now() + wait; ;) {
    try { await writeFile(lock, "", { flag: "wx", mode: 0o600 }); mine = true; break; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (Date.now() >= until) {
      if (must) throw new Error(`The run's log is locked: try again. If it stays like this, finish needs-you and ask the person to delete ${lock}`);
      break;
    }
    await new Promise((go) => setTimeout(go, LOCK_EVERY));
  }
  try { return await work(); } finally { if (mine) await rm(lock, { force: true }); }
}
