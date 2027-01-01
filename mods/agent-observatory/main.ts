// Agent Observatory: where Claude Code, Codex and Pi sessions spend their time.
// A floating window (palette: "Agent Observatory"). The view only draws;
// helper/snapshot.ts reads the session files and hc, and writes summary.json.

import { View, div } from "gpui-kit";
import type { AsyncContext, ClickEvent, Color, Context, FocusHandle, NativeElement } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { appHome, checking, closeOverlay, exec, home, nextCommand, props, run, settings, theme, watchFolder } from "herdr";
import type { Alert, Kind, Segment, Session, Summary } from "../../shared/observatory/contract.ts";

/** The colors of `theme()`, by name: Herdr's types say only that they are strings. */
type Theme = Record<string, Color>;
type ViewName = "wt" | "tree" | "sess" | "hot" | "life";
/** Active time by where it went, for a bar. */
type Split = { model: number; tool: number; wait: number };
/** A length in percent: TypeScript types a concatenation as string, hence the casts to this. */
type Percent = `${number}%`;
type Stage = Summary["lifecycle"][number]["stages"][number];

const STALE_MS = 5 * 60e3;
// Periods the snapshot can cover: [days, label, most recent session files read].
const PERIODS: [days: number, label: string, max: number][] = [[1, "Last 24 hours", 60], [7, "Last 7 days", 150], [30, "Last 30 days", 400], [90, "Last 90 days", 1000]];
const DEFAULT_DAYS = 7;
const periodLabel = (days: number) => PERIODS.find(([d]) => d === days)?.[1] ?? "Last " + days + " days";
const VIEWS: [ViewName, string][] = [["wt", "Worktrees"], ["tree", "Run trees"], ["sess", "Sessions"], ["hot", "Hotspots"], ["life", "Lifecycle"]];
// Validated categorical slots (dataviz reference palette), stepped per mode.
const CAT: Record<"light" | "dark", Record<Kind, Color>> = { light: { m: "#257de0", t: "#f47230", w: "#00b894" }, dark: { m: "#338ced", t: "#e76624", w: "#00a888" } };
const KIND: Record<Kind, string> = { m: "Model", t: "Tools", w: "Waiting on you" };
const STATUS: Record<Alert["level"], [icon: string, color: Color | null, name: string]> = { critical: ["×", "#dc3c3d", "Critical"], serious: ["!", "#f18a59", "Serious"], warning: ["!", "#fbb315", "Warning"], info: ["i", null, "Info"] };
const LEVEL: Record<Alert["level"], number> = { critical: 0, serious: 1, warning: 2, info: 3 };

const fmt = (x: number) => {
  if (x == null || !isFinite(x)) return "–";
  const s = x / 1000;
  if (s < 1) return Math.round(x) + "ms";
  if (s < 60) return s.toFixed(1) + "s";
  if (s < 3600) return Math.floor(s / 60) + "m " + String(Math.round(s % 60)).padStart(2, "0") + "s";
  return Math.floor(s / 3600) + "h " + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + "m";
};
const kfmt = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(n ?? 0));
const money = (c: number) => (c == null ? "–" : "$" + c.toFixed(2));
const pct = (a: number, b: number) => (b > 0 ? Math.round((100 * a) / b) + "%" : "–");
const ago = (t: number) => { const s = (Date.now() - t) / 1000; return s < 90 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : Math.round(s / 3600) + " h ago"; };
const clock = (t: number) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const stop = (_e: unknown, cx: Context) => cx.stop_propagation();

export default class AgentObservatory extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare data: Summary | null;
  declare byId: Record<string, Session>;
  declare loading: boolean;
  declare refreshing: boolean;
  declare again?: boolean;
  declare error: string;
  declare view: ViewName;
  declare days: number | null;
  declare periodOpen: boolean;
  declare cur: string | null;
  declare treeIdx: number;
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
    this.view = "wt";
    this.days = null; // the chosen period; null until the snapshot says what it covers
    this.periodOpen = false;
    this.cur = null;
    this.treeIdx = 0;
    this.dir = home() + "/.local/state/herdr-observatory";
    this.file = this.dir + "/summary.json";
    this.helper = appHome() + "/mods/agent-observatory/helper/snapshot.mjs";
    this.focus = cx.focus_handle();
    if (checking()) { this.loading = false; return; }
    this.focus.focus();
    // "agent-observatory.<view>" (wt, tree, sess, hot, life) or ".refresh", from keys.json or herdr-app do.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") await this.refresh(cx);
        else if (VIEWS.some(([k]) => k === c)) { this.view = c as ViewName; cx.notify(); }
      }
    });
    cx.spawn(async (cx) => {
      await this.load();
      // The last snapshot's period is the one the user chose last.
      this.days = this.data?.days ?? DEFAULT_DAYS;
      cx.notify();
      if (!this.data || Date.now() - this.data.generated > STALE_MS) await this.refresh(cx);
      await exec("mkdir", ["-p", this.dir]);
      for (;;) {
        const changed = await watchFolder(this.dir);
        if (!changed.length) continue;
        await this.load();
        cx.notify();
      }
    });
  }

  // Read with cat, not readTextFile: that stops at 1 MiB, and a 90-day snapshot is larger (exec allows 8 MiB).
  async load() {
    const r = await exec("cat", [this.file]).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
    if (r.code === 0 && r.stdout) {
      // The helper writes a temp file and renames it, so a failed parse means a bad file, not one mid-write.
      try { const data: Summary = JSON.parse(r.stdout); this.data = data; this.byId = Object.fromEntries(data.sessions.map((s) => [s.id, s])); }
      catch (e) { this.error = "Couldn't read the snapshot (" + Math.round(r.stdout.length / 1024) + " KB): " + (e as Error).message; }
    }
    this.loading = false;
  }

  async refresh(cx: AsyncContext) {
    if (this.refreshing) { this.again = true; return; }
    this.refreshing = true;
    this.error = "";
    cx.notify();
    const node = await this.nodePath();
    do {
      this.again = false;
      const days = this.days ?? DEFAULT_DAYS;
      const max = PERIODS.find(([d]) => d === days)?.[2] ?? 150;
      const r = node
        ? await exec(node, [this.helper, "--days", String(days), "--max", String(max), "--out", this.file], { timeout: 300000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }))
        : { code: -1, stdout: "", stderr: "node not found on PATH or in your login shell" };
      if (r.code) this.error = "Snapshot failed: " + (r.stderr || r.stdout).trim().slice(0, 300);
      await this.load();
    } while (this.again && node); // the period changed while this snapshot was running
    this.refreshing = false;
    cx.notify();
  }

  setPeriod(days: number, cx: Context) {
    this.periodOpen = false;
    if (days !== this.days) { this.days = days; cx.spawn(async (cx) => this.refresh(cx)); }
    cx.notify();
  }

  // Header dropdown: the period the snapshot covers.
  periodMenu(t: Theme) {
    const days = this.days ?? this.data?.days ?? DEFAULT_DAYS;
    const open = this.periodOpen;
    return Popover.new("period").anchor("top_right").open(open)
      .on_open_change((v, cx) => { this.periodOpen = v; cx.notify(); })
      .trigger(div().id("period-button").px(10).py(4).rounded(6).text_size(12).cursor_pointer()
        .bg(open ? t.hover : t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover))
        .tooltip("Which sessions the snapshot reads").child(periodLabel(days) + " ▾"))
      .content(v_flex().id("period-list").mt(4).p(4).min_w(170).rounded(8).bg(t.popover ?? t.raised)
        .border(1).border_color(t.border).shadow_md().text_size(12.5)
        .children(PERIODS.map(([d, label]) => {
          const on = d === days;
          return h_flex().id("period-" + d).px(10).py(5).gap(8).items_center().rounded(5).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click((_e, cx) => this.setPeriod(d, cx))
            .child(div().w(12).text_color(t.accent ?? t.foreground).child(on ? "✓" : ""))
            .child(div().text_color(on ? t.accent ?? t.foreground : t.foreground).child(label));
        })));
  }

  // Herdr's PATH may lack version managers (mise, nvm) that the shell rc adds: ask the shell once.
  async nodePath(): Promise<string | null> {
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

  open(id: string, cx: Context) { this.cur = id; this.view = "sess"; cx.notify(); }

  // ---------- pieces ----------
  colors() { return CAT[settings().dark ? "dark" : "light"]; }

  button(id: string, label: string, onClick: (event: ClickEvent, cx: Context) => void, t: Theme) {
    return div().id(id).px(10).py(4).rounded(6).text_size(12).bg(t.raised).text_color(t.foreground).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(onClick).child(label);
  }

  card(t: Theme, title: string, sub: string | null, ...children: NativeElement[]) {
    return v_flex().gap(8).p(14).rounded(8).bg(t.background).border(1).border_color(t.border)
      .child(div().font_semibold().text_size(14).child(title))
      .when(!!sub, (el) => el.child(div().text_size(12).text_color(t.muted).child(sub)))
      .children(children);
  }

  tile(t: Theme, label: string, value: string, note: string) {
    return v_flex().flex_1().min_w(120).gap(2).p(12).rounded(8).bg(t.background).border(1).border_color(t.border)
      .child(div().text_size(12).text_color(t.muted).child(label))
      .child(div().text_size(20).font_semibold().child(value))
      .child(div().text_size(11.5).text_color(t.muted).child(note || ""));
  }

  legend(t: Theme) {
    const C = this.colors();
    const item = (color: Color, label: string) => h_flex().gap(5).items_center().child(div().w(10).h(10).rounded(3).bg(color)).child(div().child(label));
    return h_flex().gap(14).text_size(12).text_color(t.muted)
      .child(item(C.m, "Model (thinking + generation)")).child(item(C.t, "Tools (incl. sub-agents)"))
      .child(item(C.w, "Waiting on you mid-turn")).child(item(t.border, "Idle between turns"));
  }

  split(id: string, st: Split, h = 8) {
    const C = this.colors();
    const tot = (st.model || 0) + (st.tool || 0) + (st.wait || 0);
    const parts = ([["m", st.model], ["t", st.tool], ["w", st.wait]] as [Kind, number][]).filter(([, v]) => v > 0);
    const tip = parts.map(([k, v]) => KIND[k] + " " + fmt(v) + " (" + pct(v, tot) + ")").join("\n") || "no activity";
    return h_flex().id(id).w_full().h(h).gap(2).tooltip(tip)
      .children(parts.map(([k, v]) => div().flex_grow(v / tot).flex_basis(0).h_full().rounded(h / 2).bg(C[k])));
  }

  tall(id: string, st: Split) {
    const C = this.colors();
    const tot = (st.model || 0) + (st.tool || 0) + (st.wait || 0) || 1;
    return h_flex().id(id).w_full().h(26).gap(2).children(([["m", st.model], ["t", st.tool], ["w", st.wait]] as [Kind, number][]).filter(([, v]) => v > 0).map(([k, v]) =>
      h_flex().id(id + k).flex_grow(v / tot).flex_basis(0).h_full().rounded(4).bg(C[k]).px(6).items_center().overflow_hidden()
        .tooltip(KIND[k] + " " + fmt(v) + " (" + pct(v, tot) + ")")
        .child(v / tot > 0.1 ? div().text_size(12).text_color("#ffffff").child(KIND[k] + " " + pct(v, tot)) : div())));
  }

  bars<Row extends [name: string, ...rest: unknown[]]>(t: Theme, id: string, rows: Row[], value: (r: Row) => number, label: (r: Row) => string, tip: (r: Row) => string, color: Color) {
    const max = Math.max(1, ...rows.map(value));
    return v_flex().gap(5).children(rows.map((r, i) =>
      h_flex().id(id + i).gap(8).items_center().text_size(12.5).tooltip(tip(r))
        .child(div().w(170).flex_none().truncate().child(r[0]))
        .child(div().flex_1().h(12).child(div().h_full().w((100 * value(r)) / max + "%" as Percent).min_w(2).rounded_r(4).bg(color)))
        .child(div().w(70).flex_none().text_right().text_color(t.muted).child(label(r)))));
  }

  alertRow(t: Theme, a: Alert, who: string | null, i: string) {
    const [icon, color, name] = STATUS[a.level] || STATUS.info;
    return h_flex().id("al" + i).gap(10).items_start().py(8).border_b(1).border_color(t.border)
      .child(div().flex_none().w(18).h(18).rounded(9).bg(color || t.raised).text_color(color ? "#0b0b0b" : t.foreground).text_size(11).font_semibold()
        .flex().items_center().justify_center().child(icon))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6).child(div().font_semibold().child(name + ": " + a.title)).child(div().text_color(t.muted).child(a.what)))
        .child(div().text_size(11.5).text_color(t.muted).truncate().child((a.detail || "") as string))) // Herdr's types take no list, which an old command can be: it is passed as it is
      .when(!!who, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.muted).child(who)));
  }

  // A time axis that keeps active stretches and shrinks idle gaps (> 2 min) to short breaks.
  // Returns x(ms) -> percent, and the breaks for drawing.
  axis(intervals: [number, number][], t0: number, t1: number) {
    const PAD = 20e3, GAP_MS = 120e3, GAP = 1.5;
    const xs = intervals.filter(([a, b]) => b >= a).map(([a, b]): [number, number] => [Math.max(t0, a - PAD), Math.min(t1, b + PAD)]).sort((p, q) => p[0] - q[0]);
    const spans: [number, number][] = [];
    for (const [a, b] of xs) { const l = spans.at(-1); if (l && a - l[1] <= GAP_MS) l[1] = Math.max(l[1], b); else spans.push([a, b]); }
    if (!spans.length) spans.push([t0, t1]);
    const total = spans.reduce((p, [a, b]) => p + (b - a), 0) || 1;
    const scale = (100 - (spans.length - 1) * GAP) / total;
    const offs: number[] = []; let off = 0;
    for (const [i, [a, b]] of spans.entries()) { offs.push(off); off += (b - a) * scale + (i < spans.length - 1 ? GAP : 0); }
    const x = (v: number) => {
      for (let i = 0; i < spans.length; i++) {
        const [a, b] = spans[i];
        if (v < a) return i ? offs[i] - GAP / 2 : 0;
        if (v <= b) return offs[i] + (v - a) * scale;
      }
      return 100;
    };
    const breaks = spans.slice(1).map(([a], i) => ({ at: offs[i + 1] - GAP, ms: a - spans[i][1] }));
    return { x, breaks, spans };
  }

  // A timeline track: segments placed by percentage through x(ms).
  track(t: Theme, id: string, x: (v: number) => number, segs: [...Segment, tip?: string][], extra: [start: number, end: number, color: Color | null, tip: string | null, key: string | number][] = [], breaks: { at: number; ms: number }[] = []) {
    const C = this.colors();
    return div().relative().flex_1().h(22).children([
      ...extra.map(([a, b, color, tip, k]) => div().id(id + "x" + k).absolute().top(color ? 4 : 10).h(color ? 14 : 1).left(x(a) + "%" as Percent).w(Math.max(0.2, x(b) - x(a)) + "%" as Percent)
        .rounded(color ? 3 : 0).bg(color || t.border).when(!!tip, (el) => el.tooltip(tip))),
      ...segs.map(([a, b, k, tip], i) => div().id(id + "s" + i).absolute().top(4).h(14).left(x(a) + "%" as Percent).w(Math.max(0.15, x(b) - x(a)) + "%" as Percent).min_w(2)
        .rounded(2).bg(C[k]).tooltip(tip || KIND[k] + " " + fmt(b - a))),
      ...breaks.map((g, i) => div().id(id + "b" + i).absolute().top(2).h(18).left(g.at + 0.35 + "%" as Percent).w("0.8%").rounded(2).bg(t.raised).tooltip("Idle " + fmt(g.ms) + " (shortened)")),
    ]);
  }

  // ---------- views ----------
  vWt(t: Theme) {
    const ss = this.data.sessions;
    const agg = (xs: Session[]) => ({
      model: xs.reduce((p, s) => p + s.st.model, 0), tool: xs.reduce((p, s) => p + s.st.tool, 0), wait: xs.reduce((p, s) => p + s.st.wait, 0),
      idle: xs.reduce((p, s) => p + s.st.idle, 0), active: xs.reduce((p, s) => p + s.st.active, 0),
      cost: xs.some((s) => s.st.cost != null) ? xs.reduce((p, s) => p + (s.st.cost || 0), 0) : null,
      calls: xs.reduce((p, s) => p + s.st.calls + s.st.nested, 0), errors: xs.reduce((p, s) => p + s.st.errors, 0), alerts: xs.reduce((p, s) => p + s.alerts.length, 0),
    });
    const all = agg(ss);
    const groups: Record<string, Session[]> = {};
    for (const s of ss) (groups[s.group] ||= []).push(s);
    const rows = Object.entries(groups).map(([g, xs]): [string, Session[], ReturnType<typeof agg>] => [g, xs, agg(xs)]).sort((a, b) => b[2].active - a[2].active);
    const col = (w: number, el: NativeElement | string) => div().w(w).flex_none().child(el);
    return v_flex().gap(14)
      .child(v_flex().child(div().text_size(40).font_semibold().child(fmt(all.active)))
        .child(div().text_color(t.muted).child("active agent time · " + ss.length + " sessions · " + rows.length + " worktrees · " + periodLabel(this.data.days).toLowerCase())))
      .child(h_flex().gap(10).flex_wrap()
        .child(this.tile(t, "Model time", fmt(all.model), pct(all.model, all.active) + " of active"))
        .child(this.tile(t, "Tool time", fmt(all.tool), pct(all.tool, all.active) + " of active"))
        .child(this.tile(t, "Waiting on you", fmt(all.idle + all.wait), "between and inside turns"))
        .child(this.tile(t, "Tool calls", kfmt(all.calls), all.errors + " failed"))
        .child(this.tile(t, "Known cost", money(all.cost), "Claude + Pi only"))
        .child(this.tile(t, "Alerts", String(all.alerts), "see Hotspots")))
      .child(this.legend(t))
      .child(this.card(t, "By worktree", "A child agent counts under its root session's worktree. Click a row to open its sessions.",
        h_flex().gap(10).text_size(12).text_color(t.muted).pb(4).border_b(1).border_color(t.border)
          .child(div().flex_1().child("Worktree")).child(col(150, "Agents")).child(col(60, "Sessions")).child(col(80, "Active"))
          .child(col(220, "Where the active time went")).child(col(80, "Idle")).child(col(60, "Cost")).child(col(50, "Alerts")),
        ...rows.map(([g, xs, a], i) => h_flex().id("wt" + i).gap(10).items_center().py(6).border_b(1).border_color(t.border).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.open(xs[0].id, cx))
          .child(v_flex().flex_1().min_w(0).child(div().font_semibold().truncate().child(g))
            .child(div().text_size(11.5).text_color(t.muted).truncate().child([...new Set(xs.map((s) => s.branch).filter(Boolean))].join(", ") || "–")))
          .child(col(150, h_flex().gap(4).children([...new Set(xs.map((s) => s.harness))].map((h) => div().px(6).rounded(8).bg(t.raised).text_size(11).text_color(t.muted).child(h)))))
          .child(col(60, String(xs.length))).child(col(80, fmt(a.active)))
          .child(div().w(220).flex_none().child(this.split("wts" + i, a)))
          .child(col(80, fmt(a.idle))).child(col(60, money(a.cost))).child(col(50, a.alerts ? String(a.alerts) : "")))));
  }

  vTree(t: Theme) {
    const trees = this.data.trees;
    if (!trees.length) return this.card(t, "No run trees", "A tree appears when an agent starts other agents with hc run.");
    const tree = trees[Math.min(this.treeIdx, trees.length - 1)];
    const rows = tree.rows;
    const starts = rows.map((r) => r.c).filter(Boolean);
    const t0 = Math.min(...starts);
    const ends = rows.map((r) => r.f || (r.key && this.byId[r.key]?.end) || Date.now());
    const t1 = Math.max(...ends);
    const busy: [number, number][] = [];
    for (const r of rows) { busy.push([r.c, r.c]); const s = r.key && this.byId[r.key]; if (s) { for (const [a, b] of s.segs) busy.push([a, b]); busy.push([r.c, s.start]); } }
    const ax = this.axis(busy, t0, t1);
    const picker = h_flex().gap(6).flex_wrap().children(trees.map((tr, i) =>
      div().id("tr" + i).px(10).py(4).rounded(6).text_size(12).cursor_pointer()
        .bg(i === this.treeIdx ? t.selected : t.raised).text_color(i === this.treeIdx ? t.foreground : t.muted)
        .on_click((_e, cx) => { this.treeIdx = i; cx.notify(); })
        .child(tr.root + " · " + (tr.title || "").slice(0, 40) + " · " + clock(tr.c))));
    const lines = rows.map((r, i) => {
      const s = r.key && this.byId[r.key];
      const segs = s ? s.segs.map(([a, b, k]): [...Segment, string] => [a, b, k, r.t + " · " + KIND[k] + " " + fmt(b - a)]) : [];
      const extra: Parameters<AgentObservatory["track"]>[4] = [[r.c, r.f || t1, null, r.t + " alive " + fmt((r.f || t1) - r.c), "life"]];
      if (s && r.depth && s.start - r.c > 10e3) extra.push([r.c, s.start, t.border, "Starting: " + fmt(s.start - r.c) + " before the session existed", "start"]);
      return h_flex().gap(10).items_center().h(34).border_b(1).border_color(t.border)
        .child(h_flex().id("tl" + i).w(260).flex_none().pl(r.depth * 16).gap(6).items_center().cursor_pointer()
          .tooltip(r.state === "live" ? "Click to peek at " + r.t : s ? "Click to open the session" : r.t)
          .on_click((_e, cx) => { if (r.state === "live") run("terminal.peek", { terminal: r.t }); else if (s) this.open(s.id, cx); })
          .child(v_flex().min_w(0)
            .child(div().text_size(12.5).truncate().child((r.depth ? "↳ " : "") + r.t + " · " + r.label + (s ? " · " + s.id.slice(0, 8) : "")))
            .child(div().text_size(11).text_color(t.muted).truncate().child(r.link + (r.state === "live" ? " · live" : "")))))
        .child(this.track(t, "tt" + i, ax.x, segs, extra, ax.breaks));
    });
    return v_flex().gap(12)
      .when(trees.length > 1, (el) => el.child(picker))
      .child(this.legend(t))
      .child(this.card(t, "Run tree · " + tree.root, "One row per hc terminal, nested by parent. Hairline: terminal alive. Blocks: agent turns. Idle stretches over 2 min are shortened (grey breaks). " + fmt(t1 - t0) + " overall.",
        ...lines,
        h_flex().justify_between().text_size(11).text_color(t.muted).pl(270).child(clock(t0)).child(clock(t1))));
  }

  vSess(t: Theme) {
    const ss = this.data.sessions;
    const s = this.byId[this.cur] || ss[0];
    if (!s) return this.card(t, "No sessions", "Nothing in the " + periodLabel(this.data.days).toLowerCase() + ".");
    const C = this.colors();
    const list = v_flex().w(280).flex_none().gap(2).children(ss.map((x, i) =>
      v_flex().id("sl" + i).px(10).py(6).rounded(6).cursor_pointer().gap(1)
        .bg(x.id === s.id ? t.selected : t.background).hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => { this.cur = x.id; cx.notify(); })
        .child(h_flex().gap(6).text_size(12)
          .child(div().font_semibold().child(x.harness)).child(div().text_color(t.muted).child(x.id.slice(0, 8) + (x.terminal ? " · " + x.terminal : "")))
          .child(div().flex_1()).child(div().text_color(t.muted).child(fmt(x.st.active))))
        .child(div().text_size(11.5).text_color(t.muted).truncate().child(x.group + " · " + (x.title || "–")))
        .child(this.split("sls" + i, x.st, 4))));
    // turn strip: idle gaps over 60 s become fixed breaks
    const GAP = 1.2;
    const gaps = s.turns.slice(1).map((tr, i) => tr.start - (s.turns[i].start + s.turns[i].dur) > 60e3).filter(Boolean).length;
    const act = s.turns.reduce((p, tr) => p + tr.dur, 0) || 1;
    const scale = (100 - gaps * GAP) / act;
    let pos = 0;
    const blocks: NativeElement[] = [];
    s.turns.forEach((tr, i) => {
      if (i) { const prev = s.turns[i - 1]; const g = tr.start - (prev.start + prev.dur); if (g > 60e3) { blocks.push(div().id("gap" + i).absolute().top(4).h(18).left(pos + 0.2 + "%" as Percent).w(GAP - 0.4 + "%" as Percent).rounded(3).bg(t.border).tooltip("Idle " + fmt(g))); pos += GAP; } }
      for (const [a, b, k] of s.segs) if (a >= tr.start - 1 && b <= tr.start + tr.dur + 1)
        blocks.push(div().id("sg" + blocks.length).absolute().top(4).h(18).left(pos + (a - tr.start) * scale + "%" as Percent).w(Math.max(0.12, (b - a) * scale) + "%" as Percent).min_w(2).rounded(2).bg(C[k])
          .tooltip("Turn " + (i + 1) + " · " + KIND[k] + " " + fmt(b - a)));
      pos += tr.dur * scale;
    });
    const timed = s.byTool.filter((r) => r[2] > 0);
    const counted = s.byTool.filter((r) => r[2] === 0);
    const head = (cols: [w: number, label: string][]) => h_flex().gap(10).text_size(12).text_color(t.muted).pb(4).border_b(1).border_color(t.border).children(cols.map(([w, l]) => (w ? div().w(w).flex_none() : div().flex_1()).child(l)));
    const detail = v_flex().flex_1().min_w(0).gap(12)
      .child(v_flex().gap(2).child(div().text_size(16).font_semibold().child(s.harness + " · " + s.id + (s.terminal ? " · " + s.terminal : "")))
        .child(div().text_size(12).text_color(t.muted).child([s.group, s.branch, s.model, s.prompts + " prompts", clock(s.start), s.link].filter(Boolean).join(" · "))))
      .child(h_flex().gap(10).flex_wrap()
        .child(this.tile(t, "Active", fmt(s.st.active), "of " + fmt(s.st.wall) + " wall"))
        .child(this.tile(t, "Model", fmt(s.st.model), pct(s.st.model, s.st.active)))
        .child(this.tile(t, "Tools", fmt(s.st.tool), pct(s.st.tool, s.st.active)))
        .child(this.tile(t, "Tool calls", String(s.st.calls), "+" + s.st.nested + " nested · " + s.st.errors + " failed"))
        .child(this.tile(t, "Tokens out", kfmt(s.st.out), kfmt(s.st.cache) + " cache read"))
        .child(this.tile(t, "Cost", money(s.st.cost), s.harness === "codex" ? "Codex logs tokens only" : "")))
      .child(this.card(t, "Where the active time went", "Turn timeline below; idle gaps over 60 s are shown as short grey breaks.",
        this.tall("tall-" + s.id, s.st), div().relative().w_full().h(26).children(blocks)))
      .child(h_flex().gap(12).items_start()
        .child(div().flex_1().min_w(0).child(this.card(t, "Tool time", "Top-level calls. Calls nested inside a REPL script carry no time of their own.",
          timed.length ? this.bars(t, "bt", timed, (r) => r[2], (r) => fmt(r[2]), (r) => r[0] + ": " + r[1] + " calls, " + fmt(r[2]) + (r[3] ? ", " + r[3] + " failed" : ""), C.t) : div().text_color(t.muted).child("none"),
          ...(counted.length ? [div().text_size(12).text_color(t.muted).child("Calls without timing (count)"), this.bars(t, "bc", counted, (r) => r[1], (r) => String(r[1]), (r) => r[0] + ": " + r[1] + " calls" + (r[3] ? ", " + r[3] + " failed" : ""), C.t)] : []))))
        .child(div().flex_1().min_w(0).child(this.card(t, "Shell commands", "By first word",
          s.cmds.length ? this.bars(t, "bm", s.cmds, (r) => r[1], (r) => "×" + r[1], (r) => r[0] + " ×" + r[1], C.t) : div().text_color(t.muted).child("none")))))
      .child(this.card(t, "Turns", null, head([[30, "#"], [0, "Prompt"], [80, "Duration"], [160, "Split"], [50, "Tools"], [50, "Errors"]]),
        ...s.turns.map((tr, i) => h_flex().gap(10).items_center().py(4).border_b(1).border_color(t.border).text_size(12.5)
          .child(div().w(30).flex_none().child(String(i + 1))).child(div().flex_1().min_w(0).truncate().child(tr.prompt || "–"))
          .child(div().w(80).flex_none().child(fmt(tr.dur))).child(div().w(160).flex_none().child(this.split("ts" + i, { model: tr.m, tool: tr.t, wait: tr.w })))
          .child(div().w(50).flex_none().child(String(tr.tools))).child(div().w(50).flex_none().child(tr.errors ? String(tr.errors) : "")))))
      .child(h_flex().gap(12).items_start()
        .child(div().flex_1().min_w(0).child(this.card(t, "Slowest calls", null, ...s.slow.map((r) => h_flex().gap(10).text_size(12.5).py(3)
          .child(div().w(64).flex_none().child(fmt(r[0]))).child(div().w(70).flex_none().truncate().child(r[1])).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r[2]))))))
        .child(div().flex_1().min_w(0).child(this.card(t, "Alerts", null, ...(s.alerts.length ? s.alerts.map((a, i) => this.alertRow(t, a, null, "s" + i)) : [div().text_color(t.muted).child("No alerts.")])))));
    return h_flex().gap(14).items_start().child(list).child(detail);
  }

  vHot(t: Theme) {
    const C = this.colors();
    const ss = this.data.sessions;
    const alerts = ss.flatMap((s) => s.alerts.map((a): [Alert, Session] => [a, s])).sort((x, y) => LEVEL[x[0].level] - LEVEL[y[0].level]);
    const tools: Record<string, [key: string, n: number, ms: number, err: number]> = {};
    for (const s of ss) for (const [n, c, ms, err] of s.byTool) { const k = s.harness + " · " + n.replace("↳ ", ""); const e = (tools[k] ||= [k, 0, 0, 0]); e[1] += c; e[2] += ms; e[3] += err; }
    const tt = Object.values(tools).filter((r) => r[2] > 0).sort((a, b) => b[2] - a[2]).slice(0, 10);
    const cmds: Record<string, number> = {};
    for (const s of ss) for (const [c, n] of s.cmds) cmds[c] = (cmds[c] || 0) + n;
    const slow = ss.flatMap((s) => s.slow.map((r): [...Session["slow"][number], Session] => [...r, s])).sort((a, b) => b[0] - a[0]).slice(0, 10);
    return v_flex().gap(12)
      .child(this.card(t, "Alerts (" + alerts.length + ")", "A call over 30 min, the same command 20+ times, 5+ failed calls, 10 s+ waiting on you inside a turn, a session that started over 60 s after its terminal. Click to open.",
        ...alerts.map(([a, s], i) => div().id("ha" + i).cursor_pointer().on_click((_e, cx) => this.open(s.id, cx)).child(this.alertRow(t, a, s.harness + " · " + s.id.slice(0, 8) + " · " + s.group, "h" + i)))))
      .child(h_flex().gap(12).items_start()
        .child(div().flex_1().min_w(0).child(this.card(t, "Tool time across sessions", "Top 10 by total time (harness · tool)",
          this.bars(t, "ht", tt, (r) => r[2], (r) => fmt(r[2]), (r) => r[0] + ": " + r[1] + " calls, " + fmt(r[2]), C.t))))
        .child(div().flex_1().min_w(0).child(this.card(t, "Shell commands across sessions", "Top 10 by count",
          this.bars(t, "hc", Object.entries(cmds).sort((a, b) => b[1] - a[1]).slice(0, 10), (r) => r[1], (r) => "×" + r[1], (r) => r[0] + " ×" + r[1], C.t)))))
      .child(this.card(t, "Slowest single calls", null, ...slow.map((r, i) => h_flex().id("hs" + i).gap(10).text_size(12.5).py(3).cursor_pointer().hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => this.open(r[3].id, cx))
        .child(div().w(70).flex_none().child(fmt(r[0]))).child(div().w(90).flex_none().truncate().child(r[1]))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r[2]))
        .child(div().w(170).flex_none().truncate().text_color(t.muted).child(r[3].harness + " · " + r[3].id.slice(0, 8))))));
  }

  vLife(t: Theme) {
    const L = this.data.lifecycle;
    if (!L.length) return this.card(t, "No lifecycle subjects", "Subjects come from docs/context-engineering/<subject>/ in the repositories your sessions worked in.");
    const mark: Partial<Record<Stage["state"], Color>> = { done: "#0aac23", missing: "#fbb315" };
    const label: Record<Stage["state"], string> = { done: "✓ done", missing: "⚠ missing", todo: "– not yet" };
    return v_flex().gap(12).children(L.map((l, i) => this.card(t, l.subject, l.worktree + (l.branch ? " · " + l.branch + (l.branchMatches ? " (matches)" : "") : ""),
      h_flex().gap(2).children(l.stages.map((st, j) => v_flex().id("lc" + i + "-" + j).flex_1().min_w(0).rounded(4).bg(t.raised).overflow_hidden()
        .when(st.sessions.length > 0, (el) => el.cursor_pointer().on_click((_e, cx) => this.open(st.sessions[0], cx)))
        .tooltip(st.stage + ": " + label[st.state] + (st.sessions.length ? "\n" + st.sessions.length + " session(s), " + fmt(st.active) + " active" : ""))
        .child(div().h(3).w_full().bg(mark[st.state] || t.raised))
        .child(v_flex().p(8).gap(2)
          .child(div().text_size(12).font_semibold().child(st.stage))
          .child(div().text_size(11.5).text_color(t.muted).child(label[st.state]))
          .child(div().text_size(11.5).text_color(t.muted).child(st.mtime ? clock(st.mtime) : ""))
          .child(div().text_size(11.5).text_color(t.muted).child(st.sessions.length ? st.sessions.length + " session(s) · " + fmt(st.active) : ""))))))));
  }

  render(cx: Context) {
    const t = theme() as Theme; // Herdr's types call its colors strings
    const d = this.data;
    const header = h_flex().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
      .child(div().font_semibold().text_size(15).child("Agent Observatory"))
      .child(div().text_size(12).text_color(t.muted).child(d ? d.sessions.length + " sessions · " + periodLabel(d.days).toLowerCase() + " · updated " + ago(d.generated) : this.loading ? "loading…" : "no snapshot yet"))
      .child(div().flex_1())
      .child(this.periodMenu(t))
      .child(this.button("refresh", this.refreshing ? "Refreshing…" : "Refresh", (_e, cx) => cx.spawn(async (cx) => this.refresh(cx)), t))
      .child(this.button("close", "Close", () => this.close(), t));
    const tabs = h_flex().gap(2).px(12).border_b(1).border_color(t.border).children(VIEWS.map(([k, label], i) =>
      div().id("tab-" + k).px(12).py(7).text_size(13).cursor_pointer().on_mouse_down("left", stop)
        .border_b(2).border_color(this.view === k ? t.foreground : t.surface)
        .text_color(this.view === k ? t.foreground : t.muted).when(this.view === k, (el) => el.font_semibold())
        .on_click((_e, cx) => { this.view = k; cx.notify(); }).child(i + 1 + " · " + label)));
    let content;
    if (!d) content = v_flex().gap(8).p(24).child(div().text_color(t.muted).child(this.refreshing ? "Reading your session files…" : this.loading ? "Loading…" : "No snapshot yet. Press Refresh."));
    else content = { wt: () => this.vWt(t), tree: () => this.vTree(t), sess: () => this.vSess(t), hot: () => this.vHot(t), life: () => this.vLife(t) }[this.view]();
    return v_flex().id("root").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === "escape") return this.close();
        if (e.key === "r" && !e.modifiers?.platform && !e.modifiers?.control) return cx.spawn(async (cx) => this.refresh(cx));
        const n = Number(e.key);
        if (n >= 1 && n <= VIEWS.length) { this.view = VIEWS[n - 1][0]; cx.notify(); }
      })
      .child(header)
      .child(tabs)
      .when(!!this.error, (el) => el.child(div().px(16).py(6).text_size(12).text_color(t.foreground).bg(t.raised).child(this.error)))
      .child(div().id("body").flex_1().min_h(0).overflow_y_scrollbar().on_mouse_down("left", stop)
        .child(v_flex().p(16).gap(12).child(content)));
  }
}
