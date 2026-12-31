// Find files and content search (ripgrep), modelled on Orca's: rg --files / rg --json, hidden files
// in, .git out, .gitignore respected. logic/search.ts matches and parses what these print.
import { exec } from "herdr";
import { MAX_FILES, MAX_MATCHES, parseMatches } from "../logic/search.ts";
import type { SearchResults } from "../logic/search.ts";

/** `include` and `exclude`: comma-separated globs. */
type SearchOptions = { caseSensitive: boolean; wholeWord: boolean; regex: boolean; include?: string; exclude?: string };

/** What the file list may print, so a huge tree stops early (MAX_FILES paths of 256 bytes). */
const MAX_FILES_BYTES = MAX_FILES * 256;

/** Every file under `root` (relative paths), .gitignore respected, hidden files included. */
export async function listFiles(root: string, on: string | null): Promise<string[]> {
  const rg = 'rg --files --no-config --null --hidden --glob "!.git" . 2>/dev/null';
  const find = 'find . -name .git -prune -o -type f -print0 2>/dev/null';
  // Bounded in bytes, not paths: `head -z` is GNU-only (macOS's head has no -z), `head -c` is
  // everywhere. The path count is capped below.
  const r = await exec("sh", ["-c", `{ if command -v rg >/dev/null 2>&1; then ${rg}; else ${find}; fi; } | head -c ${MAX_FILES_BYTES}`],
    { cwd: root, on, timeout: 15000 });
  // Every path ends with NUL: the last field is empty, or a path head -c cut short. Drop it.
  return r.stdout.split("\0").slice(0, -1).filter(Boolean).slice(0, MAX_FILES)
    .map(p => (p.startsWith("./") ? p.slice(2) : p));
}

// "*.ts, src/**" -> ["*.ts", "src/**"]
const globs = (text: string | undefined) => (text ?? "").split(",").map(s => s.trim()).filter(Boolean);

/**
 * Searches file contents under `root`.
 * opts: { caseSensitive, wholeWord, regex, include, exclude }.
 * Resolves with { files: [{ path, matches: [{ line, col, text, ranges: [[start, end]] }] }], total, truncated }.
 */
export async function searchContent(root: string, on: string | null, query: string, opts: SearchOptions): Promise<SearchResults> {
  // rg 15's --json ignores --max-columns, so a long line arrives whole; parseMatches windows it.
  const args = ["--no-config", "--json", "--hidden", "--glob", "!.git", "--max-filesize", "5M",
    "--max-count", "200"];
  if (!opts.caseSensitive) args.push("--ignore-case");
  if (opts.wholeWord) args.push("--word-regexp");
  if (!opts.regex) args.push("--fixed-strings");
  for (const g of globs(opts.include)) args.push("--glob", g);
  for (const g of globs(opts.exclude)) args.push("--glob", `!${g}`);
  args.push("--", query, ".");
  // head bounds the output (rg stops on the closed pipe); 3 lines per match covers begin/end records.
  const r = await exec("sh", ["-c", `rg "$@" | head -n ${MAX_MATCHES * 3}`, "rg", ...args], { cwd: root, on, timeout: 15000 });
  const result = parseMatches(r.stdout);
  if (!result.total && r.stderr.trim()) throw new Error(r.stderr.trim().split("\n").pop());
  return result;
}
