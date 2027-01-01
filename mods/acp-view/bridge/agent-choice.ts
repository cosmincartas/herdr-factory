// Which agent this bridge runs: the adapter, unless the settings of herdr-factory on this machine say "sdk". Read once,
// at the start, so a bridge that runs keeps its agent.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Options = { home?: string; read?: (path: string, encoding: "utf8") => string };
/** `why` is for the log. */
type Choice = { kind: "adapter" | "sdk"; why: string };

export function chooseAgent({ home = homedir(), read = readFileSync }: Options = {}): Choice {
  const file = join(home, ".config/herdr-factory/factory.json");
  const adapter = (why: string): Choice => ({ kind: "adapter", why });
  let value;
  try {
    value = JSON.parse(read(file, "utf8"))?.acpViewAgent;
  } catch (e) {
    return adapter((e as NodeJS.ErrnoException).code === "ENOENT" ? "no " + file : "can't read " + file + ": " + (e as Error).message);
  }
  if (value === undefined) return adapter("no acpViewAgent in " + file);
  if (value === "adapter") return adapter("acpViewAgent in " + file);
  if (value !== "sdk") return adapter("acpViewAgent in " + file + " is " + JSON.stringify(value) + ", which is not \"sdk\" or \"adapter\"");
  return { kind: "sdk", why: "acpViewAgent in " + file };
}
