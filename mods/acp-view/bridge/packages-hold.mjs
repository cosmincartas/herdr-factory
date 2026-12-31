// Keeps the folder of the packages this bridge started from. packages.sh removes a folder that no process names in
// its command line, and the SDK agent's Claude has no path of the bridge there: a shell that only waits names it.

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** @param {{ log: (...parts: unknown[]) => void }} options  @returns {() => void}  Lets the folder go. */
export function holdPackages({ log }) {
  let modules;
  try { modules = realpathSync(fileURLToPath(new URL("node_modules", import.meta.url))); } catch { return () => {}; }
  // Not a link that packages.sh made: nothing removes it.
  if (!/\/\.packages\/[^/]+\/node_modules$/.test(modules)) return () => {};
  // `read` is the shell's own, so no other program takes its place and its arguments stay. It ends when stdin does,
  // also when the bridge is killed.
  const holder = spawn("/bin/sh", ["-c", "read _", "acp-view-packages", modules + "/"], { stdio: ["pipe", "ignore", "ignore"] });
  holder.on("error", (e) => log("the packages are not held:", e.message));
  holder.stdin.on("error", () => {});
  return () => holder.stdin.end();
}
