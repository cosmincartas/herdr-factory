// A template file: `key: value` lines between --- fences, then the instructions.
// herdr-core takes each value as written (no YAML quoting) and the name from the
// file's name.

import { oneLine } from "../../../shared/ui/text.ts";
import { HARNESSES } from "./command.ts";

// { head: lines, gap: blank lines before the instructions, body }, or null.
export function parseTemplate(text: string) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  const gap = rest.match(/^(?:[ \t]*\r?\n)*/)![0];
  return { head: m[1].split(/\r?\n/), gap, body: rest.slice(gap.length) };
}

// The file with these keys set and, when given, this body; other lines stay.
export function writeTemplate(text: string | null | undefined, keys: Record<string, string>, body?: string) {
  const t = (text && parseTemplate(text)) || { head: [], gap: "\n", body: "" };
  const head = [...t.head];
  for (const [key, value] of Object.entries(keys)) {
    const line = key + ": " + oneLine(value);
    const at = head.findIndex((l) => l.slice(0, l.indexOf(":")).trim() === key);
    if (at >= 0) head[at] = line;
    else head.push(line);
  }
  const end = body === undefined ? t.body : body.trim() ? body.replace(/\s*$/, "\n") : "";
  return "---\n" + head.join("\n") + "\n---\n" + (end ? (t.gap || "\n") + end : "");
}

export function nameError(name: string, taken: string[]) {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) return "Name: 1-32 of a-z, 0-9, - and _, starting with a letter or digit.";
  if (HARNESSES[name]) return `"${name}" would hide the ${name} program from hc run.`;
  return taken.includes(name) ? `There is already a subagent called "${name}".` : null;
}
