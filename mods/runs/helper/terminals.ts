// What hc says of the terminals: which are live, a run's orchestrator, and why nothing can be typed into it.

import type { exec } from "./repos.ts";
import { isObject } from "./gates.ts";

// hc waits up to 60 s while someone types in the terminal. Both stay under shared/runs/store.ts's ANSWER_TIMEOUT.
export const LS_TIMEOUT = 10000, SEND_TIMEOUT = 90000;

/** A terminal as `hc ls` has it; of one, only that it is an object is checked. */
export type Terminal = { address: string; state?: string; status?: string };
const isTerminal = (t: unknown): t is Terminal => isObject(t);

/** What to say when an answer can't be sent to the orchestrator, or null. Only a waiting one gets text typed in. */
export function refusal(lead: Terminal | undefined): string | null {
  if (!lead) return "The orchestrator's terminal has ended";
  if (lead.status === "idle") return null;
  if (lead.status === "done") return "The orchestrator's last message hasn't been looked at: open its terminal and answer there";
  if (lead.status === "working") return "The orchestrator is already working";
  if (lead.status === "blocked" || lead.status === "error") return "The orchestrator is waiting at a prompt of its own: answer in its terminal";
  return "The orchestrator isn't running: look at its terminal"; // a shell there would run the text
}
// hc's exit codes that say it typed nothing.
export const NOT_SENT: Record<string, string> = {
  3: "The orchestrator's terminal has ended", 11: "The orchestrator's terminal has ended",
  9: "The orchestrator is waiting at a prompt of its own: answer in its terminal", 10: "The orchestrator stopped waiting just now: look at its terminal",
};

/** What hc printed. Throws when it is no object: then nothing is known. */
export function printedBy(out: string): Record<string, unknown> {
  const found: unknown = JSON.parse(out);
  if (!isObject(found)) throw new Error("hc printed no object: " + out.slice(0, 200));
  return found;
}
/** The terminals that `hc ls --json` printed. */
function terminalsOf(out: string): Terminal[] {
  const all = printedBy(out).terminals ?? [];
  if (!Array.isArray(all) || !all.every(isTerminal)) throw new Error("hc printed no list of terminals");
  return all;
}

/** The run's live orchestrator, if it has one. */
export async function leadOf(id: string, run: typeof exec) {
  const ls = await run("hc", ["ls", "--json", "--label", "factory.run=" + id], { timeout: LS_TIMEOUT });
  if (!ls.ok) throw new Error("hc ls failed: " + ls.err.slice(0, 200));
  return terminalsOf(ls.out).find((t) => t.state === "live");
}

/** The addresses of the live terminals, all or those with a label. Throws when hc can't tell. */
export async function live(run: typeof exec, ...label: string[]) {
  const ls = await run("hc", ["ls", "--json", ...label], { timeout: LS_TIMEOUT });
  if (!ls.ok) throw new Error("hc ls failed: " + ls.err.slice(0, 200));
  return terminalsOf(ls.out).filter((t) => t.state === "live").map((t) => t.address);
}
