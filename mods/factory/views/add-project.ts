// The Add a project dialog: the machine when there are several, a folder there, what git says about it, then
// the project. The folder is from the system's picker, on another machine an open space's or a typed one.
// main.ts opens it, draws it over the whole screen and gives it the keys.

import { div } from "gpui-kit";
import type { Context, KeyEvent, NativeElement } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import type { InputState } from "gpui-base";
import { pickFolder } from "herdr";
import type { Machines } from "../data/machines.ts";
import { errorLine, heading } from "../../../shared/runs/ui.ts";
import type { Theme } from "../../../shared/runs/ui.ts";
import { add, inFactory, mainGithub, taken } from "../logic/projects.ts";
import type { Change, Repository } from "../logic/projects.ts";
import { short } from "./start-from.ts";
import { button, choice, folderRows, stop, tilde } from "./ui.ts";
import type { Keyboard } from "./ui.ts";

/** What git says about a chosen folder, and whether it can be added. */
type Checked = { repo?: Repository; error?: string };

/** What the dialog gets from the screen. */
type Deps = {
  keyboard: Keyboard;
  machines: Machines;
  machine: string | null; // the shown project's, when it was opened: the first choice
  showing: () => boolean; // still the open dialog
  close: (cx: Context) => void;
  sync: () => void; // after a write that failed
  added: (id: string, machine: string | null, cx: Context) => Promise<void>; // the screen goes to the new project
};

export class AddProject {
  declare d: Deps;
  declare input: InputState; // the typed folder, of another machine
  declare machine: string | null;
  declare anyPage: boolean;
  declare folder: string | null;
  declare repo: Repository | null;
  declare error: string;
  declare looking: Promise<Checked> | null;
  declare picking: boolean;
  declare adding: boolean;
  declare writing: boolean;

  constructor(d: Deps) {
    this.d = d;
    const open = d.machines.open().map((m) => m.name);
    this.machine = open.includes(d.machine) ? d.machine : open[0]; // null: this computer
    this.input = d.keyboard.input("/home/you/code/app", (cx) => this.submit(cx));
    this.anyPage = true; // it isn't the page's project's: it stays when that goes
    this.folder = null; // the chosen one
    this.repo = null; // its repository, once it can be added
    this.error = "";
    this.looking = null; // the check of the newest choice
    this.picking = false; // the system's picker is open
    this.adding = false; // Add project was pressed
    this.writing = false; // the file is being written: too late to cancel
  }

  /** Still on the screen: an answer for a dialog that was closed, or opened again, is dropped. */
  shown() { return this.d.showing(); }

  get store() { return this.d.machines.at(this.machine).store; }

  /** Another machine: the folder was on the one before. */
  on(machine: string | null, cx: Context) {
    if (this.picking || this.adding || machine === this.machine) return;
    Object.assign(this, { machine, folder: null, repo: null, error: "", looking: null });
    this.input.set_value("");
    cx.notify();
  }

  async choose(cx: Context) {
    if (this.picking || this.adding) return;
    this.picking = true;
    cx.notify();
    const folder = await pickFolder({ prompt: "Use this folder" }).catch((): null => null);
    this.picking = false;
    if (!this.shown()) return;
    this.d.keyboard.leave(); // back from the picker
    cx.notify();
    if (folder) await this.use(folder, cx);
  }

  /** The typed folder that git hasn't looked at yet, or refused. */
  typed() {
    const typed = this.input.value().trim();
    return typed !== this.folder || this.error ? typed : "";
  }

  /** Enter in the field, or its button. */
  submit(cx: Context) {
    const typed = this.typed();
    if (typed && !this.adding) cx.spawn(async (cx) => this.use(typed, cx));
  }

  async use(folder: string, cx: Context) {
    this.folder = folder;
    this.repo = null;
    this.error = "";
    const look = (this.looking = this.check(folder));
    const { repo = null, error = "" } = await look;
    if (this.looking !== look || !this.shown()) return;
    this.looking = null;
    this.repo = repo;
    this.error = error;
    cx.notify();
  }

  /** What git says about the folder now, and whether a project has its repository. → { repo } or { error } */
  async check(folder: string): Promise<Checked> {
    const { store } = this;
    const { repo, why } = await store.chosen(folder);
    if (!repo) return { error: why };
    await Promise.all(store.projects.map((p) => store.known(p.root)));
    const other = taken(store.projects, (root) => store.keyOf(root), repo);
    return other ? { error: inFactory(other) } : { repo };
  }

  ready() { return Boolean(this.repo && !this.picking && !this.adding); }

  /** Git looks again, and the change reads the file again. */
  async add(cx: Context) {
    if (!this.ready()) return;
    const { store } = this;
    this.adding = true;
    this.error = "";
    cx.notify();
    const { repo, why } = await store.chosen(this.folder);
    if (!this.shown()) return;
    let r: Change = { error: why };
    if (repo) {
      store.keep(repo);
      const github = mainGithub(repo.remotes), op = add({ repo, github: github ? [github] : [] });
      r = await store.change((data, keyOf) => {
        // The last point before the write: a dialog closed meanwhile gives up.
        if (!this.shown()) return { error: "closed" };
        this.writing = true;
        cx.notify();
        const next = op(data, keyOf);
        if (next.error) this.repo = null;
        return next;
      }, { roots: true });
    } else this.repo = null;
    this.adding = this.writing = false;
    if (r.error) {
      this.error = r.error;
      this.d.sync();
      return cx.notify();
    }
    await this.d.added(r.id, this.machine, cx);
  }

  /** A key without a modifier. A held Enter is one press; in the field it is for what was typed, see submit(). */
  key(e: KeyEvent, cx: Context) {
    if (this.d.keyboard.typing === this.input && this.typed()) return;
    if (e.key === "enter" && !e.is_held) cx.spawn(async (cx) => this.add(cx));
  }

  /** Escape and Cancel. */
  escape(cx: Context) {
    if (!this.writing) this.d.close(cx);
  }

  draw(t: Theme) {
    const checking = !!this.looking || this.adding;
    const github = this.repo && mainGithub(this.repo.remotes);
    // The one part that gives way: a long message scrolls, and the buttons stay.
    const line = (id: string, el: NativeElement) => div().id(id).flex_initial().min_h(0).min_w(0).overflow_y_scroll().text_size(12).child(el);
    const quiet = (text: string) => div().text_color(t.muted).child(text);
    const { d, machine } = this, open = d.machines.open().map((m) => m.name);
    const chosen = div().id("add-folder").flex_1().min_w(0).text_color(this.folder ? t.foreground : t.muted)
      .child(this.folder ? short(tilde(this.folder, machine)) : "No folder chosen");
    const panel = v_flex().id("add-project").w(520).max_w_full().max_h_full().p(18).gap(12).rounded(10).border(1).border_color(t.border).bg(t.surface)
      .child(div().flex_none().text_size(15).font_semibold().child("Add a project"))
      .when(open.length > 1 || !!machine, (el) => el.child(v_flex().flex_none().gap(6).child(heading(t, "Machine"))
        .child(h_flex().flex_wrap().gap(6).children(open.map((name) => choice(t, "add-on-" + (name ?? "here"), name ?? "This computer", name === machine, (_e, cx) => this.on(name, cx)))))))
      .child(v_flex().flex_none().gap(6)
        .child(heading(t, "Folder"))
        .when(!!machine, (el) => el.child(chosen).child(v_flex().id("add-folders").max_h(200).overflow_y_scroll()
          .children(folderRows(t, { machine, input: this.input, typing: d.keyboard.typing === this.input, name: "folder", repos: d.machines.repos(machine).filter((r) => !taken(this.store.projects, (root) => this.store.keyOf(root), r)),
            onPick: (r, cx) => cx.spawn(async (cx) => this.use(r.folder, cx)), onTyped: (cx) => this.submit(cx) }))))
        .when(!machine, (el) => el.child(h_flex().gap(8).items_center()
          .child(chosen)
          .child(button(t, "add-choose", "Choose folder…", (_e, cx) => cx.spawn(async (cx) => this.choose(cx)), false, this.picking || this.adding)))))
      .when(checking, (el) => el.child(line("add-checking", quiet("Checking…"))))
      .when(!checking && !!this.error, (el) => el.child(line("add-error", errorLine(t, this.error))))
      .when(!checking && !this.error && !!this.repo, (el) => el.child(line("add-source", quiet(github
        ? `Issues will come from GitHub ${github}. You can change this in Setup.`
        : "It has no GitHub remote. You can add an issue source in Setup."))))
      .child(h_flex().flex_none().gap(8).justify_end()
        .child(button(t, "add-cancel", "Cancel", (_e, cx) => this.escape(cx), false, this.writing))
        .child(button(t, "add-go-ahead", "Add project", (_e, cx) => cx.spawn(async (cx) => this.add(cx)), true, !this.ready())));
    // Over everything: a press or a scroll beside the panel ends here, and does nothing.
    return h_flex().id("add-backdrop").absolute().inset_0().p(24).items_center().justify_center().bg("#00000080").cursor_default()
      .on_mouse_down("left", stop).on_mouse_down("right", stop).on_mouse_down("middle", stop).on_scroll_wheel(stop)
      .child(panel);
  }
}
