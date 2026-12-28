// A run's folder on disk: run.json, the event log and the lock on it.

import { randomUUID } from "node:crypto";
import { link, open, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const LOCK_EVERY = 20, MUST_WAIT = 5000, MAY_WAIT = 2000; // a holder is done in milliseconds
// Ends a line that was never finished. JSON has no such character as it is, so it can't be part of an event.
const CUT = "\x18";

export const readMade = async (dir) => JSON.parse(await readFile(join(dir, "run.json"), "utf8"));

/** The events. `strict`: throws on a line that can't be read, as it could be the one that decides. */
export async function readEvents(dir, { strict = false } = {}) {
  // Only a log that isn't there is empty: an answer must not be decided on one that can't be read.
  const lines = (await readFile(join(dir, "events.jsonl"), "utf8").catch((e) => { if (e.code === "ENOENT") return ""; throw e; })).split("\n");
  return lines.flatMap((line, i) => {
    if (!line) return [];
    const cut = line.endsWith(CUT);
    try { return [JSON.parse(cut ? line.slice(0, -1) : line)]; }
    catch {
      // The last one without a new line, or a cut one, was never written in full: its writer didn't get told it was.
      if (strict && !cut && i < lines.length - 1) throw new Error(`events.jsonl has a line that can't be read (line ${i + 1}): finish needs-you`);
      return [];
    }
  });
}

export async function append(dir, event) {
  const line = { at: Date.now(), ...event };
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
export async function place(path, text) {
  const temp = `${path}.tmp-${randomUUID().slice(0, 8)}`;
  try { await writeFile(temp, text, { flag: "wx", mode: 0o600 }); await link(temp, path); }
  finally { await rm(temp, { force: true }); }
}

/**
 * `work` while no other process holds the run's log. A lock is never taken over: nobody can tell that safely.
 * After `wait` ms of another's lock, `must` throws and without it `work` runs anyway.
 */
export async function locked(dir, work, { must, wait = must ? MUST_WAIT : MAY_WAIT } = {}) {
  const lock = join(dir, "events.lock");
  let mine = false;
  for (const until = Date.now() + wait; ;) {
    try { await writeFile(lock, "", { flag: "wx", mode: 0o600 }); mine = true; break; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    if (Date.now() >= until) {
      if (must) throw new Error(`The run's log is locked: try again. If it stays like this, finish needs-you and ask the person to delete ${lock}`);
      break;
    }
    await new Promise((go) => setTimeout(go, LOCK_EVERY));
  }
  try { return await work(); } finally { if (mine) await rm(lock, { force: true }); }
}
