// What mods/agent-observatory/helper/snapshot.ts writes to summary.json and the view reads. Times and durations are in ms.

/** Where a stretch of a turn went: the model, tools, or waiting on you. */
export type Kind = "m" | "t" | "w";
/** `detail` is a list for a stalled call whose command was given as one. */
export type Alert = { level: "critical" | "serious" | "warning" | "info"; title: string; what: string; detail: string | string[] };
type Stats = {
  wall: number; active: number; model: number; tool: number; wait: number; idle: number; calls: number; nested: number; errors: number;
  out: number; inp: number; cache: number; cost?: number | null;
};
type Turn = { prompt: string; start: number; dur: number; tools: number; m: number; t: number; w: number; errors: number };
/** A tool's calls: `total` and `max` are of the timed ones. */
export type ToolRow = [name: string, n: number, total: number, err: number, max: number | null];
export type Segment = [start: number, end: number, kind: Kind];
export type Session = {
  id: string; harness: string; file: string; terminal: string | null; link: string | null;
  cwd?: string | null; toplevel: string | null; worktree: string; group: string; branch?: string | null; model: string;
  start: number; end: number; prompts: number; title: string;
  st: Stats; segs: Segment[]; turns: Turn[]; byTool: ToolRow[]; cmds: [cmd: string, n: number][];
  slow: [dur: number, name: string, text: string][]; alerts: Alert[];
  skills: string[]; lifecycle: string[]; writes: string[]; hcOps: number;
};
type TreeRow = {
  t: string; depth: number; key: string | null; label: string; link: string | null;
  c: number | null; f: number | null; state: string; where: string;
};
export type Tree = { root: string; title: string; c: number | null; rows: TreeRow[] };
export type Stage = { stage: string; exists: boolean; mtime: number | null; sessions: string[]; active: number; state: "done" | "missing" | "todo" };
export type Subject = { subject: string; worktree: string; branch: string | null; branchMatches: boolean; stages: Stage[]; latest: number };
export type Summary = { generated: number; days: number; sessions: Session[]; trees: Tree[]; lifecycle: Subject[]; errors: string[] };
