// Agent Usage: plan limits for Claude, Codex and Copilot in a floating window
// (palette: "Agent Usage"). The view only draws; helper/usage.ts calls the
// providers and writes usage.json, which the view watches.

import { View, div } from "gpui-kit";
import type { AsyncContext, ClickEvent, Color, Context, FocusHandle, KeyEvent } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, home, nextCommand, props, theme, watchFolder } from "herdr";
import type { Provider, Usage, UsageWindow } from "../../shared/usage/contract.ts";

/** The colors of `theme()`, by name: Herdr's types say only that they are strings. */
type Theme = Record<string, Color>;

const STALE_MS = 5 * 60e3; // refresh on open, and while open, when the snapshot is older
const TICK_MS = 30e3; // redraw the countdowns
const OK = "#0aac23", WARN = "#fbb315", HIGH = "#f18a59", CRIT = "#dc3c3d";
const levelColor = (p: number) => (p >= 95 ? CRIT : p >= 80 ? HIGH : p >= 60 ? WARN : OK);
const stop = (_e: unknown, cx: Context) => cx.stop_propagation();

const ago = (t: number) => { const s = (Date.now() - t) / 1000; return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago"; };
const until = (t: number) => {
  const s = Math.max(0, (t - Date.now()) / 1000);
  if (s < 60) return "under a minute";
  if (s < 3600) return Math.round(s / 60) + " min";
  if (s < 86400) return Math.floor(s / 3600) + " h " + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + " min";
  return Math.floor(s / 86400) + " d " + Math.floor((s % 86400) / 3600) + " h";
};
const when = (t: number) => {
  const d = new Date(t), now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  if (t - Date.now() < 6 * 86400e3) return d.toLocaleDateString([], { weekday: "short" }) + " " + time;
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
};
const cap = (s: string) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : "");

export default class AgentUsage extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare data: Usage | null;
  declare loading: boolean;
  declare refreshing: boolean;
  declare error: string;
  declare dir: string;
  declare file: string;
  declare helper: string;
  declare focus: FocusHandle;
  declare node?: string;

  init(_props: unknown, cx: AsyncContext) {
    this.data = null;
    this.loading = true;
    this.refreshing = false;
    this.error = "";
    this.dir = home() + "/.local/state/herdr-usage";
    this.file = this.dir + "/usage.json";
    this.helper = appHome() + "/mods/agent-usage/helper/usage.mjs";
    this.focus = cx.focus_handle();
    if (checking()) { this.loading = false; return; }
    this.focus.focus();
    // "agent-usage.refresh", from keys.json or herdr-app do.
    cx.spawn(async (cx) => {
      for (;;) { if ((await nextCommand()) === "refresh") await this.refresh(cx); }
    });
    cx.spawn(async (cx) => {
      await this.load();
      cx.notify();
      if (this.stale()) await this.refresh(cx);
      await exec("mkdir", ["-p", this.dir]);
      for (;;) {
        const changed = await watchFolder(this.dir);
        if (!changed.length) continue;
        await this.load();
        cx.notify();
      }
    });
    cx.timer.every(TICK_MS, (cx) => {
      if (this.stale() && !this.refreshing) cx.spawn(async (cx) => this.refresh(cx));
      cx.notify();
    });
  }

  stale() { return !this.data || Date.now() - this.data.generated > STALE_MS; }

  async load() {
    const r = await exec("cat", [this.file]).catch((): null => null);
    if (r?.code === 0 && r.stdout) {
      try { this.data = JSON.parse(r.stdout); }
      catch (e) { this.error = "Couldn't read " + this.file + ": " + (e as Error).message; } // JSON.parse throws errors
    }
    this.loading = false;
  }

  async refresh(cx: Context) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.error = "";
    cx.notify();
    const node = await this.nodePath();
    const r = node
      ? await exec(node, [this.helper, "--out", this.file], { timeout: 60000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }))
      : { code: -1, stdout: "", stderr: "node not found on PATH or in your login shell" };
    if (r.code) this.error = "Refresh failed: " + (r.stderr || r.stdout).trim().slice(0, 300);
    await this.load();
    this.refreshing = false;
    cx.notify();
  }

  // Herdr's PATH may lack version managers (mise, nvm) that the shell rc adds: ask the shell once.
  async nodePath() {
    if (this.node) return this.node;
    const direct = await exec("node", ["--version"]).catch((): null => null);
    if (direct?.code === 0) return (this.node = "node");
    for (const shell of ["/bin/zsh", "/bin/bash"]) {
      const r = await exec(shell, ["-lic", "command -v node"], { timeout: 15000 }).catch((): null => null);
      const p = r?.stdout.trim().split("\n").pop();
      if (r?.code === 0 && p?.startsWith("/")) return (this.node = p);
    }
    return null;
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  // ---------- pieces ----------

  button(id: string, label: string, onClick: (e: ClickEvent, cx: Context) => void, t: Theme) {
    return div().id(id).px(10).py(4).rounded(6).text_size(12).bg(t.raised).text_color(t.foreground).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(onClick).child(label);
  }

  badge(t: Theme, text: string) {
    return div().px(7).py(1).rounded(8).bg(t.raised).text_size(11).text_color(t.muted).child(text);
  }

  meter(t: Theme, id: string, w: UsageWindow) {
    const used = w.usedPct;
    const color = used == null ? t.border : levelColor(used);
    const reset = w.resetsAt ? "resets in " + until(w.resetsAt) + " · " + when(w.resetsAt) : "";
    const sub = [w.detail, reset].filter(Boolean).join(" · ");
    return v_flex().id(id).gap(4)
      .tooltip(w.label + ": " + (used == null ? "unknown" : used.toFixed(1) + "% used, " + (100 - used).toFixed(1) + "% left") + (w.resetsAt ? "\nResets " + new Date(w.resetsAt).toLocaleString() : ""))
      .child(h_flex().items_baseline().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(w.label))
        .child(div().text_size(15).font_semibold().text_color(used >= 80 ? color : t.foreground).child(used == null ? "–" : Math.round(used) + "%"))
        .child(div().text_size(11.5).text_color(t.muted).child("used")))
      .child(div().w_full().h(8).rounded(4).bg(t.raised).overflow_hidden()
        .child(div().h_full().w((used ?? 0) + "%" as `${number}%`).min_w(used ? 3 : 0).rounded(4).bg(color)))
      .when(!!sub, (el) => el.child(div().text_size(11.5).text_color(t.muted).truncate().child(sub)));
  }

  card(t: Theme, p: Provider, i: number) {
    const status = p.error ? "Unavailable"
      : p.source === "session" ? "From the Codex session " + (p.sourceAt ? ago(p.sourceAt) : "")
      : "Live · " + ago(p.fetched);
    const worst = Math.max(-1, ...(p.windows ?? []).map((w) => w.usedPct ?? -1));
    return v_flex().id("card" + i).gap(12).p(14).rounded(8).bg(t.background).border(1).border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().w(8).h(8).rounded(4).bg(p.error ? t.border : worst < 0 ? t.muted : levelColor(worst)))
        .child(div().font_semibold().text_size(14).child(p.name))
        .when(!!p.plan, (el) => el.child(this.badge(t, cap(p.plan))))
        .child(div().flex_1())
        .child(div().text_size(11.5).text_color(t.muted).child(status)))
      .when(!!p.error, (el) => el.child(div().text_size(12.5).text_color(t.muted).child(p.error)))
      .when(!!p.warning, (el) => el.child(div().text_size(11.5).text_color(WARN).child(p.warning)))
      .children((p.windows ?? []).map((w, j) => this.meter(t, "m" + i + "-" + j, w)))
      .when(!!p.note, (el) => el.child(div().text_size(11.5).text_color(t.muted).child(p.note)));
  }

  render(cx: Context) {
    const t = theme() as Theme; // Herdr's types call its colors strings
    const d = this.data;
    const header = h_flex().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
      .child(div().font_semibold().text_size(15).child("Agent Usage"))
      .child(div().text_size(12).text_color(t.muted).child(d ? "updated " + ago(d.generated) : this.loading ? "loading…" : "not fetched yet"))
      .child(div().flex_1())
      .child(this.button("refresh", this.refreshing ? "Refreshing…" : "Refresh", (_e, cx) => cx.spawn(async (cx) => this.refresh(cx)), t))
      .child(this.button("close", "Close", () => this.close(), t));
    const content = d?.providers?.length
      ? v_flex().gap(12).children(d.providers.map((p, i) => this.card(t, p, i)))
      : div().p(8).text_color(t.muted).child(this.refreshing ? "Asking Claude, Codex and Copilot…" : this.loading ? "Loading…" : "Nothing yet. Press Refresh.");
    return v_flex().id("root").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
      .track_focus(this.focus)
      .on_key_down((e: KeyEvent, cx) => {
        if (e.key === "escape") return this.close();
        if (e.key === "r" && !e.modifiers?.platform && !e.modifiers?.control) cx.spawn(async (cx) => this.refresh(cx));
      })
      .child(header)
      .when(!!this.error, (el) => el.child(div().px(16).py(6).text_size(12).bg(t.raised).child(this.error)))
      .child(div().id("body").flex_1().min_h(0).overflow_y_scrollbar().on_mouse_down("left", stop)
        .child(v_flex().p(16).gap(12).child(content)));
  }
}
