#!/usr/bin/env node
// A run's `check <command> [arguments]`: runs the command in the worktree, without a shell, and records command,
// exit code and commit in the log, with the output in checks/ of the run folder. Exit code: the command's own;
// 125 when it didn't run. An entry of its own, which runs.ts never imports: `progress` starts no command it is given.

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, rmSync, writeSync } from "node:fs";
import { lstat, mkdir, readFile, readlink } from "node:fs/promises";
import { constants } from "node:os";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { join } from "node:path";
import { append, locked, readMade } from "./log.ts";
import type { NewEvent } from "./log.ts";
import { listed } from "./flow.ts";
import { RECORDED_FILES, commitFacts, trackedChanges } from "./repos.ts";
import { paths } from "./state.ts";

const HEAD = 1 << 20, TAIL = 64 << 10, SHOWN = 4 << 10; // the output kept from its start and its end, and shown
const PASSED = 512; // shown of one that passed: its summary. What the orchestrator reads stays in its context
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const KILL_AFTER = 5000, DRAIN = 2000; // what is left running may hold the output open for good

/** What is in each of the changed files: the same before and after, or other code ran. */
async function contents(worktree: string, changed: string[]) {
  const of = async (path: string) => {
    try {
      const file = join(worktree, path), found = await lstat(file);
      if (found.isSymbolicLink()) return await readlink(file);
      // Only a regular file is opened: a pipe would never answer.
      return found.isFile() ? createHash("sha256").update(await readFile(file)).digest("hex") : `mode ${found.mode}`;
    } catch (e) { return (e as NodeJS.ErrnoException).code; }
  };
  return JSON.stringify(await Promise.all(changed.map(async (path) => [path, await of(path)])));
}

/** → { code, signal, bytes, cut, shown }. `signal`: what ended the command, or what this process was told. */
async function run([program, ...args]: string[], cwd: string, file: string) {
  const { HERDR_FACTORY_STATE, ...env } = process.env; // set by the run's script for this file, not for the command
  let bytes = 0, rest = Buffer.alloc(0), shown = Buffer.alloc(0), told: NodeJS.Signals | null = null, child: ChildProcessByStdio<null, Readable, Readable> | null = null, killed = false;
  let kill: NodeJS.Timeout | undefined, drain: NodeJS.Timeout | undefined;
  const out = openSync(file, "wx", 0o600);
  const take = (chunk: Buffer) => {
    const room = Math.max(HEAD - bytes, 0);
    if (room) writeSync(out, chunk.subarray(0, room));
    if (chunk.length > room) rest = Buffer.concat([rest, chunk.subarray(room)]).subarray(-TAIL);
    shown = Buffer.concat([shown, chunk]).subarray(-SHOWN);
    bytes += chunk.length;
  };
  const toGroup = (signal: NodeJS.Signals) => { try { process.kill(-child!.pid!, signal); } catch {} }; // it can have ended
  const alive = () => { try { process.kill(-child!.pid!, 0); return true; } catch { return false; } };
  const pass = (signal: NodeJS.Signals) => {
    told ??= signal;
    toGroup(signal);
    kill ??= setTimeout(() => { toGroup("SIGKILL"); killed = true; }, KILL_AFTER);
  };
  try {
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
      // A group of its own, so that a signal reaches all it started.
      child = spawn(program, args, { cwd, env, shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      for (const name of SIGNALS) process.on(name, pass);
      child.stdout.on("data", take);
      child.stderr.on("data", take);
      child.on("error", reject);
      child.on("exit", () => { drain = setTimeout(() => { child!.stdout.destroy(); child!.stderr.destroy(); }, DRAIN); });
      child.on("close", (...ended) => resolve(ended));
    });
    // What ignored the signal can live on with its output closed: wait until it has ended or is killed.
    while (told && !killed && alive()) await new Promise((go) => setTimeout(go, 50));
    const left = Math.max(bytes - HEAD, 0) - rest.length;
    if (left) writeSync(out, `\n… ${left} bytes left out …\n`);
    writeSync(out, rest);
    return { code, signal: told ?? signal, bytes, cut: left > 0, shown };
  } catch (e) {
    rmSync(file, { force: true });
    throw new Error(`check can't start "${program}": ${(e as Error).message}`);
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
  const before = await commitFacts(worktree, base, Infinity), tracked = await trackedChanges(worktree);
  // A file can change between the two looks: what either found is uncommitted. Cut only after counting.
  const found = [...new Set([...before.files, ...tracked])];
  const dirty = { changed: found.length, files: found.slice(0, RECORDED_FILES) };
  // What is uncommitted in the person's own checkout is theirs: named, not held against the run.
  if (dirty.changed && !adopted) throw new Error(`check doesn't run with uncommitted changes: ${listed(dirty)}. Commit first.`);
  const held = await contents(worktree, tracked);

  const output = `checks/check-${randomUUID().slice(0, 8)}.log`;
  await mkdir(join(dir, "checks"), { recursive: true, mode: 0o700 });
  const { code, signal, bytes, cut, shown } = await run(command, worktree, join(dir, output));
  // A git that can't tell any more counts as changed.
  const now = async () => contents(worktree, await trackedChanges(worktree));
  const moved = await Promise.all([commitFacts(worktree, base), now()]).then(([after, files]) => after.head !== before.head || files !== held, () => true);
  const event: NewEvent = {
    type: "check", command, code, signal: signal ?? undefined, commit: before.head, moved: moved || undefined, output, bytes, cut: cut || undefined,
    ...(dirty.changed && dirty),
  };
  await locked(dir, () => append(dir, event), { must: false });

  const verdict = moved ? "doesn't count" : code === 0 && !signal ? "passed" : "failed";
  const said = [`check ${verdict}: ${command.join(" ")} (${signal ? "ended by " + signal : "exit " + code}) at ${before.head.slice(0, 7)}. Output: ${join(dir, output)}`];
  if (moved) said.push("The commit or a tracked file changed while it ran.");
  if (dirty.changed) said.push(`Uncommitted in this handed-over space: ${listed(dirty)}.`);
  const end = verdict === "passed" ? shown.subarray(-PASSED) : shown;
  process.stdout.write(end);
  process.stdout.write((end.length && end.at(-1) !== 10 ? "\n" : "") + said.join(" ") + "\n");
  process.exitCode = signal ? 128 + constants.signals[signal] : code;
}

main().catch((e: Error | undefined) => { process.stderr.write((e?.message ?? String(e)) + "\n"); process.exitCode = 125; });
