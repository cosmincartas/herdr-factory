// The Factory screen: covers the whole window. A side menu has the Dashboard (views/dashboard-tab.ts: every
// factory run), the projects, and at its foot Connections (views/connections.ts)
// and Configuration (views/configuration.ts); a project has the tabs Issues and Setup (views/setup.ts). The Factory button in the tab row (mods/factory-tabs)
// opens it with mod.open, and From an issue… of New space (mods/issues) with { project: "here" }: on
// the current space's project. The X and Escape close it; Escape first leaves a text field, the choice
// list or the remove question, closes a run's details, or clears the search.
// The projects of other machines that have herdr-factory come after this computer's (data/machines.ts).
// The Issues tab is in views/issue-tab.ts, and takes keys of its own. A dialog, Add a project (views/add-project.ts)
// or Start work (views/start-work.ts), lies over the whole screen and takes the keys and Escape before
// anything else; in Start work, Escape closes its branch list (views/start-from.ts) first.

import { View, div, svg } from "gpui-kit";
import type { AsyncContext, Context, Element, FocusHandle, KeyEvent, Modifiers, NativeElement, Task } from "gpui-kit";
import { h_flex, v_flex, InputState, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { checking, closeOverlay, openOverlay, panes, pickFolder, props, spaces, theme, window } from "herdr";
import type { Project, Repo, Repository, Source } from "./logic/projects.ts";
import { addProject } from "./views/add-project.ts";
import { CONFIGURATION, configurationPage, Gates } from "./views/configuration.ts";
import { CONNECTIONS, connectionsPage, LOGIN_FIELDS, Logins } from "./views/connections.ts";
import type { Provider, Unit } from "../../shared/issues/contract.ts";
import { needing } from "./logic/dashboard.ts";
import type { Entry } from "./logic/dashboard.ts";
import { dashboardTab, keepRun, loadRun, refilter, runKey, runsOf } from "./views/dashboard-tab.ts";
import { issueKey, issueTab, readComments } from "./views/issue-tab.ts";
import { counts } from "./logic/issues.ts";
import { Machines, openFolders } from "./data/machines.ts";
import type { Store } from "./data/store.ts";
import { addSource, remove, removeSource, rename, setRoot } from "./logic/projects.ts";
import { machineOf, placeOf } from "../../shared/runs/state.ts";
import { RunDetail } from "../../shared/runs/detail.ts";
import { join, reached, refresh, runsNow } from "../../shared/runs/store.ts";
import { errorLine, filled, heading, machineChip, openTerminal } from "../../shared/runs/ui.ts";
import type { Theme } from "../../shared/runs/ui.ts";
import type { StartFrom } from "./views/start-from.ts";
import { setup } from "./views/setup.ts";
import { goThere, startWork } from "./views/start-work.ts";
import { button, choiceList, square, stop, tilde } from "./views/ui.ts";
import type { FieldName } from "./views/ui.ts";

const REFRESH_MS = 10000, TICK_MS = 30e3;
const TABS = [["issues", "Issues"], ["setup", "Setup"]];
const ABOUT = "A project is one repository, its root workspace, and the places its issues come from: GitHub repositories and Jira projects.";

/** What lies over the screen and takes its keys: Add a project or Start work. */
type Dialog = {
  key(e: KeyEvent, cx: Context): void; escape(cx: Context): void; submit?(cx: Context): void; render(t: Theme): NativeElement;
  from?: StartFrom; // Start work's
  anyPage?: boolean; // it isn't the shown project's
};
/** The Change… list: why the last choice was refused. */
type Choice = { error: string };
type Loaded = ReturnType<Machines["at"]>;

const isLogin = (name: FieldName): name is "site" | "email" | "token" => LOGIN_FIELDS.includes(name);

/** The repositories the runs of a machine were made from. */
const runRepos = (machine: string | null) => (runsNow() ?? []).filter((r) => (r.machine ?? null) === machine).map((r) => r.repo).filter(Boolean);

export default class Factory extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare focus: FocusHandle;
  declare machines: Machines;
  declare page: string | null;
  declare tab: string;
  declare landing: boolean;
  declare editing: FieldName | null;
  declare choosing: Choice | null;
  declare removing: boolean;
  declare note: { page: string | null; text: string } | null;
  declare picking: boolean;
  declare named: string | null;
  declare fields: Record<FieldName, InputState>;
  declare logins: Logins;
  declare gates: Gates;
  declare closed: boolean;
  declare filters: { provider: Provider | null; sort: string; mine: boolean };
  declare selected: string | null;
  declare dialog: Dialog | null;
  declare fromScroll: VirtualListScrollHandle;
  declare listScroll: ScrollHandle;
  declare detailScroll: ScrollHandle;
  declare runFilters: { machine: string | null; project: string | null; runbook: string | null };
  declare runAll: boolean;
  declare runSelected: string | null;
  declare runOpened: boolean;
  declare choiceOpen: string | null;
  declare runPairScroll: ScrollHandle;
  declare runBoardScroll: ScrollHandle;
  declare runScrolls: Record<Entry["group"], ScrollHandle>;
  declare runDetailScroll: ScrollHandle;
  declare runDetail: RunDetail;
  declare poll?: Task;
  declare tick?: Task;

  init(_props: unknown, cx: AsyncContext) {
    this.focus = cx.focus_handle();
    this.machines = new Machines();
    this.page = null; // a project's id, CONNECTIONS or CONFIGURATION; null: the Dashboard
    this.tab = "issues";
    this.landing = props()?.project === "here"; // the current space's project is still to be shown
    this.editing = null; // the name (in `fields`) of the text field that has the keyboard
    this.choosing = null; // the open choice list of Change…: { error }
    this.removing = false; // the remove question is open
    this.note = null; // { page, text }: why the last action failed
    this.picking = false; // a picked repository or folder is being looked at or saved
    this.named = null; // the shown project's name as the name field last saw it
    this.fields = {
      name: this.textField("name", "Name"), github: this.textField("github", "owner/repo"), jira: this.textField("jira", "KEY"),
      search: this.textField("search", "Search title, reference, label, person, status…"), runs: this.textField("runs", "Search runs"),
      from: this.textField("from", "Filter branches"), // the Start work dialog's list
      root: this.textField("root", "/home/you/code/app"), // Change… and the Add a project dialog: a folder of
      folder: this.textField("folder", "/home/you/code/app"), // another machine
      site: this.textField("site", "https://acme.atlassian.net"), email: this.textField("email", "you@example.com"), token: this.textField("token", "API token"),
    };
    this.fields.token.set_masked(true);
    this.logins = new Logins(this);
    this.gates = new Gates(this);
    this.closed = false;
    this.filters = { provider: null, sort: "recent", mine: false };
    this.selected = null; // the selected issue's key
    this.dialog = null; // the open dialog: Add a project or Start work
    this.fromScroll = VirtualListScrollHandle.new(); // the Start work dialog's branch list
    this.listScroll = ScrollHandle.new();
    this.detailScroll = ScrollHandle.new();
    this.fields.search.on("change", (_e, cx) => { this.listScroll.scroll_to_item(0); cx.notify(); });
    this.runFilters = { machine: null, project: null, runbook: null }; // null: all
    this.runAll = false; // Ended shows all of its runs
    this.runSelected = null; // the selected run's id
    this.runOpened = false; // its details just opened: the board's next size brings it back into view
    this.choiceOpen = null; // the open choice above the board: "machine" or "project"
    this.runPairScroll = ScrollHandle.new(); // the board and the details beside it
    this.runBoardScroll = ScrollHandle.new();
    this.runScrolls = { needs: ScrollHandle.new(), working: ScrollHandle.new(), ready: ScrollHandle.new(), ended: ScrollHandle.new() };
    this.runDetailScroll = ScrollHandle.new();
    this.runDetail = new RunDetail(
      (terminal) => this.answerRun(terminal),
      (to) => goThere(this, to));
    this.fields.runs.on("change", (_e, cx) => refilter(this, cx));
    this.fields.from.on("change", (_e, cx) => this.dialog?.from?.typed(this.fields.from.value(), cx));
    // Herdr's dialog takes Escape before a key handler sees it: a binding of our own, deeper in, comes first.
    cx.bind_keys([{ keystroke: "escape", action: "factory_escape", context: "Factory" }]);
    if (checking()) return;
    this.focus.focus();
    cx.spawn(async (cx) => this.refresh(cx, true));
    refresh(); // the Dashboard's runs, as in go()
    this.poll = cx.timer.every(REFRESH_MS, (cx) => { if (window()?.visible) cx.spawn(async (cx) => this.refresh(cx)); });
    // Time passes without an event: how long a run has taken, one that turns out to wait, the size of its changes.
    this.tick = cx.timer.every(TICK_MS, (cx) => {
      if (!window()?.visible || !runsNow()?.length) return;
      loadRun(this, cx);
      cx.notify();
    });
    join(cx, (cx) => {
      for (const m of this.machines.ready()) {
        if (m.name && !m.store.loaded) cx.spawn(async (cx) => this.refreshAt(m, cx)); // its runs just came
        else cx.spawn(async (cx) => this.look(m, runRepos(m.name), cx));
      }
      keepRun(this); // on every page: a chosen runbook that this list no longer has is let go
      loadRun(this, cx);
    });
  }

  textField(name: FieldName, placeholder: string) {
    const state = InputState.new({ value: "", placeholder });
    state.on("focus", (_e, cx) => { this.editing = name; cx.notify(); });
    state.on("blur", (_e, cx) => { if (this.editing === name) this.editing = null; cx.notify(); });
    state.on("submit", (_e, cx) => this.submit(name, cx));
    return state;
  }

  // ---------- what there is ----------

  /** The machine of the shown page's project; null: this computer. */
  machine() { return this.project()?.machine ?? null; }

  /** That machine's projects, issues and comments. */
  get store() { return this.machines.at(this.machine()).store; }
  get issues() { return this.machines.at(this.machine()).issues; }
  get comments() { return this.machines.at(this.machine()).comments; }

  /** Reads the projects again and has git look at the folders that are new, on every machine by itself: a connection can be slow. */
  async refresh(cx: Context, first = false) {
    if (this.page === CONFIGURATION) this.gates.check(cx); // another window may have switched one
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
      keepRun(this); // its project may be another one now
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
    const changed = await issues.load(store.projects);
    readComments(this, cx);
    if (changed || (this.page && this.tab === "issues")) cx.notify(); // the ages move on
    if (!store.error && !this.closed && issues.due(store.projects)) await issues.refresh(store.projects, () => this.redrawIssues(cx));
  }

  /** After the list was or is being fetched, or a tab was chosen: the open issue may have changed. */
  redrawIssues(cx: Context) {
    readComments(this, cx);
    cx.notify();
  }

  fetchIssues(cx: Context) {
    const { store, issues } = this;
    if (store.error || !reached(store.machine)) return;
    cx.spawn(async (cx) => issues.refresh(store.projects, () => this.redrawIssues(cx)));
  }

  reconnect(unit: Unit, cx: Context) {
    cx.spawn(async (cx) => {
      if (await this.issues.reconnect(unit)) this.dismiss(); // the screen covers the terminal
      else cx.notify();
    });
  }

  project() { return this.machines.projects().find((p) => p.id === this.page) ?? null; }

  /** After the projects changed: the shown one may be gone, or have another name. A typed name stays. */
  sync() {
    if (this.store.error) this.choosing = null;
    // A removed project's id can go to a new one, which mustn't start out chosen. A file that can't be read removed nothing.
    const chosen = this.runFilters.project;
    if (chosen && !this.machines.at(machineOf(chosen)).store.error && !this.machines.projects().some((p) => p.id === chosen)) this.runFilters.project = null;
    keepRun(this);
    const project = this.project();
    if (!project) {
      if ([null, CONNECTIONS, CONFIGURATION].includes(this.page)) return;
      const { dialog } = this;
      this.go(null); // closes the dialog: Start work was for that project
      if (dialog?.anyPage) this.dialog = dialog;
      return;
    }
    if (project.name === this.named) return;
    if (this.named === null || this.fields.name.value() === this.named) this.fields.name.set_value(project.name);
    this.named = project.name;
  }

  /** The repositories of a machine's open spaces, by name. */
  openRepos(machine: string | null) {
    const { store, folders } = this.machines.at(machine), found = folders.map((f) => store.seen.get(f)?.repo).filter(Boolean);
    return [...new Map(found.map((r) => [r.key, r])).values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---------- moving around ----------

  /** Takes the keyboard out of a text field: Escape then works on the screen. */
  leave() {
    this.editing = null;
    this.focus.focus();
  }

  go(page: string | null, tab = "issues") {
    this.landing = false;
    this.leave();
    if (page !== this.page) {
      this.named = null; // another project: its own name fills the field
      this.fields.search.set_value("");
      this.filters.provider = null;
      this.selected = null;
      this.runSelected = null;
      this.runAll = false;
      this.choiceOpen = null;
      this.comments.stop(); // the page's before this one
      this.listScroll.scroll_to_item(0);
    }
    // The Dashboard loads: removing a worktree changes no file of its run, so the store doesn't see it by itself.
    if (page === null) refresh();
    this.page = page;
    this.tab = tab;
    if (tab !== "issues") this.comments.stop(); // nobody looks at the issue
    this.dialog = null;
    this.choosing = null;
    this.removing = false;
    this.fields.github.set_value("");
    this.fields.jira.set_value("");
    this.fields.root.set_value("");
    this.fields.token.set_value("");
    this.logins.forget();
    this.gates.forget();
    this.sync();
  }

  show(page: string | null, cx: Context) {
    this.go(page);
    if (page === CONNECTIONS) this.logins.check(cx);
    if (page === CONFIGURATION) this.gates.check(cx);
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
    this.fields.token.set_value("");
    this.poll?.cancel();
    this.tick?.cancel();
    this.comments.stop();
  }

  /** Change…: the list of folders for the root. */
  choose(cx: Context) {
    this.landing = false;
    this.leave();
    this.removing = false;
    this.note = null;
    this.choosing = { error: "" };
    cx.notify();
  }

  cancelChoice(cx: Context) { this.choosing = null; this.leave(); cx.notify(); }

  askRemove(cx: Context) { this.leave(); this.choosing = null; this.removing = true; cx.notify(); }

  /** To the terminal that waits for the person: the screen covers it. */
  answerRun(terminal: string) {
    this.dismiss();
    openTerminal(terminal);
  }

  keepProject(cx: Context) { this.removing = false; this.leave(); cx.notify(); }

  closeDialog(cx: Context) { this.dialog = null; this.leave(); cx.notify(); }

  /** Escape: closes the dialog's list, or the dialog unless it is starting or saving; else an open choice; else leaves the text field, the choice list or the remove question, closes a run's details or clears the search; else closes the screen. */
  escape(cx: Context): void {
    if (this.dialog) return this.dialog.escape(cx);
    this.fields.token.set_value("");
    if (this.choiceOpen) this.choiceOpen = null;
    else if (this.editing) {
      this.fields[this.editing].set_value(this.editing === "name" ? this.project()?.name ?? "" : "");
      this.leave();
    } else if (this.choosing) return this.cancelChoice(cx);
    else if (this.removing) return this.keepProject(cx);
    else if (this.page === null && this.runSelected) this.runSelected = null;
    else if (this.page === null && this.fields.runs.value()) this.fields.runs.set_value("");
    else if (this.tab === "issues" && this.project() && this.fields.search.value()) this.fields.search.set_value("");
    else return this.dismiss();
    cx.notify();
  }

  key(e: KeyEvent, cx: Context) {
    const project = this.project(), m: Partial<Modifiers> = e.modifiers ?? {};
    if (this.dialog) {
      if (!(m.control || m.alt || m.platform || m.shift)) this.dialog.key(e, cx);
      return;
    }
    if (this.editing || this.choosing || this.removing) return;
    if (m.control || m.alt || m.platform || (m.shift && e.key !== "/")) return; // some layouts type / with shift
    if (project && this.tab === "issues") issueKey(this, project, e, cx);
    else if (this.page === null) runKey(this, e, cx);
  }

  // ---------- changes ----------

  /** Writes a change to the shown project: `op(id)`. `done` runs when it worked; why it didn't is shown on this page. */
  apply(op: (id: string) => Parameters<Store["change"]>[0], cx: Context, done?: () => void) {
    const { page } = this, m = this.machines.at(this.machine());
    this.note = null;
    cx.spawn(async (cx) => {
      const r = await m.store.change(op(m.store.idIn(page)));
      if (r.error) this.note = { page, text: r.error };
      this.sync();
      if (!r.error) done?.();
      cx.notify();
      await this.syncIssues(cx, m); // other sources: another list
    });
  }

  submit(name: FieldName, cx: Context): void {
    if (isLogin(name)) return this.logins.connect(cx);
    if (name === "from" || name === "folder") return this.dialog?.submit?.(cx);
    if (name === "root") return this.useTyped(cx);
    if (name === "search" || name === "runs") { this.leave(); return cx.notify(); } // nothing to store: the keys go to the list
    const id = this.page, field = this.fields[name], text = field.value();
    // A field is changed after saving only when it still shows what was submitted, in the same project.
    const unchanged = () => this.page === id && field.value() === text;
    if (name === "name") return this.apply((own) => rename(own, text), cx, () => { if (unchanged()) field.set_value(this.project().name); });
    this.apply((own) => addSource(own, name, text), cx, () => { if (unchanged()) field.set_value(""); });
  }

  drop(kind: Source, name: string, cx: Context) { this.apply((own) => removeSource(own, kind, name), cx); }

  removeProject(cx: Context) {
    this.removing = false;
    this.apply(remove, cx);
  }

  refuse(ask: Choice, page: string | null, text: string) {
    if (this.choosing === ask) ask.error = text;
    else this.note = { page, text };
  }

  pick(repo: Repository, cx: Context) { this.select(this.choosing, async () => repo.folder, cx, repo); }

  browse(cx: Context) {
    this.select(this.choosing, async () => {
      const folder = await pickFolder({ prompt: "Use this folder" }).catch((): null => null);
      this.leave();
      return folder;
    }, cx);
  }

  /** The folder that was typed in the choice list. */
  useTyped(cx: Context) {
    const typed = this.fields.root.value().trim();
    if (this.choosing && typed) this.select(this.choosing, async () => typed, cx);
  }

  /**
   * One choice at a time: another one is refused until this one is saved. `ask`: the choice list it was made
   * in. `find` gives its folder, null for none. `picked`: its repository, for a listed one.
   */
  select(ask: Choice, find: () => Promise<string | null>, cx: Context, picked: Repo | null = null) {
    if (this.picking) return;
    this.picking = true;
    this.landing = false;
    ask.error = "";
    this.note = null;
    const { page } = this, m = this.machines.at(this.machine());
    cx.spawn(async (cx) => {
      try { await this.take(ask, page, m.store, find, picked); }
      finally { this.picking = false; cx.notify(); }
      await this.syncIssues(cx, m);
    });
    cx.notify();
  }

  /** Has git look at the choice now, then makes it the root. */
  async take(ask: Choice, page: string | null, store: Store, find: () => Promise<string | null>, picked: Repo | null) {
    const folder = await find();
    if (!folder) return;
    const cancelled = () => this.choosing !== ask;
    if (cancelled()) return;
    const { repo, why } = await store.chosen(folder);
    if (cancelled()) return;
    if (!repo) return this.refuse(ask, page, `${tilde(folder, store.machine)}: ${why}`);
    // Without its own .git, a listed folder may answer with a repository around it.
    if (picked && repo.key !== picked.key) return this.refuse(ask, page, `${tilde(folder, store.machine)}: It is no longer a repository of its own.`);
    store.keep(repo);
    const r = await store.change(setRoot(store.idIn(page), repo), { roots: true });
    if (r.error) this.refuse(ask, page, r.error);
    else if (this.choosing === ask) this.choosing = null;
    this.sync();
  }

  // ---------- drawing ----------

  choices(t: Theme) {
    const machine = this.machine();
    return choiceList(t, {
      title: "Change the root workspace",
      machine, view: this, name: "root",
      repos: this.openRepos(machine),
      error: this.choosing.error,
      busy: this.picking,
      onPick: (repo, cx) => this.pick(repo, cx),
      onFolder: (cx) => this.browse(cx),
      onTyped: (cx) => this.useTyped(cx),
      onCancel: (_e, cx) => this.cancelChoice(cx),
    });
  }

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
        .when(this.machines.open().length > 0, (el) => el.child(button(t, "projects-add", "+", (_e, cx) => addProject(this, cx)))))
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
      .child(h_flex().flex_none().child(button(t, "empty-add", "+ Add a project", (_e, cx) => addProject(this, cx), true)));
  }

  content(t: Theme, project: Project | null, runs: Entry[]): Element {
    if (this.page === CONNECTIONS) return connectionsPage(this, t);
    if (this.page === CONFIGURATION) return configurationPage(this, t);
    if (!project) return dashboardTab(this, t, runs, this.noProjects() ? this.firstProject(t) : null);
    if (this.tab === "setup") return setup(this, t, project);
    return issueTab(this, t, project);
  }

  render() {
    // Herdr types theme()'s colors as any string; the elements take "#…" ones, which they are.
    const t = theme() as Theme, project = this.project(), runs = runsOf(this);
    const tab = ([id, label]: string[]) => div().id(`tab-${id}`).flex_none().px(10).py(4).rounded(6).cursor_pointer()
      .bg(this.tab === id ? t.selected : t.background).text_color(this.tab === id ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click((_e, cx) => this.showTab(id, cx)).child(label);
    const note = this.store.error || (this.note?.page === this.page ? this.note.text : "");
    const feet: Record<string, string> = { [CONNECTIONS]: "connections", [CONFIGURATION]: "configuration" };
    const foot = feet[this.page]; // a page of the menu's foot
    return h_flex().id("factory").relative().size_full().items_stretch().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.focus).key_context("Factory").on_action("factory_escape", (_e, cx) => this.escape(cx))
      .on_key_down((e, cx) => this.key(e, cx))
      .on_key_up(() => { if (this.dialog?.from) this.dialog.from.swallow = false; }) // the press is over
      .child(this.menu(t, needing(runs)))
      .child(v_flex().id(project ? `page-project-${project.id}` : foot ? "page-" + foot : "page-dashboard").flex_1().min_w(0).min_h(0).px(20)
        .child(h_flex().h(46).flex_none().gap(12).items_center()
          .child(div().min_w(0).truncate().text_size(20).font_semibold().child(project?.name ?? (foot ? foot[0].toUpperCase() + foot.slice(1) : "Dashboard")))
          .when(!!project?.machine, (el) => el.child(machineChip(t, project.machine)))
          .when(!!project, (el) => el.children(TABS.map(tab)))
          .child(div().flex_1())
          .when(!!project, (el) => el.child(button(t, "hunt", "Hunt for bugs…", (_e, cx) => startWork(this, project, null, cx), false, !reached(project.machine))))
          .when(this.page === null, (el) => el.child(button(t, "past-runs", "Past runs…", () => this.pastRuns())))
          .child(h_flex().id("close").size(28).mr(-8).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
            .accessibility_label("Close").tooltip("Close (Esc)").text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => this.dismiss()).child(svg("mods/factory-tabs/win-close.svg").size(16))))
        .when(!!note, (el) => el.child(errorLine(t, note).id("note").flex_none().pt(8)))
        .child(this.content(t, project, runs)))
      .when(!!this.dialog, (el) => el.child(this.dialog.render(t)));
  }
}
