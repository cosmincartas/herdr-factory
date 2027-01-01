// File operations for the explorer: create, rename and delete, through `exec` so remote spaces
// work too. Every path is absolute; the explorer checks a typed name with parseName first.
import { exec } from "herdr";

/** Exit codes the scripts below use: something already has that name; the source is gone. */
const EXISTS = 3, MISSING = 4;

// $1: the path, $2: d for a folder, f for a file. Missing folders above it are made. A file is made
// with noclobber, so one that appeared since the check is not emptied.
const CREATE = 'p=$1; if [ -e "$p" ] || [ -L "$p" ]; then exit 3; fi; mkdir -p -- "${p%/*}" || exit 1; '
  + 'if [ "$2" = d ]; then mkdir -- "$p"; else (set -C; : > "$p"); fi';

// $1 -> $2, never replacing anything. A target that is the same file (only the case changed, on a
// case-insensitive disk) is allowed.
const RENAME = '[ -e "$1" ] || [ -L "$1" ] || exit 4; '
  + 'if { [ -e "$2" ] || [ -L "$2" ]; } && ! [ "$1" -ef "$2" ]; then exit 3; fi; '
  + 'mkdir -p -- "${2%/*}" && mv -- "$1" "$2"';

// Prints how this machine moves things to the Trash: macOS's trash (macOS 14+, else one on PATH);
// elsewhere gio (GLib), trash-cli's trash-put or a trash on PATH; else "rm": a delete is for good.
const TRASH = 'if [ "$(uname -s)" = Darwin ]; then '
  + '[ -x /usr/bin/trash ] && { echo /usr/bin/trash; exit 0; }; command -v trash >/dev/null 2>&1 && { echo trash; exit 0; }; '
  + 'else for t in gio trash-put trash; do command -v "$t" >/dev/null 2>&1 && { echo "$t"; exit 0; }; done; fi; echo rm';

const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A name typed for a new or renamed entry: { rel, dir } (rel is relative to the folder it goes
 *  in, and "a/b" makes folder a on the way; dir: it ended with "/"), or { error }. */
export function parseName(text: unknown) {
  const raw = String(text ?? "").trim();
  if (!raw) return { error: "A file or folder name must be provided" };
  if (raw.startsWith("/")) return { error: "The name cannot start with /" };
  const dir = raw.endsWith("/"), parts = raw.split("/").filter(Boolean);
  if (parts.some(p => p === "." || p === "..")) return { error: "The name cannot hold . or .. as a folder" };
  if (parts.some(p => p !== p.trim())) return { error: "A name in the path starts or ends with a space" };
  return { rel: parts.join("/"), dir };
}

/** Runs one of the scripts above; `target` is the path an EXISTS answer is about. */
async function run(script: string, args: string[], on: string | null, what: string, target: string): Promise<void> {
  const r = await exec("sh", ["-c", script, "herdr-explorer", ...args], { on });
  if (r.code === EXISTS) throw new Error(`"${baseOf(target)}" already exists`);
  if (r.code === MISSING) throw new Error(`"${baseOf(args[0])}" no longer exists`);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Cannot ${what} ${args[0]}`);
}

/** Makes an empty file, or a folder when `dir`, at `path`, with any missing folders above it. */
export function createEntry(path: string, dir: boolean, on: string | null) {
  return run(CREATE, [path, dir ? "d" : "f"], on, "create", path);
}

/** Renames (or moves) `from` to `to`, making missing folders above `to`; never replaces anything. */
export function renameEntry(from: string, to: string, on: string | null) {
  return run(RENAME, [from, to], on, "rename", to);
}

/** Per machine ("" for this one): its probe, so TRASH runs once. */
const tools = new Map<string, Promise<string>>();

/** How `on` deletes: a trash program ("/usr/bin/trash", "trash", "gio", "trash-put"), or "rm". */
export function trashTool(on: string | null): Promise<string> {
  const key = on ?? "";
  let tool = tools.get(key);
  if (!tool) {
    tool = exec("sh", ["-c", TRASH], { on }).then(r => (r.code === 0 && r.stdout.trim()) || "rm");
    tools.set(key, tool);
    tool.catch(() => tools.delete(key));  // an unreachable machine is asked again next time
  }
  return tool;
}

/** Moves `path` to the Trash with `tool` (from trashTool), or removes it for good with "rm". */
export async function deleteEntry(path: string, tool: string, on: string | null): Promise<void> {
  if (!path.startsWith("/") || /^\/+$/.test(path)) throw new Error(`Refusing to delete ${path}`);
  const [command, argv]: [string, string[]] = tool === "rm" ? ["rm", ["-rf", "--", path]]
    : tool === "gio" ? ["gio", ["trash", "--", path]] : [tool, [path]];
  const r = await exec(command, argv, { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Cannot delete ${path}`);
}
