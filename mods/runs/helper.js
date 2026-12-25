// Runs helper/runs.mjs from the views.
import { appHome, exec } from "herdr";

let node = null;
// Herdr's PATH may lack version managers (mise, nvm) that the shell rc adds: ask the shell once.
async function nodePath() {
  if (node) return node;
  for (const [shell, flags] of [["/bin/sh", "-c"], ["/bin/zsh", "-lic"], ["/bin/bash", "-lic"]]) {
    const r = await exec(shell, [flags, "command -v node"], { timeout: 15000 }).catch(() => null);
    const p = r?.stdout.trim().split("\n").pop();
    if (r?.code === 0 && p?.startsWith("/")) return (node = p);
  }
  throw new Error("node not found on PATH or in your login shell");
}

/** Runs a command of runs.mjs → its JSON, or null when it prints none. Throws its error. */
export async function runs(args, timeout = 60000) {
  const r = await exec(await nodePath(), [appHome() + "/mods/runs/helper/runs.mjs", ...args], { timeout });
  if (r.code) throw new Error((r.stderr || r.stdout).trim().slice(0, 400) || "runs.mjs failed");
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
