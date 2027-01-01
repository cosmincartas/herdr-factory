// The Factory screen: covers the whole window. A side menu has the Dashboard (views/dashboard-tab.ts: every
// factory run), the projects, and at its foot Connections (views/connections.ts)
// and Configuration (views/configuration.ts); a project has the tabs Issues and Setup (views/setup.ts). The Factory button in the tab row (mods/factory-tabs)
// opens it with mod.open, and From an issue… of New space (mods/issues) with { project: "here" }: on
// the current space's project. The X and Escape close it; Escape first closes a list above the Dashboard's
// board, leaves a text field, the choice list or the remove question, closes a run's details, or clears the search.
// Each page and dialog is a class of views/ with its own state, which gets from here only what it names.
// The projects of other machines that have herdr-factory come after this computer's (data/machines.ts).
// The Issues tab is in views/issue-tab.ts, and takes keys of its own. A dialog, Add a project (views/add-project.ts)
// or Start work (views/start-work.ts), lies over the whole screen and takes the keys and Escape before
// anything else; in Start work, Escape closes its branch list (views/start-from.ts) first.

import { View, div, svg } from "gpui-kit";
import type { AsyncContext, Context, Element, KeyEvent, Modifiers, NativeElement, Task } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, openOverlay, panes, props, spaces, theme, window } from "herdr";
import type { Project } from "./logic/projects.ts";
import { AddProject } from "./views/add-project.ts";
import { Configuration, CONFIGURATION } from "./views/configuration.ts";
import { CONNECTIONS, Connections } from "./views/connections.ts";
import type { Issue } from "../../shared/issues/contract.ts";
import { needing } from "./logic/dashboard.ts";
import type { Entry } from "./logic/dashboard.ts";
import { Dashboard, runsOf } from "./views/dashboard-tab.ts";
import { Issues } from "./views/issue-tab.ts";
import { counts } from "./logic/issues.ts";
import { Machines, openFolders } from "./data/machines.ts";
import { placeOf } from "../../shared/runs/state.ts";
import { join, reached, refresh, runsNow } from "../../shared/runs/store.ts";
import { filled, machineChip } from "../../shared/runs/ui.ts";
import { Setup } from "./views/setup.ts";
import { StartWork } from "./views/start-work.ts";
import { Keyboard, square } from "./views/ui.ts";
import { button, errorLine, heading, stop } from "../../shared/ui/elements.ts";
import type { Theme } from "../../shared/ui/elements.ts";

const REFRESH_MS = 10000, TICK_MS = 30e3;
const TABS = [["issues", "Issues"], ["setup", "Setup"]];
const ABOUT = "A project is one repository, its root workspace, and the places its issues come from: GitHub repositories and Jira projects.";

/** What lies over the screen and takes its keys: Add a project or Start work. */
type Dialog = {
  key(e: KeyEvent, cx: Context): void; escape(cx: Context): void; draw(t: Theme): NativeElement;
  keyUp?(): void; // Start work's
  anyPage?: boolean; // it isn't the shown project's
};
type Loaded = ReturnType<Machines["at"]>;

/** The repositories the runs of a machine were made from. */
const runRepos = (machine: string | null) => (runsNow() ?? []).filter((r) => (r.machine ?? null) === machine).map((r) => r.repo).filter(Boolean);

export default class Factory extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare keyboard: Keyboard;
  declare machines: Machines;
  declare page: string | null;
  declare tab: string;
  declare landing: boolean;
  declare dashboard: Dashboard;
  declare issues: Issues;
  declare setup: Setup;
  declare connections: Connections;
  declare configuration: Configuration;
  declare closed: boolean;
  declare dialog: Dialog | null;
  declare poll?: Task;
  declare tick?: Task;

  init(_props: unknown, cx: AsyncContext) {
    this.keyboard = new Keyboard(cx.focus_handle());
    this.machines = new Machines();
    this.page = null; // a project's id, CONNECTIONS or CONFIGURATION; null: the Dashboard
    this.tab = "issues";
    this.landing = props()?.project === "here"; // the current space's project is still to be shown
    this.issues = new Issues({ keyboard: this.keyboard, machines: this.machines, project: () => this.project(),
      showing: () => !this.closed && this.tab === "issues", refresh: (cx) => this.refresh(cx), start: (project, issue, cx) => this.startWork(project, issue, cx),
      setup: (cx) => this.showTab("setup", cx), dismiss: () => this.dismiss() });
    this.setup = new Setup({ keyboard: this.keyboard, machines: this.machines, page: () => this.page, project: () => this.project(),
      sync: () => this.sync(), issues: (cx, m) => this.syncIssues(cx, m) });
    this.connections = new Connections({ keyboard: this.keyboard, closed: () => this.closed,
      showing: () => !this.closed && this.page === CONNECTIONS, dismiss: () => this.dismiss() });
    this.configuration = new Configuration({ closed: () => this.closed });
    this.closed = false;
    this.dialog = null; // the open dialog: Add a project or Start work
    this.dashboard = new Dashboard({ keyboard: this.keyboard, machines: this.machines,
      showing: () => !this.closed && this.page === null, stay: () => { this.landing = false; }, dismiss: () => this.dismiss() });
    // Herdr's dialog takes Escape before a key handler sees it: a binding of our own, deeper in, comes first.
    cx.bind_keys([{ keystroke: "escape", action: "factory_escape", context: "Factory" }]);
    if (checking()) return;
    this.keyboard.root.focus();
    cx.spawn(async (cx) => this.refresh(cx, true));
    refresh(); // the Dashboard's runs, as in go()
    this.poll = cx.timer.every(REFRESH_MS, (cx) => { if (window()?.visible) cx.spawn(async (cx) => this.refresh(cx)); });
    // Time passes without an event: how long a run has taken, one that turns out to wait, the size of its changes.
    this.tick = cx.timer.every(TICK_MS, (cx) => {
      if (!window()?.visible || !runsNow()?.length) return;
      this.dashboard.load(cx);
      cx.notify();
    });
    join(cx, (cx) => {
      for (const m of this.machines.ready()) {
        if (m.name && !m.store.loaded) cx.spawn(async (cx) => this.refreshAt(m, cx)); // its runs just came
        else cx.spawn(async (cx) => this.look(m, runRepos(m.name), cx));
      }
      this.dashboard.keep(); // on every page: a chosen runbook that this list no longer has is let go
      this.dashboard.load(cx);
    });
  }

  // ---------- what there is ----------

  /** The machine of the shown page's project; null: this computer. */
  machine() { return this.project()?.machine ?? null; }

  /** That machine's projects and comments. */
  get store() { return this.machines.at(this.machine()).store; }
  get comments() { return this.machines.at(this.machine()).comments; }

  /** Reads the projects again and has git look at the folders that are new, on every machine by itself: a connection can be slow. */
  async refresh(cx: Context, first = false) {
    if (this.page === CONFIGURATION) this.configuration.check(cx); // another window may have switched one
    await Promise.all(this.machines.ready().map((m) => this.refreshAt(m, cx, first && !m.name)));
  }

  async refreshAt(m: Loaded, cx: Context, first = false) {
    const changed = await m.store.read(), folders = openFolders(m.name);
    const moved = folders.join("\n") !== m.folders.join("\n");
    m.folders = folders;
    if (changed) this.sync();
    if (first && this.landing) cx.spawn(async (cx) => this.openHere(cx));
    if (changed || moved) cx.notify();
    cx.spawn(async (cx) => this.syncIssues(cx, m)); // beside git, which can be slow
    await this.look(m, [...m.store.projects.map((p) => p.root), ...folders, ...runRepos(m.name)], cx);
  }

  /** Has a machine's git look at the folders it hasn't seen, or couldn't. */
  async look({ store }: Loaded, folders: string[], cx: Context) {
    await Promise.all([...new Set(folders)].filter((f) => !store.seen.has(f) || store.seen.get(f).problem === "git").map(async (f) => {
      await store.known(f);
      this.dashboard.keep(); // its project may be another one now
      cx.notify();
    }));
  }

  /** Shows the project whose root is in the current space's repository, else the first one. */
  async openHere(cx: Context) {
    const space = spaces().find((s) => s.active), { store } = this.machines.at(space?.machine ?? null);
    const folder = space ? placeOf(space, panes()) : null;
    if (!store.loaded) await store.read();
    let text, projects;
    // A poll can bring another file while git looks: then the choice is made from that one.
    do {
      ({ text, projects } = store); // every read makes a new array, so the text tells a change
      if (folder && projects.length) await Promise.all([folder, ...projects.map((p) => p.root)].map((f) => store.known(f)));
    } while (this.landing && text !== store.text);
    if (!this.landing) return; // the person went elsewhere meanwhile
    this.landing = false;
    const key = folder && store.keyOf(folder), found = (key && projects.find((p) => store.keyOf(p.root) === key)) || this.machines.projects()[0];
    if (found) this.show(found.id, cx);
  }

  /** Shows what the issues file of a machine holds now, then fetches when that is too old. */
  async syncIssues(cx: Context, { store, issues }: Pick<Loaded, "store" | "issues"> = this.machines.at(this.machine())) {
    if (!store.loaded || store.error) return;
    const changed = await issues.load();
    this.issues.readComments(cx);
    if (changed || (this.page && this.tab === "issues")) cx.notify(); // the ages move on
    if (!store.error && !this.closed && issues.due(store.projects)) await issues.refresh(store.projects, () => this.redrawIssues(cx));
  }

  /** After the list was or is being fetched, or a tab was chosen: the open issue may have changed. */
  redrawIssues(cx: Context) {
    this.issues.readComments(cx);
    cx.notify();
  }

  project() { return this.machines.projects().find((p) => p.id === this.page) ?? null; }

  /** After the projects changed: the shown one may be gone, or have another name. A typed name stays. */
  sync() {
    this.setup.sync(); // a file that can't be read closes the choice list; the name follows the project's
    this.dashboard.sync();
    if (this.project() || [null, CONNECTIONS, CONFIGURATION].includes(this.page)) return;
    const { dialog } = this;
    this.go(null); // closes the dialog: Start work was for that project
    if (dialog?.anyPage) this.dialog = dialog;
  }

  // ---------- moving around ----------

  go(page: string | null, tab = "issues") {
    this.landing = false;
    this.keyboard.leave();
    if (page !== this.page) {
      this.setup.left();
      this.issues.left();
      this.dashboard.left();
      this.comments.stop(); // the page's before this one
    }
    // The Dashboard loads: removing a worktree changes no file of its run, so the store doesn't see it by itself.
    if (page === null) refresh();
    this.page = page;
    this.tab = tab;
    if (tab !== "issues") this.comments.stop(); // nobody looks at the issue
    this.dialog = null;
    this.setup.forget();
    this.connections.forget();
    this.configuration.forget();
    this.sync();
  }

  show(page: string | null, cx: Context) {
    this.go(page);
    if (page === CONNECTIONS) this.connections.shown(cx);
    if (page === CONFIGURATION) this.configuration.shown(cx);
    this.redrawIssues(cx); // also the way back from a project's Setup
  }

  showTab(tab: string, cx: Context) { this.go(this.page, tab); this.redrawIssues(cx); }

  dismiss() { const id = props()?.overlay; if (id) closeOverlay(id); }

  pastRuns() {
    this.dismiss(); // first: going to a run's space would leave the screen over it
    openOverlay({ mod: "runs", kind: "dialog", width: 0.8, height: 0.8, props: { part: "list" } });
  }

  /** Herdr calls this when the screen goes: the timers would go with it, so they end here. */
  close() {
    this.closed = true;
    this.dialog = null;
    this.connections.forgetToken();
    this.poll?.cancel();
    this.tick?.cancel();
    this.comments.stop();
  }

  closeDialog(cx: Context) { this.dialog = null; this.keyboard.leave(); cx.notify(); }

  addProject(cx: Context) {
    this.landing = false;
    this.keyboard.leave();
    this.setup.renew();
    const dialog: AddProject = new AddProject({ keyboard: this.keyboard, machines: this.machines, machine: this.machine(), showing: () => this.dialog === dialog,
      close: (cx) => this.closeDialog(cx), sync: () => this.sync(),
      added: (id, machine, cx) => { this.go(id, "setup"); cx.notify(); return this.syncIssues(cx, this.machines.at(machine)); } }); // go() closes the dialog
    this.dialog = dialog;
    cx.notify();
  }

  /** `issue` null: a hunt for bugs. */
  startWork(project: Project, issue: Issue | null, cx: Context) {
    this.keyboard.leave();
    const dialog: StartWork = new StartWork({ keyboard: this.keyboard, project, issue, showing: () => this.dialog === dialog,
      close: (cx) => this.closeDialog(cx), setup: (cx) => this.showTab("setup", cx), dismiss: () => this.dismiss() });
    this.dialog = dialog;
    cx.spawn(async (cx) => dialog.load(cx));
    cx.notify();
  }

  /** Escape: closes the dialog's list, or the dialog unless it is starting or saving; else an open choice; else leaves the text field, the choice list or the remove question, closes a run's details or clears the search; else closes the screen. */
  escape(cx: Context): void {
    if (this.dialog) return this.dialog.escape(cx);
    this.connections.forgetToken();
    // The first page that has a step takes it.
    if (this.dashboard.escape() || this.setup.escape() || this.issues.escape() || this.connections.escape()) cx.notify();
    else this.dismiss();
  }

  key(e: KeyEvent, cx: Context) {
    const m: Partial<Modifiers> = e.modifiers ?? {};
    if (this.dialog) {
      if (!(m.control || m.alt || m.platform || m.shift)) this.dialog.key(e, cx);
      return;
    }
    if (this.keyboard.typing) return;
    if (m.control || m.alt || m.platform || (m.shift && e.key !== "/")) return; // some layouts type / with shift
    if (this.project() && this.tab === "issues") this.issues.key(e, cx);
    else if (this.page === null) this.dashboard.key(e, cx);
  }

  // ---------- drawing ----------

  row(t: Theme, id: string, on: boolean, onClick: (e: unknown, cx: Context) => void) {
    return h_flex().id(id).h(30).px(8).gap(9).flex_none().items_center().rounded(7).cursor_pointer()
      .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", stop).on_click(onClick);
  }

  /** The projects of a machine in the menu; null: this computer's. */
  projectRows(t: Theme, machine: string | null): NativeElement[] {
    const { store: { projects }, issues } = this.machines.at(machine), open = counts(issues.data, projects);
    return projects.map((p) => this.row(t, `project-${p.id}`, this.page === p.id, (_e, cx) => this.show(p.id, cx))
      .child(square(p)).child(div().flex_1().min_w(0).truncate().child(p.name))
      .when(open.has(p.id), (el) => el.child(div().id(`count-${p.id}`).flex_none().text_size(12).child(String(open.get(p.id))))));
  }

  /** The other machines' projects, each under its machine's name. */
  farRows(t: Theme) {
    return this.machines.others().flatMap((name) => {
      const rows = this.projectRows(t, name), quiet = (id: string, text: string) => div().id(id).flex_none().px(8).py(4).text_size(12).text_color(t.muted).child(text);
      return [quiet("machine-" + name, name + (reached(name) ? "" : " · not reached")).pt(10),
        ...(rows.length || !this.machines.at(name).store.loaded ? rows : [quiet("machine-empty-" + name, "No projects yet.")])];
    });
  }

  menu(t: Theme, waiting: number) {
    const far = this.farRows(t);
    const list = v_flex().id("factory-menu").flex_1().min_h(0).px(8).pb(8).gap(2)
      .overflow_y_scrollbar()
      .child(h_flex().h(46).flex_none().px(8).items_center().font_semibold().child("Factory"))
      .child(this.row(t, "nav-dashboard", this.page === null, (_e, cx) => this.show(null, cx))
        .child(svg("mods/factory/dashboard.svg").size(15).flex_none()).child(div().flex_1().child("Dashboard"))
        .when(waiting > 0, (el) => el.child(filled(div().id("needs-count").flex_none().px(5).rounded(7).text_size(12).font_bold(), t).child(String(waiting)))))
      .child(h_flex().flex_none().px(8).pt(10).pb(2).items_center().justify_between()
        .child(heading(t, "Projects"))
        .when(this.machines.open().length > 0, (el) => el.child(button("projects-add", "+", (_e, cx) => this.addProject(cx), t))))
      .when(far.length > 0, (el) => el.child(div().id("machine-here").flex_none().px(8).py(4).text_size(12).text_color(t.muted).child("This computer")))
      .children(this.projectRows(t, null))
      .children(far);
    return v_flex().w(240).flex_none().min_h(0).bg(t.chrome).border_r(1).border_color(t.border)
      .child(list)
      .child(v_flex().flex_none().p(8).border_t(1).border_color(t.border)
        .child(this.row(t, "menu-connections", this.page === CONNECTIONS, (_e, cx) => this.show(CONNECTIONS, cx)).child("Connections"))
        .child(this.row(t, "menu-configuration", this.page === CONFIGURATION, (_e, cx) => this.show(CONFIGURATION, cx)).child("Configuration")));
  }

  noProjects() { const { store } = this.machines.at(null); return store.loaded && !store.error && !this.machines.projects().length; }

  /** The offer to add a project, which comes above the runs while there is none. */
  firstProject(t: Theme) {
    return v_flex().flex_none().gap(10).pb(10)
      .child(div().id("empty").flex_none().text_color(t.muted).child(ABOUT))
      .child(h_flex().flex_none().child(button("empty-add", "+ Add a project", (_e, cx) => this.addProject(cx), t, { primary: true })));
  }

  content(t: Theme, project: Project | null, runs: Entry[]): Element {
    if (this.page === CONNECTIONS) return this.connections.draw(t);
    if (this.page === CONFIGURATION) return this.configuration.draw(t);
    if (!project) return this.dashboard.draw(t, runs, this.noProjects() ? this.firstProject(t) : null);
    if (this.tab === "setup") return this.setup.draw(t, project);
    return this.issues.draw(t, project);
  }

  render() {
    // Herdr types theme()'s colors as any string; the elements take "#…" ones, which they are.
    const t = theme() as Theme, project = this.project(), runs = runsOf(this.machines);
    const tab = ([id, label]: string[]) => div().id(`tab-${id}`).flex_none().px(10).py(4).rounded(6).cursor_pointer()
      .bg(this.tab === id ? t.selected : t.background).text_color(this.tab === id ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click((_e, cx) => this.showTab(id, cx)).child(label);
    const note = this.store.error || (this.setup.note?.page === this.page ? this.setup.note.text : "");
    const feet: Record<string, string> = { [CONNECTIONS]: "connections", [CONFIGURATION]: "configuration" };
    const foot = feet[this.page]; // a page of the menu's foot
    return h_flex().id("factory").relative().size_full().items_stretch().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.keyboard.root).key_context("Factory").on_action("factory_escape", (_e, cx) => this.escape(cx))
      .on_key_down((e, cx) => this.key(e, cx))
      .on_key_up(() => this.dialog?.keyUp?.())
      .child(this.menu(t, needing(runs)))
      .child(v_flex().id(project ? `page-project-${project.id}` : foot ? "page-" + foot : "page-dashboard").flex_1().min_w(0).min_h(0).px(20)
        .child(h_flex().h(46).flex_none().gap(12).items_center()
          .child(div().min_w(0).truncate().text_size(20).font_semibold().child(project?.name ?? (foot ? foot[0].toUpperCase() + foot.slice(1) : "Dashboard")))
          .when(!!project?.machine, (el) => el.child(machineChip(t, project.machine)))
          .when(!!project, (el) => el.children(TABS.map(tab)))
          .child(div().flex_1())
          .when(!!project, (el) => el.child(button("hunt", "Hunt for bugs…", (_e, cx) => this.startWork(project, null, cx), t, { off: !reached(project.machine) })))
          .when(this.page === null, (el) => el.child(button("past-runs", "Past runs…", () => this.pastRuns(), t)))
          .child(h_flex().id("close").size(28).mr(-8).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
            .accessibility_label("Close").tooltip("Close (Esc)").text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => this.dismiss()).child(svg("mods/factory-tabs/win-close.svg").size(16))))
        .when(!!note, (el) => el.child(errorLine(t, note).id("note").flex_none().pt(8)))
        .child(this.content(t, project, runs)))
      .when(!!this.dialog, (el) => el.child(this.dialog.draw(t)));
  }
}
