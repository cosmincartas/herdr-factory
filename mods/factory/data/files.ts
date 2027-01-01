// Files of a machine; null is this computer. Herdr reads and runs programs on any machine, but writes only here.

import { exec, home, writeTextFile } from "herdr";
import { placeOn } from "../../../shared/runs/store.ts";

export const homeOf = async (machine: string | null) => (machine ? (await placeOn(machine)).home : home());

// $1: the file, or what it links to; $2: its new text; $3: what it must still hold, without a $3 it must not be there.
const WRITE = `f=$(readlink -f "$1" 2>/dev/null) || f=$1
if [ $# -lt 3 ]; then [ ! -e "$f" ]; else [ "$(cat "$f" && echo x)" = "$3x" ]; fi || { echo "the file changed meanwhile" >&2; exit 1; }
t=$(mktemp "$f.tmp-XXXXXX") && printf %s "$2" >"$t" && mv "$t" "$f" || { rm -f "$t"; exit 1; }`;

/** As Herdr's writeTextFile, on a machine: replaces the file in one step if it still holds `expected`; null: it must be new. */
export async function writeText(machine: string | null, path: string, text: string, expected: string | null) {
  if (!machine) { await writeTextFile(path, text, expected); return; }
  const r = await exec("sh", ["-c", WRITE, "sh", path, text, ...(expected === null ? [] : [expected])], { on: machine, timeout: 15000 });
  if (r.code) throw new Error(r.stderr.trim() || "the file couldn't be written");
}
