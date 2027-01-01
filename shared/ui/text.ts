// Text, paths and numbers as the mods write them. Pure, no Herdr and no Node: logic/ imports it too.

/** How long ago `at` was. `dateAfter`: an age in ms from which the day itself is said (in UTC) instead. */
export function ago(at: number, { now = Date.now(), dateAfter = Infinity }: { now?: number; dateAfter?: number } = {}): string {
  const s = (now - at) / 1000;
  if (s < 60) return "just now";
  if (now - at >= dateAfter) return new Date(at).toISOString().slice(0, 10);
  return s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago";
}

const two = (n: number) => String(n).padStart(2, "0");

/** A time something took: "<1s", "48s", "1m 05s", "1h 03m". `fine`: milliseconds and tenths under a minute, to compare latencies. */
export function elapsed(ms: number | null | undefined, { fine = false } = {}): string {
  if (ms === null || ms === undefined || !isFinite(ms)) return "–";
  if (fine && ms < 60e3) return ms < 1000 ? Math.round(ms) + "ms" : (ms / 1000).toFixed(1) + "s";
  const s = Math.round(ms / 1000);
  if (s < 60) return s < 1 ? "<1s" : s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m " + two(s % 60) + "s";
  return Math.floor(s / 3600) + "h " + two(Math.floor(s / 60) % 60) + "m";
}

/** A number of tokens: "2k", or with `exact` "1.5K". */
export function tokens(n: number | null | undefined, { exact = false } = {}): string {
  const v = n ?? 0;
  if (v >= 1e6) return (v / 1e6).toFixed(exact || v % 1e6 ? 1 : 0) + "M";
  if (v >= 1e3) return exact ? (v / 1e3).toFixed(1) + "K" : Math.round(v / 1e3) + "k";
  return String(v);
}

/** "1 file", "2 files". `shown`: the number as it is written, when not as it is. */
export const plural = (n: number, one: string, many = one + "s", shown: string | number = n): string => `${shown} ${n === 1 ? one : many}`;

/** What was thrown, as text: an Error's message, anything else written out. `named`: an Error with its name, as in "Error: boom". Never throws. */
export function messageOf(e: unknown, { named = false } = {}): string {
  try {
    const said = named ? e : (e as { message?: unknown } | null | undefined)?.message ?? e;
    if (said !== null && said !== undefined) {
      const text = String(said);
      if (text !== "undefined" && text !== "null") return text;
    }
  } catch {} // what can't be written as text, such as an object without a prototype
  return "failed";
}

/** What a command that failed said: stderr, else stdout, else `fallback`. `max`: how much of what it said. */
export function outputOf(result: { stdout?: unknown; stderr?: unknown } | null | undefined, { fallback = "", max }: { fallback?: string; max?: number } = {}): string {
  const said = String(result?.stderr ?? "").trim() || String(result?.stdout ?? "").trim();
  return said ? said.slice(0, max) : fallback;
}

/** `s` as one word of a shell command: a plain word as it is, any other in single quotes. */
export const quote = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replace(/'/g, () => "'\\''") + "'");

/** The last name of a path, which can be a Windows one or end in a slash. */
export const folderName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** What follows the last slash. */
export const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The folder that holds `path`: "/top.js" is in "/", and a bare name in "". */
export const dirOf = (path: string): string => {
  const at = path.lastIndexOf("/");
  return at > 0 ? path.slice(0, at) : at === 0 ? "/" : "";
};

/** `n` from 0 to `max`; 0 when `max` is under it, as for the last index of an empty list. */
export const clamp = (n: number, max: number): number => Math.max(0, Math.min(max, n));

/** Several lines, or runs of space, as one line. */
export const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The first line that says something. */
export const firstLine = (s: string | null | undefined): string => (s ?? "").trim().split("\n")[0]!;

/** Whether every word of `words` is somewhere in `text`, in any case. */
export function hasWords(text: string, words: string): boolean {
  const all = text.toLowerCase();
  return words.toLowerCase().split(/\s+/).every((word) => all.includes(word));
}

/** Only web addresses: an issue's text can name any other handler of the desktop. */
export const isWeb = (url: string | null | undefined): url is string => /^https?:\/\//i.test(url ?? "");
