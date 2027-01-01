// What mods/agent-usage/helper/usage.ts writes to usage.json and the view reads.

export type UsageWindow = {
  key: string; label: string; usedPct: number | null; resetsAt: number | null;
  detail?: string | null; windowMinutes?: number | null;
};
export type Provider = {
  id: "claude" | "codex" | "copilot"; name: string; fetched: number; windows: UsageWindow[];
  plan?: string | null; note?: string | null; source?: "live" | "session"; sourceAt?: number | null;
  warning?: string; error?: string; limitReached?: boolean;
};
export type Usage = { generated: number; providers: Provider[] };
