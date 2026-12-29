// The Add a project dialog: a folder from the system's picker, what git says about it, then the project.
// main.js draws it over the whole screen and gives it the keys. `view` is the screen: view.dialog is
// the open one.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { pickFolder } from "herdr";
import { errorLine, heading } from "./run-ui.js";
import { add, inFactory, mainGithub, taken } from "./projects.js";
import { short } from "./start-from.js";
import { button, stop, tilde } from "./ui.js";

export function addProject(view, cx) {
  view.landing = false;
  view.leave();
  // Change…'s list stays, as a new one: a pick that git is still looking at is dropped.
  if (view.choosing) view.choosing = { ...view.choosing };
  view.dialog = new AddProject(view);
  cx.notify();
}

class AddProject {
  constructor(view) {
    this.view = view;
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
  shown() { return this.view.dialog === this; }

  async choose(cx) {
    if (this.picking || this.adding) return;
    this.picking = true;
    cx.notify();
    const folder = await pickFolder({ prompt: "Use this folder" }).catch(() => null);
    this.picking = false;
    if (!this.shown()) return;
    this.view.leave(); // back from the picker
    cx.notify();
    if (!folder) return;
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
  async check(folder) {
    const { store } = this.view;
    const { repo, why } = await store.chosen(folder);
    if (!repo) return { error: why };
    await Promise.all(store.projects.map((p) => store.known(p.root)));
    const other = taken(store.projects, (root) => store.keyOf(root), repo);
    return other ? { error: inFactory(other) } : { repo };
  }

  ready() { return Boolean(this.repo && !this.picking && !this.adding); }

  /** Git looks again, and the change reads the file again. */
  async add(cx) {
    if (!this.ready()) return;
    const { view } = this, { store } = view;
    this.adding = true;
    this.error = "";
    cx.notify();
    const { repo, why } = await store.chosen(this.folder);
    if (!this.shown()) return;
    let r = { error: why };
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
      view.sync();
      return cx.notify();
    }
    view.go(r.id, "setup"); // closes the dialog
    cx.notify();
    await view.syncIssues(cx);
  }

  /** A key without a modifier. A held Enter is one press. */
  key(e, cx) {
    if (e.key === "enter" && !e.is_held) cx.spawn(async (cx) => this.add(cx));
  }

  /** Escape and Cancel. */
  escape(cx) {
    if (!this.writing) this.view.closeDialog(cx);
  }

  render(t) {
    const checking = !!this.looking || this.adding;
    const github = this.repo && mainGithub(this.repo.remotes);
    // The one part that gives way: a long message scrolls, and the buttons stay.
    const line = (id, el) => div().id(id).flex_initial().min_h(0).min_w(0).overflow_y_scroll().text_size(12).child(el);
    const quiet = (text) => div().text_color(t.muted).child(text);
    const panel = v_flex().id("add-project").w(520).max_w_full().max_h_full().p(18).gap(12).rounded(10).border(1).border_color(t.border).bg(t.surface)
      .child(div().flex_none().text_size(15).font_semibold().child("Add a project"))
      .child(v_flex().flex_none().gap(6)
        .child(heading(t, "Folder"))
        .child(h_flex().gap(8).items_center()
          .child(div().id("add-folder").flex_1().min_w(0).text_color(this.folder ? t.foreground : t.muted)
            .child(this.folder ? short(tilde(this.folder)) : "No folder chosen"))
          .child(button(t, "add-choose", "Choose folder…", (_e, cx) => cx.spawn(async (cx) => this.choose(cx)), false, this.picking || this.adding))))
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
