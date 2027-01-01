// Approval gates: which of the gates the runbooks declare are switched on, for every project.
// gates.json is read and written only here, so there is one meaning of "can't be used".

import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Run } from "../../../shared/runs/contract.ts";

export const GATES = join(homedir(), ".config/herdr-factory/gates.json");
const LOCK_WAIT = 2000, LOCK_EVERY = 50; // a write takes milliseconds

const shown = (file: string) => (file.startsWith(homedir() + "/") ? "~" + file.slice(homedir().length) : file);
const unusable = (file: string, why: string) => `${shown(file)} can't be used: ${why}. Fix it or move it away; until then nothing is written to it.`;
export const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

export type Gate = NonNullable<Run["gates"]>[number];
/** What a runbook says of its gates. */
type Gated = { name: string; gates?: Gate[] };
/** gates.json, other fields aside. */
type Settings = { version: 1; gates: Record<string, Record<string, boolean>> };
type Parsed = { data: Settings; error?: undefined } | { error: string; data?: undefined };
export type ReadGates = { text: string | null } & Parsed;

/** The file's text, null when there is none → { data } or { error: why }. */
export function parseGates(text: string | null): Parsed {
  if (text === null) return { data: { version: 1, gates: {} } };
  let data: unknown;
  try { data = JSON.parse(text); } catch { return { error: "it isn't JSON" }; }
  if (!isObject(data)) return { error: "it isn't an object" };
  if (data.version !== 1) return { error: '"version" isn\'t 1' };
  if (!isObject(data.gates)) return { error: '"gates" isn\'t an object' };
  for (const [name, gates] of Object.entries(data.gates)) {
    if (!isObject(gates)) return { error: `"${name}" isn't an object` };
    const odd = Object.keys(gates).find((id) => typeof gates[id] !== "boolean");
    if (odd !== undefined) return { error: `"${name}.${odd}" isn't true or false` };
  }
  return { data: data as Settings }; // each part was looked at above
}

/** The file as it is → { text, data } or { text, error: the whole sentence }. Never throws. */
export async function readGates(file = GATES): Promise<ReadGates> {
  let text: string | null = null;
  try { text = await readFile(file, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { text, error: unusable(file, (e as Error).message) }; }
  const { data, error } = parseGates(text);
  return error !== undefined ? { text, error: unusable(file, error) } : { text, data: data! };
}

/**
 * A runbook's gates as what was read has them → { gates: [{ id, title, stage, file, on }], error }.
 * `on` is null when the file can't be used. A gate that is switched on is never dropped silently.
 */
export function gatesOf(runbook: Gated, read: ReadGates, file = GATES): { gates: (Gate & { on: boolean | null })[]; error: string | null } {
  const declared = runbook.gates ?? [];
  if (!declared.length) return { gates: [], error: null };
  if (read.error !== undefined) return { gates: declared.map((g) => ({ ...g, on: null })), error: read.error };
  const set: Record<string, boolean> = Object.hasOwn(read.data.gates, runbook.name) ? read.data.gates[runbook.name] : {};
  const lost = Object.keys(set).find((id) => set[id] && !declared.some((g) => g.id === id));
  return {
    gates: declared.map((g) => ({ ...g, on: Object.hasOwn(set, g.id) && set[g.id] })),
    error: lost === undefined ? null : unusable(file, `it switches on the gate "${lost}" of ${runbook.name}, which that runbook doesn't have`),
  };
}

/** The ids of a runbook's gates that are on. A runbook without gates doesn't read the file. */
export async function gatesFor(runbook: Gated, file = GATES): Promise<string[]> {
  if (!runbook.gates?.length) return [];
  const { gates, error } = gatesOf(runbook, await readGates(file), file);
  if (error) throw new Error(error);
  return gates.filter((g) => g.on).map((g) => g.id);
}

/** `work` while no other process writes the file. A lock is never taken over: nobody can tell that safely. */
async function locked<T>(file: string, work: () => Promise<T>): Promise<T> {
  const lock = file + ".lock";
  await mkdir(dirname(file), { recursive: true });
  for (const until = Date.now() + LOCK_WAIT; ;) {
    try { await writeFile(lock, "", { flag: "wx", mode: 0o600 }); break; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (Date.now() >= until) throw new Error(`${shown(file)} is being written by someone else: try again. If it stays like this, ${shown(lock)} was left behind: delete it.`);
    await new Promise((go) => setTimeout(go, LOCK_EVERY));
  }
  try { return await work(); } finally { await rm(lock, { force: true }); }
}

/** Switches one gate. Other fields of the file stay; nothing is written over a file that can't be used. */
export async function setGate(runbook: Gated, gate: string, on: boolean, file = GATES): Promise<void> {
  return locked(file, async () => {
    // The lock keeps out other writers, the second read a person's editor.
    for (let again = false; ; again = true) {
      const read = await readGates(file), error = read.error ?? gatesOf(runbook, read, file).error;
      if (error) throw new Error(error);
      if (!runbook.gates?.some((g) => g.id === gate)) throw new Error(`the runbook ${runbook.name} has no gate "${gate}"`);
      const data = read.data!, mine = Object.hasOwn(data.gates, runbook.name) ? data.gates[runbook.name] : {};
      data.gates[runbook.name] = { ...mine, [gate]: on };
      const temp = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
      try {
        await writeFile(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
        if ((await readGates(file)).text === read.text) {
          // A new file is linked into place: never over one that appeared.
          try { return await (read.text === null ? link : rename)(temp, file); }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
        }
      } finally { await rm(temp, { force: true }); }
      if (again) throw new Error(`${shown(file)} keeps changing: try again`);
    }
  });
}

/** What Configuration shows: the runbooks that declare gates, each with what is switched on. */
export async function gateSettings(runbooks: (Gated & { title?: string })[], file = GATES) {
  const read = await readGates(file);
  return {
    file, error: read.error ?? null,
    runbooks: runbooks.filter((r) => r.gates?.length).map((r) => ({ name: r.name, title: r.title, ...gatesOf(r, read, file) })),
  };
}
