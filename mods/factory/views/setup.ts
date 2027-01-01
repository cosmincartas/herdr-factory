// The Setup tab of a project: its name, its root workspace, where its issues come from, and Remove. It
// carries the changes out; main.ts draws the note of one that failed over the page, on both tabs.

import { div } from "gpui-kit";
import type { Context, NativeElement } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import type { InputState } from "gpui-base";
import { pickFolder } from "herdr";
import type { Machines } from "../data/machines.ts";
import type { Store } from "../data/store.ts";
import { addSource, mainRemote, mismatch, remove, removeSource, rename, setRoot } from "../logic/projects.ts";
import type { Project, Repo, Repository, Source } from "../logic/projects.ts";
import { choiceList, field } from "./ui.ts";
import type { Keyboard } from "./ui.ts";
import { button, errorLine, warnLine, heading, tilde } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

const KINDS: [Source, string][] = [["github", "GitHub repositories"], ["jira", "Jira projects"]];

const section = (t: Theme, title: string) => v_flex().flex_none().gap(6)
  .child(heading(t, title).flex_none());

/** The Change… list: why the last choice was refused. */
type Choice = { error: string };
type Loaded = ReturnType<Machines["at"]>;
/** What the page gets from the screen. */
type Deps = {
  keyboard: Keyboard;
  machines: Machines;
  page: () => string | null; // the shown page's id: a change and its note are for that one
  project: () => Project | null;
  sync: () => void; // after a change was written
  issues: (cx: Context, m: Loaded) => Promise<void>; // and then its issues: other sources, another list
};

/** What the page knows, does and draws. */
export class Setup {
  declare d: Deps;
  declare choice: Choice | null;
  declare removing: boolean;
  declare note: { page: string | null; text: string } | null;
  declare picking: boolean;
  declare named: string | null;
  declare name: InputState;
  declare github: InputState;
  declare jira: InputState;
  declare root: InputState;

  constructor(d: Deps) {
    this.d = d;
    this.choice = null; // the open choice list of Change…: { error }
    this.removing = false; // the remove question is open
    this.note = null; // { page, text }: why the last action failed
    this.picking = false; // a picked repository or folder is being looked at or saved
    this.named = null; // the shown project's name as the name field last saw it
    this.name = d.keyboard.input("Name", (cx) => this.rename(cx));
    this.github = d.keyboard.input("owner/repo", (cx) => this.add("github", cx));
    this.jira = d.keyboard.input("KEY", (cx) => this.add("jira", cx));
    this.root = d.keyboard.input("/home/you/code/app", (cx) => this.useTyped(cx)); // Change…: a folder of another machine
  }

  /** The machine of the shown page's project; null: this computer. */
  machine() { return this.d.project()?.machine ?? null; }

  /** That machine's projects. */
  get store() { return this.d.machines.at(this.machine()).store; }

  /** After the projects changed: the shown one may have another name. A typed name stays. */
  sync() {
    if (this.store.error) this.choice = null;
    const project = this.d.project();
    if (!project || project.name === this.named) return;
    if (this.named === null || this.name.value() === this.named) this.name.set_value(project.name);
    this.named = project.name;
  }

  /** The screen goes to another page. */
  left() {
    this.named = null; // another project: its own name fills the field
  }

  /** At every change of page or tab. */
  forget() {
    this.choice = null;
    this.removing = false;
    this.github.set_value("");
    this.jira.set_value("");
    this.root.set_value("");
  }

  /** Change…'s list stays, as a new one: a pick that git is still looking at is dropped. */
  renew() {
    if (this.choice) this.choice = { ...this.choice };
  }

  /** One step of Escape: a field, the choice list, then the remove question. → whether it took it. */
  escape(): boolean {
    const kb = this.d.keyboard;
    if (kb.reset(this.name, this.d.project()?.name ?? "") || kb.reset(this.github) || kb.reset(this.jira) || kb.reset(this.root)) return true;
    if (this.choice) { this.choice = null; kb.leave(); return true; }
    if (this.removing) { this.removing = false; kb.leave(); return true; }
    return false;
  }

  // ---------- changes ----------

  /** Writes a change to the shown project: `op(id)`. `done` runs when it worked; why it didn't is shown on this page. */
  apply(op: (id: string) => Parameters<Store["change"]>[0], cx: Context, done?: () => void) {
    const page = this.d.page(), m = this.d.machines.at(this.machine());
    this.note = null;
    cx.spawn(async (cx) => {
      const r = await m.store.change(op(m.store.idIn(page)));
      if (r.error) this.note = { page, text: r.error };
      this.d.sync();
      if (!r.error) done?.();
      cx.notify();
      await this.d.issues(cx, m); // other sources: another list
    });
  }

  /** What a field submits. It is changed after saving only when it still shows that, in the same project. */
  submitted(field: InputState) {
    const id = this.d.page(), text = field.value();
    return { text, unchanged: () => this.d.page() === id && field.value() === text };
  }

  rename(cx: Context) {
    const { text, unchanged } = this.submitted(this.name);
    this.apply((own) => rename(own, text), cx, () => { if (unchanged()) this.name.set_value(this.d.project().name); });
  }

  add(kind: Source, cx: Context) {
    const { text, unchanged } = this.submitted(this[kind]);
    this.apply((own) => addSource(own, kind, text), cx, () => { if (unchanged()) this[kind].set_value(""); });
  }

  drop(kind: Source, name: string, cx: Context) { this.apply((own) => removeSource(own, kind, name), cx); }

  askRemove(cx: Context) { this.d.keyboard.leave(); this.choice = null; this.removing = true; cx.notify(); }

  keepProject(cx: Context) { this.removing = false; this.d.keyboard.leave(); cx.notify(); }

  removeProject(cx: Context) {
    this.removing = false;
    this.apply(remove, cx);
  }

  /** Change…: the list of folders for the root. */
  choose(cx: Context) {
    this.d.keyboard.leave();
    this.removing = false;
    this.note = null;
    this.choice = { error: "" };
    cx.notify();
  }

  cancelChoice(cx: Context) { this.choice = null; this.d.keyboard.leave(); cx.notify(); }

  refuse(ask: Choice, page: string | null, text: string) {
    if (this.choice === ask) ask.error = text;
    else this.note = { page, text };
  }

  pick(repo: Repository, cx: Context) { this.select(this.choice, async () => repo.folder, cx, repo); }

  browse(cx: Context) {
    this.select(this.choice, async () => {
      const folder = await pickFolder({ prompt: "Use this folder" }).catch((): null => null);
      this.d.keyboard.leave();
      return folder;
    }, cx);
  }

  /** The folder that was typed in the choice list. */
  useTyped(cx: Context) {
    const typed = this.root.value().trim();
    if (this.choice && typed) this.select(this.choice, async () => typed, cx);
  }

  /**
   * One choice at a time: another one is refused until this one is saved. `ask`: the choice list it was made
   * in. `find` gives its folder, null for none. `picked`: its repository, for a listed one.
   */
  select(ask: Choice, find: () => Promise<string | null>, cx: Context, picked: Repo | null = null) {
    if (this.picking) return;
    this.picking = true;
    ask.error = "";
    this.note = null;
    const page = this.d.page(), m = this.d.machines.at(this.machine());
    cx.spawn(async (cx) => {
      try { await this.take(ask, page, m.store, find, picked); }
      finally { this.picking = false; cx.notify(); }
      await this.d.issues(cx, m);
    });
    cx.notify();
  }

  /** Has git look at the choice now, then makes it the root. */
  async take(ask: Choice, page: string | null, store: Store, find: () => Promise<string | null>, picked: Repo | null) {
    const folder = await find();
    if (!folder) return;
    const cancelled = () => this.choice !== ask;
    if (cancelled()) return;
    const { repo, why } = await store.chosen(folder);
    if (cancelled()) return;
    if (!repo) return this.refuse(ask, page, `${tilde(folder, store.machine)}: ${why}`);
    // Without its own .git, a listed folder may answer with a repository around it.
    if (picked && repo.key !== picked.key) return this.refuse(ask, page, `${tilde(folder, store.machine)}: It is no longer a repository of its own.`);
    store.keep(repo);
    const r = await store.change(setRoot(store.idIn(page), repo), { roots: true });
    if (r.error) this.refuse(ask, page, r.error);
    else if (this.choice === ask) this.choice = null;
    this.d.sync();
  }

  // ---------- drawing ----------

  choices(t: Theme) {
    const machine = this.machine();
    return choiceList(t, {
      title: "Change the root workspace",
      machine, input: this.root, typing: this.d.keyboard.typing === this.root, name: "root",
      repos: this.d.machines.repos(machine),
      error: this.choice.error,
      busy: this.picking,
      onPick: (repo, cx) => this.pick(repo, cx),
      onFolder: (cx) => this.browse(cx),
      onTyped: (cx) => this.useTyped(cx),
      onCancel: (_e, cx) => this.cancelChoice(cx),
    });
  }

  workspace(t: Theme, project: Project) {
    const found = this.store.seen.get(project.root), remote = found?.repo ? mainRemote(found.repo.remotes) : null;
    return section(t, "Root workspace")
      .child(h_flex().flex_none().gap(8).items_center()
        .child(v_flex().flex_1().min_w(0)
          .child(div().id("root-folder").truncate().child(tilde(project.root, project.machine)))
          .child((found?.problem ? errorLine(t, found.why, true)
            : div().truncate().text_color(t.muted).child(!found ? "Looking…" : remote ? `${remote.name}  ${remote.url}` : "No remote.")).id("root-remote").text_size(12)))
        .child(button("root-change", "Change…", (_e, cx) => this.choose(cx), t)))
      .when(!!this.choice, (el) => el.child(this.choices(t)));
  }

  sources(t: Theme, project: Project, [kind, title]: [Source, string]) {
    return section(t, title)
      .children(project[kind].map((name) => h_flex().id(`${kind}-${name}`).flex_none().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().child(name))
        .child(button(`${kind}-remove-${name}`, "Remove", (_e, cx) => this.drop(kind, name, cx), t))))
      .child(h_flex().flex_none().gap(8).items_center()
        .child(field(t, `${kind}-field`, this[kind], this.d.keyboard.typing === this[kind]))
        .child(button(`${kind}-add`, "Add", (_e, cx) => this.add(kind, cx), t)));
  }

  warning(t: Theme, project: Project) {
    const repo = this.store.seen.get(project.root)?.repo;
    if (!repo || !mismatch(project.github, repo.remotes)) return null;
    const remotes = repo.remotes.map((r) => `${r.name} (${r.url})`).join(", ");
    return warnLine(t, `None of the GitHub repositories (${project.github.join(", ")}) matches a remote of the root: ${remotes || "it has no remotes"}.`)
      .id("warning").flex_none().p(10).rounded(8).border(1).border_color(t.border).text_size(12);
  }

  removal(t: Theme, project: Project): NativeElement {
    if (!this.removing) return h_flex().flex_none().child(button("remove", "Remove project", (_e, cx) => this.askRemove(cx), t));
    return v_flex().id("remove-question").flex_none().gap(8).p(10).rounded(8).border(1).border_color(t.border)
      .child(div().text_size(15).child(`Remove "${project.name}"? The Factory only forgets it: no folder, space or login is touched.`))
      .child(h_flex().flex_none().gap(8)
        .child(button("remove-yes", "Remove", (_e, cx) => this.removeProject(cx), t))
        .child(button("remove-no", "Keep", (_e, cx) => this.keepProject(cx), t, { primary: true })));
  }

  draw(t: Theme, project: Project): NativeElement {
    const warn = this.warning(t, project);
    return v_flex().id("setup").flex_1().min_h(0).gap(18).py(14).overflow_y_scrollbar()
      .child(section(t, "Name").child(h_flex().flex_none().gap(8).items_center()
        .child(field(t, "name-field", this.name, this.d.keyboard.typing === this.name))
        .child(button("rename", "Rename", (_e, cx) => this.rename(cx), t))))
      .child(this.workspace(t, project))
      .when(!!warn, (el) => el.child(warn))
      .children(KINDS.map((kind) => this.sources(t, project, kind)))
      .child(this.removal(t, project));
  }
}
