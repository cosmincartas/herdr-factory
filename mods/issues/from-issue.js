// The From an issue tab: what's open for you in GitHub and Jira, and Start work on one of them.
// The view only draws; helper/issues.mjs asks the providers and writes issues.json, which it watches.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, TextView } from "gpui-base";
import { appHome, checking, exec, focused, home, openOverlay, readTextFile, run, spaces, watchFolder } from "herdr";
import { goToIssueRun, goingRun } from "./logic.js";
import { projectKey, projectsHere, projectsOf, repoOf, shownProjects } from "./projects.js";
import { join, nodePath, runsNow } from "./run-store.js";
import { StartForm } from "./start.js";
import { button, stop } from "./ui.js";

const STALE_MS = 5 * 60e3; // refresh on open, and while open, when the list is older
const MAX_ROWS = 200; // a plain scroll area: past this, narrow the filter
const PROVIDERS = [["github", "GitHub"], ["jira", "Jira"]];
const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago"; };

export class IssueTab {
  /** `focus`: the dialog's focus handle. `close` closes the dialog. */
  constructor(focus, close) {
    this.focus = focus;
    this.close = close;
    this.form = null; // Start work on the selected issue, in the place of its text
    this.data = null;
    this.loading = true;
    this.refreshing = false;
    this.error = "";
    this.tried = 0;
    this.source = null; // a source id, or null for all
    this.picked = undefined; // project keys, null for all, undefined until the person chooses
    this.here = []; // the projects of the folder the dialog was opened from
    this.repo = null; // its repository: "github.com/owner/repo"
    this.selected = null; // an issue key
    this.typing = false;
    this.connecting = false; // the provider buttons are shown
    this.dir = home() + "/.local/state/herdr-factory";
    this.file = this.dir + "/issues.json";
    this.helper = appHome() + "/mods/issues/helper/issues.mjs";
    this.scroll = ScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Filter by title, reference, label, person…" });
    this.filter.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.filter.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.filter.on("change", (_e, cx) => { this.scroll.scroll_to_item(0); cx.notify(); });
    this.filter.on("submit", (_e, cx) => { this.focus.focus(); cx.notify(); });
    if (checking()) this.loading = false;
  }

  /** Once, when the tab is first shown. */
  open(cx) {
    join(cx); // the runs that work on these issues
    cx.spawn(async (cx) => {
      await Promise.all([this.load(), this.findHere().catch(() => {})]);
      cx.notify();
      if (this.stale()) await this.refresh(cx);
      await exec("mkdir", ["-p", "-m", "700", this.dir]);
      for (;;) {
        if (!(await watchFolder(this.dir)).length) continue;
        await this.load();
        cx.notify();
      }
    });
    cx.timer.every(60e3, (cx) => {
      if (this.stale()) cx.spawn(async (cx) => this.refresh(cx));
      cx.notify();
    });
  }

  async findHere() {
    const space = spaces().find((s) => s.active), at = focused();
    const cwd = (at?.space === space?.id && at?.cwd) || space?.folder;
    if (!cwd) return;
    const git = async (...args) => { const r = await exec("git", args, { cwd, on: space?.machine, timeout: 10000 }); return r.code === 0 ? r.stdout.trim() : ""; };
    const [remote, common] = await Promise.all([git("remote", "get-url", "origin"), git("rev-parse", "--path-format=absolute", "--git-common-dir")]);
    // Remembered folders are on this computer. A worktree counts as its main checkout.
    const config = space?.machine ? null : await readTextFile(home() + "/.config/herdr-factory/factory.json").catch(() => null);
    let repos = {};
    try { repos = JSON.parse(config ?? "{}").repos; } catch {}
    this.repo = repoOf(remote);
    this.here = projectsHere(remote, common.replace(/\/\.git$/, ""), repos);
  }

  // `tried` keeps a failing helper from being started every minute.
  stale() {
    const other = this.repo && this.data?.here?.repo !== this.repo; // fetched for another folder
    return Date.now() - Math.max(other ? 0 : this.data?.generated ?? 0, this.tried) > STALE_MS;
  }

  async load() {
    const text = await readTextFile(this.file).catch(() => null);
    if (text) {
      try { this.data = JSON.parse(text); }
      catch (e) { this.error = "Couldn't read " + this.file + ": " + e.message; }
    }
    if (this.source && !this.data?.sources.some((s) => s.id === this.source)) this.source = null;
    this.loading = false;
  }

  async refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.tried = Date.now();
    this.error = "";
    cx.notify();
    const r = await nodePath()
      .then((node) => exec(node, [this.helper, "--out", this.file, ...(this.repo ? ["--repo", this.repo] : [])], { timeout: 180000 }))
      .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
    if (r.code) this.error = "Refresh failed: " + (r.stderr || r.stdout).trim().slice(0, 300);
    await this.load();
    this.refreshing = false;
    cx.notify();
  }

  // The login asks for a client ID and a secret: a terminal on this computer does that.
  async connect(provider, name, cx) {
    let node;
    try { node = await nodePath(); } catch (e) { this.error = e.message; return cx.notify(); }
    const argv = [node, appHome() + "/mods/issues/helper/auth.mjs", "login", provider, "--pause"];
    const here = spaces().find((s) => s.active);
    try {
      if (here && !here.machine) await run("tab.new", { name: "Connect " + name, folder: home(), argv });
      else await run("space.new", { name: "Connect " + name, folder: home(), machine: "", argv });
    } catch (e) { this.error = "Couldn't open a terminal: " + (e?.message ?? e); return cx.notify(); }
    this.close(); // it would cover the terminal
  }

  startWork(x, cx) {
    this.selected = x.key;
    const form = (this.form = new StartForm(x.key, { back: () => { this.form = null; this.focus.focus(); }, close: this.close, runSpace: () => this.runSpace(x.key), go: () => this.goToRun(x.key) }));
    cx.spawn(async (cx) => form.load(cx));
    cx.notify();
  }

  /** The command to the space of the run that works on an issue, or null. */
  runSpace(key) { return goToIssueRun(runsNow(), key, spaces()); }

  goToRun(key) {
    const to = this.runSpace(key);
    if (!to) return;
    run(to.name, to.args);
    this.close();
  }

  pastRuns() {
    this.close(); // first: closing the opener later ends the new dialog's first task
    openOverlay({ mod: "runs", kind: "dialog", width: 0.8, height: 0.8, props: { part: "list" } });
  }

  select(key, cx) { if (this.form?.busy) return; if (key !== this.selected) this.form = null; this.selected = key; this.focus.focus(); cx.notify(); }

  async browse(x, cx) {
    // The address comes from the provider: hand only web pages to the system.
    if (!/^https?:\/\//i.test(x?.url ?? "")) return;
    let r = await exec("xdg-open", [x.url]).catch(() => null);
    if (!r) r = await exec("open", [x.url]).catch(() => null); // macOS
    if (r?.code !== 0) { this.error = "Couldn't open " + x.url; cx.notify(); }
  }

  /** The issues of the chosen source, before any other filter. */
  ofSource() { return (this.data?.issues ?? []).filter((x) => !this.source || x.source === this.source); }

  /** The projects to choose from: the folder's GitHub repository too when it has no issues. */
  projects() {
    const at = this.data?.here, known = at?.repo === this.repo;
    // Until it has been fetched, only the address tells.
    const github = this.repo && (known ? at.source && (!this.source || this.source === at.source) : !this.source && this.repo.startsWith("github.com/"));
    return projectsOf(this.ofSource(), github ? this.repo.slice(this.repo.indexOf("/") + 1) : null);
  }

  matches() {
    const all = this.ofSource(), only = shownProjects(this.picked, this.here, this.projects());
    const words = this.filter.value().toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((x) => {
      if (only && !only.includes(projectKey(x))) return false;
      const text = [x.ref, x.title, x.project, x.status, x.type, x.priority, ...x.labels, ...x.assignees].join(" ").toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }

  /** Escape: true when it only cleared the filter or closed the form. */
  escape(cx) {
    if (this.typing) this.filter.set_value(""); else if (!this.form) return false; else if (!this.form.busy) this.form = null;
    this.focus.focus();
    cx.notify();
    return true;
  }

  key(e, cx) {
    if (this.typing) return;
    if (this.form) { if (e.key === "enter") { const { form } = this; cx.spawn(async (cx) => form.start(cx)); } return; }
    const rows = this.matches().slice(0, MAX_ROWS);
    const at = rows.findIndex((x) => x.key === this.selected);
    const go = (i) => {
      if (!rows.length) return;
      const next = Math.max(0, Math.min(rows.length - 1, i));
      this.selected = rows[next].key;
      this.scroll.scroll_to_item(next);
      cx.notify();
    };
    if (e.key === "down" || e.key === "j") go(at + 1);
    else if (e.key === "up" || e.key === "k") go(at - 1);
    else if (e.key === "/") { this.filter.focus(); cx.stop_propagation(); }
    else if (e.key === "r") cx.spawn(async (cx) => this.refresh(cx));
    else if (e.key === "p") { // all, then each project
      const keys = [null, ...this.projects().map((p) => p.key)];
      const now = shownProjects(this.picked, this.here, this.projects())?.[0] ?? null;
      this.pickProject(keys[(keys.indexOf(now) + 1) % keys.length], cx);
    } else if (e.key === "s" && at >= 0) this.startWork(rows[at], cx);
    else if (e.key === "g" && at >= 0) this.goToRun(rows[at].key);
    else if ((e.key === "enter" || e.key === "o") && at >= 0) cx.spawn(async (cx) => this.browse(rows[at], cx));
  }

  pickProject(key, cx) {
    this.picked = key === null ? null : [key];
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  // ---------- pieces ----------

  badge(t, text, color = t.muted) {
    return div().flex_none().px(7).py(1).rounded(8).bg(t.raised).text_size(11).text_color(color).child(text);
  }

  statusColor(t, x) { return x.category === "done" ? t.done : x.category === "doing" ? t.working : t.muted; }

  row(t, x) {
    const on = x.key === this.selected;
    return v_flex().id("issue-" + x.key).flex_none().gap(3).px(12).py(8).border_b(1).border_color(t.border).cursor_pointer()
      .bg(on ? t.selected : t.surface).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.select(x.key, cx))
      .child(div().truncate().text_size(13).child(x.title))
      .child(h_flex().gap(8).items_center().text_size(11.5).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(x.ref))
        .child(div().flex_none().text_color(this.statusColor(t, x)).child(x.status))
        .when(!!x.updated, (el) => el.child(div().flex_none().child(ago(x.updated)))));
  }

  detail(t, x) {
    if (!x) return div().p(20).text_color(t.muted).child("Select an issue to read it.");
    const going = goingRun(runsNow(), x.key), to = this.runSpace(x.key);
    const facts = [x.type, x.priority && "Priority: " + x.priority, x.assignees.length ? "Assigned to " + x.assignees.join(", ") : "Unassigned"].filter(Boolean);
    return v_flex().p(18).gap(12)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(x.ref))
        .when(!!to, (el) => el.child(button("go", "Go to its space", () => this.goToRun(x.key), t, "primary")))
        .child(button("start", going ? "Start another…" : "Start work…", (_e, cx) => this.startWork(x, cx), t, to ? "" : "primary"))
        .child(button("open", "Open in browser", (_e, cx) => cx.spawn(async (cx) => this.browse(x, cx)), t)))
      .when(!!going, (el) => el.child(div().text_size(12).text_color(t.muted).child(`Run ${going.id} is already working on this issue.`)))
      .child(div().text_size(17).font_semibold().child(x.title))
      .child(h_flex().flex_wrap().gap(6).items_center()
        .child(this.badge(t, x.status, this.statusColor(t, x)))
        .children(x.labels.map((l) => this.badge(t, l))))
      .child(div().text_size(12).text_color(t.muted).child(facts.join(" · ")))
      .child(x.body.trim()
        ? TextView.markdown("issue-body-" + x.key, x.body).raw_html(false).selectable(true)
        : div().text_color(t.muted).child("No description."));
  }

  render(t) {
    const d = this.data;
    const found = this.matches(), rows = found.slice(0, MAX_ROWS);
    const failed = (d?.sources ?? []).filter((s) => s.error);
    const warned = (d?.sources ?? []).filter((s) => s.warning);
    const cut = (d?.sources ?? []).filter((s) => s.truncated && (!this.source || s.id === this.source));
    const notes = [
      found.length > rows.length && `Showing ${rows.length} of ${found.length}: narrow the filter.`,
      cut.length && `Not everything was fetched from ${cut.map((s) => s.name).join(", ")}: raise "limit" or narrow the query.`,
    ].filter(Boolean);
    const header = h_flex().flex_none().gap(12).items_center().px(16).py(8).border_b(1).border_color(t.border)
      .child(div().text_size(12).text_color(t.muted).child(d ? "updated " + ago(d.generated) : this.loading ? "loading…" : "not fetched yet"))
      .child(div().flex_1())
      .child(button("past", "Past runs…", () => this.pastRuns(), t))
      .child(button("connect", "Connect…", (_e, cx) => { this.connecting = !this.connecting; cx.notify(); }, t, this.connecting ? "on" : ""))
      .child(button("refresh", this.refreshing ? "Refreshing…" : "Refresh", (_e, cx) => cx.spawn(async (cx) => this.refresh(cx)), t));
    const pick = (id) => (_e, cx) => { this.source = id; this.scroll.scroll_to_item(0); cx.notify(); };
    const bar = h_flex().gap(8).items_center().px(16).py(8).border_b(1).border_color(t.border)
      .child(button("src-all", "All " + (d?.issues.length ?? 0), pick(null), t, this.source ? "" : "on"))
      .children((d?.sources ?? []).map((s) => button("src-" + s.id, `${s.name} ${s.count}`, pick(s.id), t, this.source === s.id ? "on" : "")))
      .child(div().flex_1().min_w(120).on_mouse_down("left", stop)
        .child(Input.new(this.filter).w_full().h(28).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground)));
    const projects = this.projects(), only = shownProjects(this.picked, this.here, projects);
    const chips = h_flex().flex_none().flex_wrap().gap(6).items_center().px(16).py(8).border_b(1).border_color(t.border)
      .child(button("project-all", "All projects", (_e, cx) => this.pickProject(null, cx), t, only ? "" : "on"))
      .children(projects.map((p) => button("project-" + p.key, `${p.label} ${p.count}`, (_e, cx) => this.pickProject(p.key, cx), t, only?.includes(p.key) ? "on" : "")));
    const empty = this.refreshing ? "Asking your issue trackers…" : this.loading ? "Loading…" : only && !this.filter.value().trim() ? (failed.length || warned.length ? "No issues to show." : "No open issues in this project.") : d?.issues.length ? "Nothing matches." : "No open issues.";
    return v_flex().size_full().min_h(0)
      .child(header)
      .when(this.connecting, (el) => el.child(h_flex().gap(8).items_center().px(16).py(8).border_b(1).border_color(t.border)
        .child(div().text_size(12).text_color(t.muted).child("Sign in with OAuth, in a terminal tab:"))
        .children(PROVIDERS.map(([id, name]) => button("connect-" + id, name, (_e, cx) => cx.spawn(async (cx) => this.connect(id, name, cx)), t)))))
      .child(bar)
      .when(projects.length > 1, (el) => el.child(chips))
      .children([this.error, ...warned.map((s) => `${s.name}: ${s.warning}`), ...failed.map((s) => `${s.name}: ${s.error}` + (s.count ? ` (showing issues from ${s.fetched ? ago(s.fetched) : "before"})` : ""))].filter(Boolean)
        .map((text, i) => div().id("error-" + i).flex_none().px(16).py(6).text_size(12).bg(t.raised).text_color(t.blocked).child(text)))
      .child(h_flex().flex_1().min_h(0).items_stretch().on_mouse_down("left", stop)
        .child(v_flex().w(380).flex_none().min_h(0).border_r(1).border_color(t.border)
          .child(v_flex().id("list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
            .children(rows.length ? rows.map((x) => this.row(t, x)) : [div().p(16).text_color(t.muted).child(empty)]))
          .children(notes.map((n, i) => div().id("note-" + i).flex_none().px(12).py(6).text_size(11.5).text_color(t.muted).child(n))))
        .child(this.form ? div().id("start-work").flex_1().min_w(0).min_h(0).bg(t.background).child(this.form.render(t))
          : div().id("detail").flex_1().min_w(0).min_h(0).bg(t.background).overflow_y_scrollbar()
          .child(this.detail(t, found.find((x) => x.key === this.selected)))));
  }
}
