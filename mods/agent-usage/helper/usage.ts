#!/usr/bin/env node
// Agent Usage helper: fetches plan limits for Claude, Codex and Copilot and
// writes ~/.local/state/herdr-usage/usage.json (no dependencies, Node 18+).
//
//   Claude  GET api.anthropic.com/api/oauth/usage with Claude Code's OAuth login
//           (~/.claude/.credentials.json, or the macOS Keychain).
//   Codex   GET chatgpt.com/backend-api/wham/usage with Codex's login (~/.codex/auth.json);
//           falls back to the rate_limits of the newest Codex session file.
//   Copilot GET api.github.com/copilot_internal/user with a GitHub token
//           (COPILOT_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN or `gh auth token`).
//
// Tokens are only sent to their own provider and never written out.
// Usage: node usage.mjs [--out <file>] [--print] [--only claude,codex,copilot]

import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, readFile, readdir, rename, writeFile, open } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider, Usage, UsageWindow } from "../../../shared/usage/contract.ts";

const HOME = homedir();
const TIMEOUT = 15000;

// ---------- what the providers answer ----------

// Only what is read here. A number can arrive as a string, so it stays unknown until num() has looked at it.
type Time = string | number | null;
type ClaudeLimit = { utilization?: unknown; resets_at?: Time; is_enabled?: boolean; used_credits?: unknown; monthly_limit?: unknown };
type ClaudeUsage = Record<string, ClaudeLimit | null | undefined>;
type ClaudeLogin = { accessToken?: string; subscriptionType?: string | null; expiresAt?: number };
type CodexWindow = {
  used_percent?: unknown; limit_window_seconds?: unknown; window_minutes?: unknown;
  reset_at?: Time; resets_at?: Time; reset_after_seconds?: unknown;
};
type CodexCredits = { unlimited?: boolean; has_credits?: boolean; balance?: unknown };
type CodexLimits = {
  primary_window?: CodexWindow | null; primary?: CodexWindow | null;
  secondary_window?: CodexWindow | null; secondary?: CodexWindow | null;
  limit_reached?: boolean; plan_type?: string | null; credits?: CodexCredits | null;
};
type CodexUsage = { rate_limit?: CodexLimits | null; rate_limits?: CodexLimits | null; plan_type?: string | null; credits?: CodexCredits | null };
type CodexAuth = { tokens?: { access_token?: string; account_id?: string }; OPENAI_API_KEY?: string | null };
type CodexSessionLine = { payload?: { rate_limits?: CodexLimits | null }; rate_limits?: CodexLimits | null; timestamp?: Time };
type CopilotQuota = { unlimited?: boolean; entitlement?: unknown; remaining?: unknown; percent_remaining?: unknown; overage_count?: unknown };
type CopilotUsage = {
  quota_snapshots?: Record<string, CopilotQuota | undefined> | null;
  quota_reset_date_utc?: Time; quota_reset_date?: Time; limited_user_reset_date?: Time;
  limited_user_quotas?: Record<string, unknown>; monthly_quotas?: Record<string, unknown>;
  copilot_plan?: string | null; access_type_sku?: string | null;
};
/** What a provider found: collect adds who and when. */
type Found = Partial<Omit<Provider, "id" | "name" | "fetched">>;
/** Whatever was thrown, as far as it is looked at. */
type Thrown = { name?: string; message?: string; status?: number };

// ---------- small helpers ----------

const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && isFinite(+v) ? +v : null);
const clampPct = (v: number | null) => (v == null ? null : Math.max(0, Math.min(100, v)));

/** A reset time as ms since epoch, from an ISO string, unix seconds or unix ms. */
export function toMs(v: Time | undefined): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (/^\d+$/.test(String(v))) return toMs(Number(v));
  const t = Date.parse(String(v).length === 10 ? v + "T00:00:00Z" : v);
  return isNaN(t) ? null : t;
}

/** "5-hour", "Weekly", "Monthly" or "<n>-minute" for a window length in minutes. */
export function windowLabel(minutes: number | null | undefined) {
  if (minutes == null) return "Window";
  if (minutes === 300) return "5-hour session";
  if (minutes === 10080) return "Weekly";
  if (minutes >= 40000 && minutes <= 46000) return "Monthly";
  if (minutes % 1440 === 0) return minutes / 1440 + "-day";
  if (minutes % 60 === 0) return minutes / 60 + "-hour";
  return minutes + "-minute";
}

function run(cmd: string, args: string[], { timeout = 10000, env }: { timeout?: number; env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(cmd, args, { timeout, env: env ?? process.env, maxBuffer: 1 << 20 }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? err?.message ?? "") }));
  });
}

class HttpError extends Error {
  declare status: number;
  constructor(status: number, body: string) { super("HTTP " + status + (body ? ": " + body.slice(0, 160).replace(/\s+/g, " ") : "")); this.status = status; }
}

async function getJson<T>(url: string, headers: Record<string, string>): Promise<T> {
  const r = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT) });
  const text = await r.text();
  if (!r.ok) throw new HttpError(r.status, text);
  try { return JSON.parse(text); } catch { throw new Error("not JSON: " + text.slice(0, 120)); }
}

const msg = (e: Thrown) => (e?.name === "TimeoutError" ? "timed out after " + TIMEOUT / 1000 + " s" : e?.message || String(e));

// ---------- parsers (pure; tested in test/usage.test.mjs) ----------

const CLAUDE_WINDOWS: [string, string][] = [
  ["five_hour", "5-hour session"],
  ["seven_day", "Weekly · all models"],
  ["seven_day_fable", "Weekly · Fable"],
  ["seven_day_opus", "Weekly · Opus"],
  ["seven_day_sonnet", "Weekly · Sonnet"],
];
// Not model limits: usage by third-party OAuth apps.
const CLAUDE_SKIP = new Set(["seven_day_oauth_apps", "extra_usage"]);

/** "seven_day_fable" → "Weekly · Fable", "five_hour_opus" → "5-hour · Opus". */
function claudeLabel(key: string) {
  const m = /^(five_hour|seven_day)_(.+)$/.exec(key);
  if (!m) return null;
  const model = m[2].split("_").map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(" ");
  return (m[1] === "five_hour" ? "5-hour" : "Weekly") + " · " + model;
}

/** /api/oauth/usage → windows. utilization is a percentage (0–100).
 *  Known windows come first in a fixed order; any other per-model window the
 *  API adds (seven_day_<model>, five_hour_<model>) is shown after them. */
export function parseClaude(json: ClaudeUsage | null | undefined) {
  const windows: UsageWindow[] = [];
  const known = new Set(CLAUDE_WINDOWS.map(([k]) => k));
  const extra = Object.keys(json ?? {}).filter((k) => !known.has(k) && !CLAUDE_SKIP.has(k) && claudeLabel(k)).sort();
  for (const [key, label] of [...CLAUDE_WINDOWS, ...extra.map((k): [string, string] => [k, claudeLabel(k)!])]) {
    const w = json?.[key];
    const used = clampPct(num(w?.utilization));
    if (used == null) continue;
    windows.push({ key, label, usedPct: used, resetsAt: toMs(w!.resets_at) });
  }
  const x = json?.extra_usage;
  if (x?.is_enabled) {
    const usedC = num(x.used_credits), limC = num(x.monthly_limit);
    const used = clampPct(num(x.utilization) ?? (usedC != null && limC ? (100 * usedC) / limC : null));
    windows.push({
      key: "extra_usage", label: "Extra usage · monthly", usedPct: used, resetsAt: null,
      // Claude reports credits in cents.
      detail: usedC != null && limC != null ? "$" + (usedC / 100).toFixed(2) + " of $" + (limC / 100).toFixed(2) : null,
    });
  }
  return { windows };
}

function codexWindow(w: CodexWindow | null | undefined, key: string): UsageWindow | null {
  if (!w) return null;
  const used = clampPct(num(w.used_percent));
  if (used == null) return null;
  const secs = num(w.limit_window_seconds);
  const minutes = num(w.window_minutes) ?? (secs != null ? Math.round(secs / 60) : null);
  const resetsAt = toMs(w.reset_at ?? w.resets_at) ?? (num(w.reset_after_seconds) != null ? Date.now() + num(w.reset_after_seconds)! * 1000 : null);
  return { key, label: windowLabel(minutes), usedPct: used, resetsAt, windowMinutes: minutes };
}

function codexCredits(c: CodexCredits | null | undefined) {
  if (!c || c.unlimited || !c.has_credits) return c?.unlimited ? "Unlimited credits" : null;
  const b = num(c.balance);
  return b != null ? "Credits: " + b.toFixed(2) : null;
}

/** chatgpt.com/backend-api/wham/usage → windows. */
export function parseCodex(json: CodexUsage | null | undefined) {
  const rl: CodexLimits = json?.rate_limit ?? json?.rate_limits ?? {};
  const windows = [codexWindow(rl.primary_window ?? rl.primary, "primary"), codexWindow(rl.secondary_window ?? rl.secondary, "secondary")].filter((w): w is UsageWindow => !!w);
  return { windows, plan: json?.plan_type ?? null, note: codexCredits(json?.credits), limitReached: !!rl.limit_reached };
}

/** The rate_limits object Codex writes into its session files (token_count events). */
export function parseCodexSession(rl: CodexLimits | null | undefined) {
  const windows = [codexWindow(rl?.primary, "primary"), codexWindow(rl?.secondary, "secondary")].filter((w): w is UsageWindow => !!w);
  return { windows, plan: rl?.plan_type ?? null, note: codexCredits(rl?.credits) };
}

const COPILOT_QUOTAS: [string, string][] = [["premium_interactions", "Premium requests"], ["chat", "Chat"], ["completions", "Code completions"]];

/** api.github.com/copilot_internal/user → windows. Paid plans: quota_snapshots; Free: limited_user_quotas + monthly_quotas. */
export function parseCopilot(json: CopilotUsage | null | undefined) {
  const windows: UsageWindow[] = [];
  const notes: string[] = [];
  const snaps = json?.quota_snapshots;
  const reset = toMs(json?.quota_reset_date_utc ?? json?.quota_reset_date ?? json?.limited_user_reset_date);
  if (snaps) {
    for (const [key, label] of COPILOT_QUOTAS) {
      const q = snaps[key];
      if (!q) continue;
      if (q.unlimited) { notes.push(label + ": unlimited"); continue; }
      const ent = num(q.entitlement), rem = num(q.remaining);
      const pr = num(q.percent_remaining);
      const used = clampPct(pr != null ? 100 - pr : ent ? (100 * (ent - (rem ?? 0))) / ent : null);
      if (used == null) continue;
      let detail = ent != null && rem != null ? Math.max(0, Math.round(ent - rem)) + " of " + Math.round(ent) + " used" : null;
      if (num(q.overage_count)) detail = (detail ? detail + " · " : "") + num(q.overage_count) + " over";
      windows.push({ key, label, usedPct: used, resetsAt: reset, detail });
    }
  } else if (json?.limited_user_quotas && json?.monthly_quotas) {
    for (const [key, label] of COPILOT_QUOTAS.slice(1)) {
      const total = num(json.monthly_quotas[key]), rem = num(json.limited_user_quotas[key]);
      if (!total || rem == null) continue;
      windows.push({ key, label, usedPct: clampPct((100 * (total - rem)) / total), resetsAt: reset, detail: Math.round(total - rem) + " of " + total + " used" });
    }
  }
  return { windows, plan: json?.copilot_plan ?? json?.access_type_sku ?? null, note: notes.join(" · ") || null };
}

// ---------- providers ----------

async function claudeCredentials(): Promise<ClaudeLogin | null> {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude");
  let raw = await readFile(join(dir, ".credentials.json"), "utf8").catch(() => null);
  if (!raw && platform() === "darwin") {
    const r = await run("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"]);
    if (r.code === 0) raw = r.stdout.trim();
  }
  if (!raw) return null;
  try { return JSON.parse(raw).claudeAiOauth ?? null; } catch { return null; }
}

async function claude(): Promise<Found> {
  const c = await claudeCredentials();
  if (!c?.accessToken) return { error: "Not logged in: run claude and /login with a Claude subscription." };
  const plan = c.subscriptionType ?? null;
  if (num(c.expiresAt) && c.expiresAt! < Date.now()) return { plan, error: "Login expired: start Claude Code once to refresh it." };
  try {
    const json = await getJson<ClaudeUsage>("https://api.anthropic.com/api/oauth/usage", {
      Authorization: "Bearer " + c.accessToken,
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": "herdr-agent-usage",
    });
    return { plan, source: "live", ...parseClaude(json) };
  } catch (cause) {
    const e = cause as Thrown; // fetch, getJson and the parser throw errors
    if (e.status === 401 || e.status === 403) return { plan, error: "Login rejected (" + e.status + "): start Claude Code once to refresh it." };
    return { plan, error: msg(e) };
  }
}

/** The newest rate_limits in the newest Codex session files (reads the last 4 MiB of each). */
export async function codexFromSessions(codexHome: string) {
  const root = join(codexHome, "sessions");
  const desc = async (d: string) => (await readdir(d).catch(() => [])).sort().reverse();
  let looked = 0;
  for (const y of await desc(root)) for (const m of await desc(join(root, y))) for (const d of await desc(join(root, y, m))) {
    for (const f of (await desc(join(root, y, m, d))).filter((f) => f.endsWith(".jsonl"))) {
      if (++looked > 12) return null;
      const path = join(root, y, m, d, f);
      const fh = await open(path, "r").catch(() => null);
      if (!fh) continue;
      try {
        const { size } = await fh.stat();
        const len = Math.min(size, 4 << 20);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, size - len);
        const lines = buf.toString("utf8").split("\n");
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes('"rate_limits"')) continue;
          let o: CodexSessionLine | null | undefined; try { o = JSON.parse(lines[i]); } catch { continue; }
          const rl = o?.payload?.rate_limits ?? o?.rate_limits;
          if (rl?.primary || rl?.secondary) return { rl, at: toMs(o!.timestamp) };
        }
      } finally { await fh.close(); }
    }
  }
  return null;
}

async function codex(): Promise<Found> {
  const codexHome = process.env.CODEX_HOME || join(HOME, ".codex");
  let auth: CodexAuth | null = null;
  try { auth = JSON.parse(await readFile(join(codexHome, "auth.json"), "utf8")); } catch {}
  const tok = auth?.tokens;
  let liveError = null;
  if (tok?.access_token) {
    try {
      const headers: Record<string, string> = { Authorization: "Bearer " + tok.access_token, "User-Agent": "herdr-agent-usage" };
      if (tok.account_id) headers["ChatGPT-Account-Id"] = tok.account_id;
      const json = await getJson<CodexUsage>("https://chatgpt.com/backend-api/wham/usage", headers);
      const r = parseCodex(json);
      if (r.windows.length) return { source: "live", ...r };
      liveError = "no limits in the response";
    } catch (cause) {
      const e = cause as Thrown;
      liveError = e.status === 401 || e.status === 403 ? "login rejected (" + e.status + "), start Codex once to refresh it" : msg(e);
    }
  } else liveError = auth?.OPENAI_API_KEY ? "Codex uses an API key (no plan limits)" : "not logged in with ChatGPT";
  const s = await codexFromSessions(codexHome);
  if (s) return { source: "session", sourceAt: s.at, ...parseCodexSession(s.rl), warning: "Live check failed (" + liveError + "); showing the newest Codex session." };
  return { error: liveError.charAt(0).toUpperCase() + liveError.slice(1) + "." };
}

/** gh may not be on Herdr's PATH (mise, Homebrew): ask a login shell once. */
async function ghToken() {
  for (const k of ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"]) if (process.env[k]) return process.env[k];
  const tryGh = async (gh: string) => { const r = await run(gh, ["auth", "token", "--hostname", "github.com"]); return r.code === 0 ? r.stdout.trim() : null; };
  let t = await tryGh("gh");
  if (t) return t;
  for (const sh of ["/bin/zsh", "/bin/bash"]) {
    const r = await run(sh, ["-lic", "command -v gh"], { timeout: 15000 });
    const p = r.stdout.trim().split("\n").pop();
    if (r.code === 0 && p?.startsWith("/")) { t = await tryGh(p); if (t) return t; }
  }
  return null;
}

async function copilot(): Promise<Found> {
  const token = await ghToken();
  if (!token) return { error: "No GitHub token: run gh auth login (or set COPILOT_GITHUB_TOKEN)." };
  try {
    const json = await getJson<CopilotUsage>("https://api.github.com/copilot_internal/user", {
      Authorization: "token " + token,
      "User-Agent": "herdr-agent-usage",
      "Editor-Version": "vscode/1.100.0",
      "X-GitHub-Api-Version": "2025-04-01",
    });
    const r = parseCopilot(json);
    if (!r.windows.length && !r.note) return { plan: r.plan, error: "No Copilot quotas in the response." };
    return { source: "live", ...r };
  } catch (cause) {
    const e = cause as Thrown;
    if (e.status === 401) return { error: "GitHub token rejected: run gh auth login." };
    if (e.status === 403 || e.status === 404) return { error: "This GitHub account has no Copilot access (" + e.status + ")." };
    return { error: msg(e) };
  }
}

export const PROVIDERS: [Provider["id"], string, () => Promise<Found>][] = [
  ["claude", "Claude", claude],
  ["codex", "Codex", codex],
  ["copilot", "Copilot", copilot],
];

export async function collect(only?: string[] | null): Promise<Usage> {
  const list = PROVIDERS.filter(([id]) => !only || only.includes(id));
  const results = await Promise.all(list.map(async ([id, name, fn]) => {
    const fetched = Date.now();
    try { return { id, name, fetched, windows: [], ...(await fn()) }; }
    catch (e) { return { id, name, fetched, windows: [], error: msg(e as Thrown) }; }
  }));
  return { generated: Date.now(), providers: results };
}

// ---------- CLI ----------

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const out = arg("--out") ?? join(HOME, ".local/state/herdr-usage/usage.json");
  const only = arg("--only")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;
  const data = await collect(only);
  const text = JSON.stringify(data, null, 2);
  if (argv.includes("--print")) { process.stdout.write(text + "\n"); return; }
  await mkdir(dirname(out), { recursive: true });
  const tmp = out + ".tmp-" + process.pid;
  await writeFile(tmp, text);
  await rename(tmp, out); // the view watches the folder: never let it see half a file
}

// Run only as a script, not when the tests import it. Compare real paths: install.sh
// links the mod into ~/.config/herdr-app, so argv[1] is the link while
// import.meta.url is already resolved to the repo.
const isMain = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) {
  main().catch((e) => { process.stderr.write(msg(e as Thrown) + "\n"); process.exit(1); });
}
