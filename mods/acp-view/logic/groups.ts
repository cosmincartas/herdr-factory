// Turns transcript items into the rows the view draws: two or more reads and
// searches in a row become one "group" row; everything else is a row of its own.
// Also the short texts on tool cards and turn footers.

import type { Item, ToolItem } from "./transcript.ts";
import type { ToolContent, TurnEnd } from "../../../shared/acp/contract.ts";

/** Reads and searches in a row, drawn as one line. */
export type Group = { kind: "group"; uid: string; items: ToolItem[] };
/** A row of the view: an item, or a group of them. */
export type Row = Item | Group;

const GROUPED = new Set<string | undefined>(["read", "search"]);

// A failed call stays a card of its own, so its ✕ isn't folded away.
const groupable = (it: Item): it is ToolItem => it.kind === "tool" && GROUPED.has(it.toolKind) && it.status !== "failed" && !it.children?.length;

export function rows(items: Item[]) {
  const out: Row[] = [];
  let run: ToolItem[] = [];
  const flush = () => {
    if (run.length > 1) out.push({ kind: "group", uid: `g${run[0].uid}`, items: run });
    else out.push(...run);
    run = [];
  };
  for (const it of items) {
    if (groupable(it)) run.push(it);
    else { flush(); out.push(it); }
  }
  flush();
  return out;
}

// What Claude did, as opposed to what it said.
const ACTIVITY = new Set(["tool", "group", "thought"]);

// The space above a row: steps in a run sit together, text gets room on both
// sides, and a new message from the person starts a new part. `isOpen` tells
// which steps are open cards; those need some room too.
export function gapBefore(prev: Row | null | undefined, it: Row, isOpen: (it: Row) => boolean = () => false) {
  if (!prev) return 0;
  if (it.kind === "user") return 28;
  if (it.kind === "turn") return 10;
  if (ACTIVITY.has(prev.kind) && ACTIVITY.has(it.kind)) return isOpen(prev) || isOpen(it) ? 10 : 4;
  return 16;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// "Read 6 files, 3 searches". The same file read twice counts once.
export function groupTitle(items: ToolItem[]) {
  const reads = items.filter((it) => it.toolKind === "read");
  const files = new Set(reads.map((it) => it.locations?.[0]?.path ?? it.rawInput?.file_path ?? it.toolCallId));
  const searches = items.length - reads.length;
  const parts = [];
  if (files.size) parts.push(`Read ${plural(files.size, "file", "files")}`);
  if (searches) parts.push(plural(searches, "search", "searches"));
  return parts.join(", ");
}

export const running = (it: ToolItem) => it.status === "pending" || it.status === "in_progress";

// Lines added and removed by a tool call's diffs, or null without any count.
export function diffStat(it: ToolItem) {
  // Takes the content for a list, which the agent need not send (a string would throw here).
  const diffs = ((it.content ?? []) as ToolContent[]).filter((c): c is Extract<ToolContent, { type: "diff" }> => c.type === "diff" && c.added !== undefined);
  if (!diffs.length) return null;
  return diffs.reduce((s, c) => ({ added: s.added + c.added, removed: s.removed + c.removed }), { added: 0, removed: 0 });
}

// 48 s, 1m 24s, 1h 03m
export function duration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s < 1 ? "<1s" : `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, "0")}m`;
}

// What went in (cached or not) and what came out, or null when nothing did.
export function turnTokens(u: TurnEnd["usage"] | undefined) {
  if (!u) return null;
  const read = u.cachedReadTokens ?? 0;
  const input = (u.inputTokens ?? 0) + read + (u.cachedWriteTokens ?? 0);
  const output = u.outputTokens ?? 0;
  if (!input && !output) return null;
  return { input, output, cached: input ? Math.round((read / input) * 100) : 0 };
}
