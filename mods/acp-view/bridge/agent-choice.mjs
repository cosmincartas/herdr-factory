// Which agent this bridge runs: the adapter, unless the settings of herdr-factory on this machine say "sdk". Read once,
// at the start, so a bridge that runs keeps its agent.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * @param {{ resume?: string, home?: string, read?: (path: string, encoding: "utf8") => string }} options
 * @returns {{ kind: "adapter" | "sdk", why: string }}  `why` is for the log.
 */
export function chooseAgent({ resume, home = homedir(), read = readFileSync }) {
  const file = join(home, ".config/herdr-factory/factory.json");
  const adapter = (why) => ({ kind: "adapter", why });
  let value;
  try {
    value = JSON.parse(read(file, "utf8"))?.acpViewAgent;
  } catch (e) {
    return adapter(e.code === "ENOENT" ? "no " + file : "can't read " + file + ": " + e.message);
  }
  if (value === undefined) return adapter("no acpViewAgent in " + file);
  if (value === "adapter") return adapter("acpViewAgent in " + file);
  if (value !== "sdk") return adapter("acpViewAgent in " + file + " is " + JSON.stringify(value) + ", which is not \"sdk\" or \"adapter\"");
  // A conversation is resumed by the adapter only: the SDK agent would start a new one in its place.
  return resume ? adapter("--resume, which the SDK agent cannot do") : { kind: "sdk", why: "acpViewAgent in " + file };
}
