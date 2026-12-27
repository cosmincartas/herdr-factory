// Approval gates: which of the gates the runbooks declare are switched on, for every project.
// gates.json is read and written only here, so there is one meaning of "can't be used".

import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const GATES = join(homedir(), ".config/herdr-factory/gates.json");
const LOCK_WAIT = 2000, LOCK_EVERY = 50, LOCK_AGE = 10e3; // a write takes milliseconds: an older lock was left behind

const shown = (file) => (file.startsWith(homedir() + "/") ? "~" + file.slice(homedir().length) : file);
const unusable = (file, why) => `${shown(file)} can't be used: ${why}. Fix it or move it away; until then nothing is written to it.`;
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** The file's text, null when there is none → { data } or { error: why }. */
export function parseGates(text) {
  if (text === null) return { data: { version: 1, gates: {} } };
  let data;
  try { data = JSON.parse(text); } catch { return { error: "it isn't JSON" }; }
  if (!isObject(data)) return { error: "it isn't an object" };
  if (data.version !== 1) return { error: '"version" isn\'t 1' };
  if (!isObject(data.gates)) return { error: '"gates" isn\'t an object' };
  for (const [name, gates] of Object.entries(data.gates)) {
    if (!isObject(gates)) return { error: `"${name}" isn't an object` };
    const odd = Object.keys(gates).find((id) => typeof gates[id] !== "boolean");
    if (odd !== undefined) return { error: `"${name}.${odd}" isn't true or false` };
  }
  return { data };
}

/** The file as it is → { text, data } or { text, error: the whole sentence }. Never throws. */
export async function readGates(file = GATES) {
  let text = null;
  try { text = await readFile(file, "utf8"); }
  catch (e) { if (e.code !== "ENOENT") return { text, error: unusable(file, e.message) }; }
  const { data, error } = parseGates(text);
  return error ? { text, error: unusable(file, error) } : { text, data };
}

/**
 * A runbook's gates as what was read has them → { gates: [{ id, title, stage, file, on }], error }.
 * `on` is null when the file can't be used. A gate that is switched on is never dropped silently.
 */
export function gatesOf(runbook, read, file = GATES) {
  const declared = runbook.gates ?? [];
  if (!declared.length) return { gates: [], error: null };
  if (read.error) return { gates: declared.map((g) => ({ ...g, on: null })), error: read.error };
  const set = Object.hasOwn(read.data.gates, runbook.name) ? read.data.gates[runbook.name] : {};
  const lost = Object.keys(set).find((id) => set[id] && !declared.some((g) => g.id === id));
  return {
    gates: declared.map((g) => ({ ...g, on: Object.hasOwn(set, g.id) && set[g.id] })),
    error: lost === undefined ? null : unusable(file, `it switches on the gate "${lost}" of ${runbook.name}, which that runbook doesn't have`),
  };
}

/** The ids of a runbook's gates that are on. A runbook without gates doesn't read the file. */
export async function gatesFor(runbook, file = GATES) {
  if (!runbook.gates?.length) return [];
  const { gates, error } = gatesOf(runbook, await readGates(file), file);
  if (error) throw new Error(error);
  return gates.filter((g) => g.on).map((g) => g.id);
}

/** `work` while no other process writes the file. */
async function locked(file, work) {
  const lock = file + ".lock";
  await mkdir(dirname(file), { recursive: true });
  for (const until = Date.now() + LOCK_WAIT; ;) {
    try { await writeFile(lock, "", { flag: "wx", mode: 0o600 }); break; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
    if (age > LOCK_AGE) await rm(lock, { force: true });
    else if (Date.now() >= until) throw new Error(`${shown(file)} is being written by someone else: try again`);
    else await new Promise((go) => setTimeout(go, LOCK_EVERY));
  }
  try { return await work(); } finally { await rm(lock, { force: true }); }
}

/** Switches one gate. Other fields of the file stay; nothing is written over a file that can't be used. */
export async function setGate(runbook, gate, on, file = GATES) {
  return locked(file, async () => {
    // The lock keeps out other writers, the second read a person's editor.
    for (let again = false; ; again = true) {
      const read = await readGates(file), error = read.error ?? gatesOf(runbook, read, file).error;
      if (error) throw new Error(error);
      if (!runbook.gates?.some((g) => g.id === gate)) throw new Error(`the runbook ${runbook.name} has no gate "${gate}"`);
      const { data } = read, mine = Object.hasOwn(data.gates, runbook.name) ? data.gates[runbook.name] : {};
      data.gates[runbook.name] = { ...mine, [gate]: on };
      const temp = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
      try {
        await writeFile(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
        if ((await readGates(file)).text === read.text) {
          // A new file is linked into place: never over one that appeared.
          try { return await (read.text === null ? link : rename)(temp, file); }
          catch (e) { if (e.code !== "EEXIST") throw e; }
        }
      } finally { await rm(temp, { force: true }); }
      if (again) throw new Error(`${shown(file)} keeps changing: try again`);
    }
  });
}

/** What Configuration shows: the runbooks that declare gates, each with what is switched on. */
export async function gateSettings(runbooks, file = GATES) {
  const read = await readGates(file);
  return {
    file, error: read.error ?? null,
    runbooks: runbooks.filter((r) => r.gates?.length).map((r) => ({ name: r.name, title: r.title, ...gatesOf(r, read, file) })),
  };
}
