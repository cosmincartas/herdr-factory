// Other machines that Herdr is connected to (`hc machine ls`): how this computer names what is on them, and where
// things are there. A machine is its name, or null for this computer.

// No import from Herdr, also not a type: mods/factory's logic/ reaches this file through condition.ts.
import { messageOf } from "../ui/text.ts";

/** Herdr's `exec`, as far as this file calls it. */
type Exec = (command: string, args: string[], options: { on: string; timeout: number }) => Promise<{ code: number; stdout: string }>;

/** Where things are on another machine: what runs node there, its PATH, the app's folder and the home folder. */
export type Place = { node: string; path: string; app: string; home: string };

/** The machine that an id or an address of this computer names (`jarvis/t3`), or null. */
export const machineOf = (id: string | null | undefined): string | null => (id?.includes("/") ? id.slice(0, id.indexOf("/")) : null);
/** The id as its own machine has it. */
export const bareOf = <T extends string | null | undefined>(id: T): T | string => (id?.includes("/") ? id.slice(id.indexOf("/") + 1) : id);
/** An id of `machine` as this computer names it. */
export const idOn = <T extends string | null | undefined>(machine: string | null | undefined, id: T): T | string => (machine && id ? `${machine}/${id}` : id);

// Prints, after a line of its own (an rc file can print too): node, PATH, the app's folder and the home folder.
const PLACE = 'n=$(command -v node) && command -v hc >/dev/null && printf "\\n@herdr-factory\\n%s\\n%s\\n%s\\n%s\\n" "$n" "$PATH" "${HERDR_APP_HOME:-$HOME/.config/herdr-app}" "$HOME"';

/** Asks another machine where things are: { node, path, app, home }. Its login shell can know what its PATH lacks. `exec`: Herdr's. */
export async function askPlace(exec: Exec, machine: string): Promise<Place> {
  let why = "", answered = false;
  for (const [shell, flags] of [["/bin/sh", "-c"], ["/bin/zsh", "-lic"], ["/bin/bash", "-lic"]]) {
    const r = await exec(shell, [flags, PLACE], { on: machine, timeout: 15000 }).catch((e: unknown) => { why ||= messageOf(e); return null; });
    const [node, path, app, home] = r?.stdout.split("\n@herdr-factory\n")[1]?.split("\n") ?? [];
    if (r?.code === 0 && node?.startsWith("/")) return { node, path, app, home };
    answered ||= Boolean(r);
  }
  throw Object.assign(new Error(answered ? `node and hc weren't found on ${machine}, on PATH or in its login shell` : why || `Couldn't reach ${machine}`), { missing: answered });
}
