// Keeps the folder of the packages this bridge started from. packages.sh removes a folder that no process names in
// its command line, and the SDK agent's Claude has no path of the bridge there: a shell that only waits names it.

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The folder that the link names now.
const current = () => {
  try { return realpathSync(fileURLToPath(new URL("node_modules", import.meta.url))); } catch { return undefined; }
};

type Options = { log: (...parts: unknown[]) => void };

/** Returns what lets the folder go. */
export function holdPackages({ log }: Options, modules = current()): () => void {
  // Not a link that packages.sh made: nothing removes it.
  if (!/\/\.packages\/[^/]+\/node_modules$/.test(modules ?? "")) return () => {};
  // `read` is the shell's own, so no other program takes its place and its arguments stay. It ends when stdin does,
  // also when the bridge is killed.
  const holder = spawn("/bin/sh", ["-c", "read _", "acp-view-packages", modules + "/"], { stdio: ["pipe", "ignore", "ignore"] });
  holder.on("error", (e) => log("the packages are not held:", e.message));
  holder.stdin.on("error", () => {});
  return () => holder.stdin.end();
}

/**
 * Loads what runs from the packages with their folder held: from before the load, so that no sweep takes it meanwhile,
 * and also the folder after it when an install moved the link, since either may be the one that was loaded. Not covered:
 * a sweep that listed the processes before the holder started, and two installs within one load.
 */
export async function loadHeld<T>(load: () => Promise<T>, options: Options): Promise<{ loaded: T; release: () => void }> {
  const before = current();
  const releases = [holdPackages(options, before)];
  const loaded = await load();
  const after = current();
  if (after !== before) releases.push(holdPackages(options, after));
  return { loaded, release: () => releases.forEach((release) => release()) };
}
