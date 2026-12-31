// What a move is judged by: git and the files of the run folder. Only reads; git may run a filter of the person's.

import { open, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { commitFacts } from "./repos.ts";
import type { Made } from "./runs.ts";

const ROLE = /^(scout|oracle|worker|reviewer|tester)(-[a-z0-9-]+)?$/;

/** A named result, or why it doesn't count. */
type Result = { file: string; role: string; mtime: number; error?: undefined } | { file: string; error: string; role?: undefined; mtime?: undefined };
/** What a move is judged by. */
export type Facts = {
  head: string | null; headTime: number | null; since: number | null; changed: number | null; files: string[]; adopted: boolean;
  docs: Record<string, { size: number; mentions: string[] } | null>; results: Result[]; error: string | null;
};

/** The size of a regular file with something in it; throws what is wrong with it. */
async function filled(path: string, name: string) {
  const found = await stat(path).catch((e: NodeJS.ErrnoException) => { throw new Error(e.code === "ENOENT" ? `${name} doesn't exist` : `${name} can't be read: ${e.message}`); });
  if (!found.isFile()) throw new Error(`${name} isn't a file`); // before opening it: a pipe would never answer
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096), 0, 4096, 0);
    if (!/\S/.test(buffer.toString("utf8", 0, bytesRead))) throw new Error(`${name} is empty`);
  } finally { await file.close(); }
  return found;
}

/** An agent's result, `given` from the run folder → { file, role, mtime, size }. Throws why it doesn't count. */
export async function resultFile(dir: string, given: string) {
  // Judged by where it really is, so that a link can't bring in a file from elsewhere or give it another role.
  const nowhere = () => { throw new Error(`${given} doesn't exist`); };
  const real = await realpath(resolve(dir, given)).catch(nowhere);
  const root = join(await realpath(dir).catch(nowhere), "agents"); // not where a link at agents/ leads
  const parts = relative(root, real).split(sep);
  if (!real.startsWith(root + sep) || parts.length < 2) throw new Error(`${given} isn't a file under agents/<name>/ of this run`);
  const role = ROLE.exec(parts[0])?.[1];
  if (!role) throw new Error(`${given} is in agents/${parts[0]}/, which names no role: scout, oracle, worker, reviewer or tester, alone or with -<more>`);
  const found = await filled(real, given);
  return { file: ["agents", ...parts].join("/"), role, mtime: found.mtimeMs, size: found.size };
}

/**
 * → { head, headTime, since, changed, files, adopted, docs: { file: { size, mentions } | null }, results, error }.
 * `docs`: the files the run's flow asks for, `mentions`: those of `ids` in the text. `error`: why git can't tell.
 */
export async function gather(run: Pick<Made, "worktree" | "base" | "flow" | "adopted">, dir: string, { results = [], ids = [] }: { results?: string[]; ids?: string[] } = {}): Promise<Facts> {
  let commit: { head: string | null; time: number | null; since: number | null; changed: number | null; files: string[] } = { head: null, time: null, since: null, changed: null, files: [] }, error: string | null = null;
  try { commit = await commitFacts(run.worktree, run.base); }
  catch (e) { error = `The worktree ${run.worktree} can't be read: ${(e as Error).message}`; }
  const { time: headTime, ...rest } = commit;
  const docs: Facts["docs"] = {};
  for (const item of Object.values(run.flow!.evidence).flat()) {
    if (item.kind !== "file") continue;
    const { file } = item;
    docs[file] = await filled(join(dir, file), file).then(async ({ size }) => {
      const text = ids.length ? await readFile(join(dir, file), "utf8") : "";
      return { size, mentions: ids.filter((id) => text.includes(id)) };
    }, () => null);
  }
  const judged = await Promise.all(results.map((given) => resultFile(dir, given).then(
    ({ file, role, mtime }) => ({ file, role, mtime }), (e: Error) => ({ file: given, error: e.message }))));
  return { ...rest, headTime, adopted: !!run.adopted, docs, results: judged, error };
}
