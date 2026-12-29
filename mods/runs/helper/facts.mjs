// What a move is judged by: git and the files of the run folder. Only reads; git may run a filter of the person's.

import { open, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { commitFacts } from "./repos.mjs";

const ROLE = /^(scout|oracle|worker|reviewer|tester)(-[a-z0-9-]+)?$/;

/** The size of a regular file with something in it; throws what is wrong with it. */
async function filled(path, name) {
  const found = await stat(path).catch((e) => { throw new Error(e.code === "ENOENT" ? `${name} doesn't exist` : `${name} can't be read: ${e.message}`); });
  if (!found.isFile()) throw new Error(`${name} isn't a file`); // before opening it: a pipe would never answer
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096), 0, 4096, 0);
    if (!/\S/.test(buffer.toString("utf8", 0, bytesRead))) throw new Error(`${name} is empty`);
  } finally { await file.close(); }
  return found;
}

/** An agent's result, `given` from the run folder → { file, role, mtime, size }. Throws why it doesn't count. */
export async function resultFile(dir, given) {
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
export async function gather(run, dir, { results = [], ids = [] } = {}) {
  let commit = { head: null, time: null, since: null, changed: null, files: [] }, error = null;
  try { commit = await commitFacts(run.worktree, run.base); }
  catch (e) { error = `The worktree ${run.worktree} can't be read: ${e.message}`; }
  const { time: headTime, ...rest } = commit;
  const docs = {};
  for (const { kind, file } of Object.values(run.flow.evidence).flat()) {
    if (kind !== "file") continue;
    docs[file] = await filled(join(dir, file), file).then(async ({ size }) => {
      const text = ids.length ? await readFile(join(dir, file), "utf8") : "";
      return { size, mentions: ids.filter((id) => text.includes(id)) };
    }, () => null);
  }
  const judged = await Promise.all(results.map((given) => resultFile(dir, given).then(
    ({ file, role, mtime }) => ({ file, role, mtime }), (e) => ({ file: given, error: e.message }))));
  return { ...rest, headTime, adopted: !!run.adopted, docs, results: judged, error };
}
