#!/usr/bin/env node
// A run's `check <command> [arguments]`: runs the command in the worktree, without a shell, and records command,
// exit code and commit in the log, with the output in checks/ of the run folder. Exit code: the command's own;
// 125 when it didn't run. An entry of its own, which runs.mjs never imports: what `progress` allows runs nothing.

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, rmSync, writeSync } from "node:fs";
import { lstat, mkdir, readFile, readlink } from "node:fs/promises";
import { constants } from "node:os";
import { join } from "node:path";
import { append, locked, readMade } from "./log.mjs";
import { commitFacts, trackedChanges } from "./repos.mjs";
import { paths } from "./runs.mjs";

const HEAD = 1 << 20, TAIL = 64 << 10, SHOWN = 4 << 10; // the output kept from its start and its end, and shown
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const KILL_AFTER = 5000, DRAIN = 2000; // what is left running may hold the output open for good

/** The tracked files with uncommitted changes and what is in each: the same before and after, or other code ran. */
async function changes(worktree) {
  const of = async (path) => {
    try {
      const file = join(worktree, path);
      return (await lstat(file)).isSymbolicLink() ? await readlink(file) : createHash("sha256").update(await readFile(file)).digest("hex");
    } catch (e) { return e.code; }
  };
  return JSON.stringify(await Promise.all((await trackedChanges(worktree)).map(async (path) => [path, await of(path)])));
}

/** → { code, signal, bytes, cut, shown }. `signal`: what ended the command, or what this process was told. */
async function run([program, ...args], cwd, file) {
  const { HERDR_FACTORY_STATE, ...env } = process.env; // set by the run's script for this file, not for the command
  let bytes = 0, rest = Buffer.alloc(0), shown = Buffer.alloc(0), told = null, child = null, kill, drain;
  const out = openSync(file, "wx", 0o600);
  const take = (chunk) => {
    const room = Math.max(HEAD - bytes, 0);
    if (room) writeSync(out, chunk.subarray(0, room));
    if (chunk.length > room) rest = Buffer.concat([rest, chunk.subarray(room)]).subarray(-TAIL);
    shown = Buffer.concat([shown, chunk]).subarray(-SHOWN);
    bytes += chunk.length;
  };
  const toGroup = (signal) => { try { process.kill(-child.pid, signal); } catch {} }; // it can have ended
  const pass = (signal) => {
    told ??= signal;
    toGroup(signal);
    kill ??= setTimeout(toGroup, KILL_AFTER, "SIGKILL");
  };
  try {
    const [code, signal] = await new Promise((resolve, reject) => {
      // A group of its own, so that a signal reaches all it started.
      child = spawn(program, args, { cwd, env, shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      for (const name of SIGNALS) process.on(name, pass);
      child.stdout.on("data", take);
      child.stderr.on("data", take);
      child.on("error", reject);
      child.on("exit", () => { drain = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, DRAIN); });
      child.on("close", (...ended) => resolve(ended));
    });
    const left = Math.max(bytes - HEAD, 0) - rest.length;
    if (left) writeSync(out, `\n… ${left} bytes left out …\n`);
    writeSync(out, rest);
    return { code, signal: told ?? signal, bytes, cut: left > 0, shown };
  } catch (e) {
    rmSync(file, { force: true });
    throw new Error(`check can't start "${program}": ${e.message}`);
  } finally {
    clearTimeout(kill);
    clearTimeout(drain);
    closeSync(out);
  }
}

async function main() {
  const [id, ...command] = process.argv.slice(2);
  if (!command.length) throw new Error("usage: check <command> [arguments]");
  const dir = join(paths().runs, id);
  const made = await readMade(dir).catch(() => { throw new Error(`no run ${id}`); });
  const { worktree, base, adopted } = made;
  const before = await commitFacts(worktree, base), tracked = await changes(worktree);
  const files = before.files.join(", ") + (before.changed > before.files.length ? ` and ${before.changed - before.files.length} more` : "");
  // What is uncommitted in the person's own checkout is theirs: named, not held against the run.
  if (before.changed && !adopted) throw new Error(`check doesn't run with uncommitted changes: ${files}. Commit first.`);

  const output = `checks/check-${randomUUID().slice(0, 8)}.log`;
  await mkdir(join(dir, "checks"), { recursive: true, mode: 0o700 });
  const { code, signal, bytes, cut, shown } = await run(command, worktree, join(dir, output));
  // A git that can't tell any more counts as changed.
  const moved = await Promise.all([commitFacts(worktree, base), changes(worktree)]).then(([after, now]) => after.head !== before.head || now !== tracked, () => true);
  const event = {
    type: "check", command, code, signal: signal ?? undefined, commit: before.head, moved: moved || undefined, output, bytes, cut: cut || undefined,
    ...(before.changed && { changed: before.changed, files: before.files }),
  };
  await locked(dir, () => append(dir, event), { must: false });

  const verdict = moved ? "doesn't count" : code === 0 && !signal ? "passed" : "failed";
  const said = [`check ${verdict}: ${command.join(" ")} (${signal ? "ended by " + signal : "exit " + code}) at ${before.head.slice(0, 7)}. Output: ${join(dir, output)}`];
  if (moved) said.push("The commit or a tracked file changed while it ran.");
  if (before.changed) said.push(`Uncommitted in this handed-over space: ${files}.`);
  process.stdout.write(shown);
  process.stdout.write((shown.length && shown.at(-1) !== 10 ? "\n" : "") + said.join(" ") + "\n");
  process.exitCode = signal ? 128 + constants.signals[signal] : code;
}

main().catch((e) => { process.stderr.write((e?.message ?? String(e)) + "\n"); process.exitCode = 125; });
