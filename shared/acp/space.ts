// Opens a folder of a machine as a space there with Claude (ACP). A space can't start with a mod: it
// gets a terminal first, then the tab.

import { exec, run } from "herdr";
import type { ExecResult } from "herdr";

/** The space that `herdr-app do space.new` says it made. Throws its error. */
export function madeSpace({ code, stdout, stderr }: ExecResult): string {
  let made: unknown = null;
  try { made = JSON.parse(stdout); } catch {}
  const said: { space?: unknown; error?: unknown } = typeof made === "object" && made !== null ? made : {};
  if (code === 0 && typeof said.space === "string") return said.space;
  const error = typeof said.error === "string" ? said.error : "";
  throw new Error("Couldn't open the space: " + (error || stderr?.trim() || "Herdr didn't say which one it made").slice(0, 300));
}

/** `machine`: null is this computer. Resolves once the tab was asked for. Keep the calling dialog open until then: closing it ends its tasks. */
export async function openAcpSpace(folder: string, machine: string | null = null): Promise<void> {
  // run() doesn't tell which space it made; the command line does.
  const made = madeSpace(await exec("herdr-app", ["do", "space.new", JSON.stringify({ folder, machine: machine ?? "", focus: true })], { timeout: 60000 }));
  // Here the ids of another machine's spaces start with its name.
  const space = machine && !made.startsWith(machine + "/") ? `${machine}/${made}` : made;
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  run("tab.new", { name: "Claude (ACP)", space, mod: "acp-view", props: { id, cwd: folder, machine, adoptTab: true } });
}
