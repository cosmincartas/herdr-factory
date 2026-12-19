// node --test mods/agent-usage/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClaude, parseCodex, parseCodexSession, parseCopilot, toMs, windowLabel } from "../helper/usage.mjs";

test("toMs reads ISO, dates, unix seconds and ms", () => {
  assert.equal(toMs("2026-12-11T18:00:00Z"), Date.UTC(2026, 11, 11, 18));
  assert.equal(toMs("2027-01-01"), Date.UTC(2027, 0, 1));
  assert.equal(toMs(1797013208), 1797013208000);
  assert.equal(toMs(1797013208000), 1797013208000);
  assert.equal(toMs(null), null);
  assert.equal(toMs("nope"), null);
});

test("windowLabel", () => {
  assert.equal(windowLabel(300), "5-hour session");
  assert.equal(windowLabel(10080), "Weekly");
  assert.equal(windowLabel(43200), "Monthly");
  assert.equal(windowLabel(120), "2-hour");
});

test("parseClaude: windows, skips nulls, extra usage in cents", () => {
  const r = parseClaude({
    five_hour: { utilization: 23, resets_at: "2026-12-11T18:00:00.000Z" },
    seven_day: { utilization: 61.5, resets_at: "2026-12-15T09:00:00Z" },
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 4, resets_at: null },
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, utilization: 25 },
  });
  assert.deepEqual(r.windows.map((w) => [w.key, w.usedPct]), [["five_hour", 23], ["seven_day", 61.5], ["seven_day_sonnet", 4], ["extra_usage", 25]]);
  assert.equal(r.windows[0].resetsAt, Date.UTC(2026, 11, 11, 18));
  assert.equal(r.windows[3].detail, "$12.50 of $50.00");
  assert.deepEqual(parseClaude({ extra_usage: { is_enabled: false } }).windows, []);
});

test("parseClaude: Fable and other per-model windows", () => {
  const r = parseClaude({
    seven_day_haiku: { utilization: 2, resets_at: null },
    seven_day_sonnet: { utilization: 4, resets_at: null },
    seven_day_fable: { utilization: 37, resets_at: "2026-12-15T09:00:00Z" },
    seven_day: { utilization: 61.5, resets_at: "2026-12-15T09:00:00Z" },
    seven_day_oauth_apps: { utilization: 9, resets_at: null },
    five_hour_fable: { utilization: 12, resets_at: null },
  });
  assert.deepEqual(r.windows.map((w) => w.label), ["Weekly · all models", "Weekly · Fable", "Weekly · Sonnet", "5-hour · Fable", "Weekly · Haiku"]);
  assert.equal(r.windows[1].usedPct, 37);
});

test("parseCodex: wham/usage shape", () => {
  const r = parseCodex({
    plan_type: "plus",
    rate_limit: {
      allowed: true, limit_reached: false,
      primary_window: { used_percent: 11, limit_window_seconds: 18000, reset_after_seconds: 100, reset_at: 1797013208 },
      secondary_window: { used_percent: 14, limit_window_seconds: 604800, reset_at: 1797272671 },
    },
    credits: { has_credits: false, unlimited: false, balance: null },
  });
  assert.equal(r.plan, "plus");
  assert.deepEqual(r.windows.map((w) => [w.label, w.usedPct, w.resetsAt]), [["5-hour session", 11, 1797013208000], ["Weekly", 14, 1797272671000]]);
  assert.equal(r.note, null);
});

test("parseCodexSession: session-file rate_limits", () => {
  const r = parseCodexSession({
    limit_id: "codex",
    primary: { used_percent: 11.0, window_minutes: 300, resets_at: 1797013208 },
    secondary: { used_percent: 14.0, window_minutes: 10080, resets_at: 1797272671 },
    credits: { has_credits: true, unlimited: false, balance: "3.5" },
  });
  assert.deepEqual(r.windows.map((w) => [w.label, w.usedPct]), [["5-hour session", 11], ["Weekly", 14]]);
  assert.equal(r.note, "Credits: 3.50");
});

test("parseCopilot: paid plan snapshots", () => {
  const r = parseCopilot({
    copilot_plan: "individual",
    quota_reset_date: "2027-01-01",
    quota_snapshots: {
      chat: { unlimited: true },
      completions: { unlimited: true },
      premium_interactions: { entitlement: 300, remaining: 225, percent_remaining: 75, unlimited: false, overage_count: 0 },
    },
  });
  assert.equal(r.plan, "individual");
  assert.deepEqual(r.windows.map((w) => [w.label, w.usedPct, w.detail]), [["Premium requests", 25, "75 of 300 used"]]);
  assert.equal(r.windows[0].resetsAt, Date.UTC(2027, 0, 1));
  assert.equal(r.note, "Chat: unlimited · Code completions: unlimited");
});

test("parseCopilot: free plan quotas", () => {
  const r = parseCopilot({
    access_type_sku: "free_limited_copilot",
    limited_user_reset_date: "2027-01-05",
    limited_user_quotas: { chat: 40, completions: 1500 },
    monthly_quotas: { chat: 50, completions: 2000 },
  });
  assert.deepEqual(r.windows.map((w) => [w.key, w.usedPct, w.detail]), [["chat", 20, "10 of 50 used"], ["completions", 25, "500 of 2000 used"]]);
});
