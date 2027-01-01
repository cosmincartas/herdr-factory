// Subagents: the templates herdr-core can start by name (`hc run <name> "<task>"`),
// in a floating window (palette: "Subagents"), and a form to add or edit one.
// `hc templates` is the source; the window follows the templates folder while open.

import { View, div, image, svg } from "gpui-kit";
import type { AsyncContext, ClickEvent, Color, Context, FocusHandle } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, closeOverlay, hc, home, knownAgents, nextCommand, props, readTextFile, terminals, theme, watchFolder } from "herdr";
import { parseCommand } from "./logic/command.ts";
import type { ParsedCommand } from "./logic/command.ts";
import { TemplateForm } from "./views/form.ts";
import type { Theme } from "./views/form.ts";
import { parseTemplate } from "./logic/template.ts";
import type { Model } from "./data/models.ts";

/** A template as `hc templates --json` has it, with what its command says. */
type Template = { name: string; command?: string; description?: string; error?: string };
type Listed = Template & ParsedCommand;
type Known = Awaited<ReturnType<typeof knownAgents>>[number];

const RETRY_MS = 15e3; // look again for a templates folder that can't be watched
const stop = (_e: unknown, cx: Context) => cx.stop_propagation();

export default class Subagents extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare list: Listed[] | null;
  declare programs: Known[];
  declare error: string;
  declare watching: boolean;
  declare form: TemplateForm | null;
  declare catalog: Record<string, Model[]>;
  declare dir: string;
  declare focus: FocusHandle;
  declare formTitle?: string;

  init(_props: unknown, cx: AsyncContext) {
    this.list = null;
    this.programs = [];
    this.error = "";
    this.watching = false;
    this.form = null; // shown instead of the list
    this.catalog = {}; // model suggestions by harness, for the form
    this.dir = home() + "/.config/herdr-core/templates";
    this.focus = cx.focus_handle();
    if (checking()) return;
    this.focus.focus();
    // "subagents.refresh", "subagents.new", "subagents.edit-<name>", from keys.json or herdr-app do.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") await this.load(cx);
        else if (c === "new") this.openForm(null, false, cx);
        else if (c.startsWith("edit-")) {
          if (!this.list) await this.load(cx);
          const a = this.list?.find((x) => x.name === c.slice(5));
          if (a) await this.openTemplate(a, false, cx);
        }
      }
    });
    cx.spawn(async (cx) => {
      this.programs = await knownAgents().catch((): Known[] => []); // only icons and "not installed"
      cx.notify();
    });
    this.follow(cx);
    cx.timer.every(RETRY_MS, (cx) => { if (!this.watching) this.follow(cx); });
  }

  follow(cx: Context) {
    this.watching = true;
    cx.spawn(async (cx) => {
      await this.load(cx);
      try {
        for (;;) if ((await watchFolder(this.dir)).length) await this.load(cx);
      } catch { this.watching = false; }
    });
  }

  async load(cx: Context) {
    try {
      const r = await hc(["templates", "--json"]);
      if (r.code) throw new Error((r.stderr || r.stdout).trim().slice(0, 300));
      this.list = JSON.parse(r.stdout).templates.map((x: Template) => ({ ...x, ...parseCommand(x.command) }));
      this.error = "";
    } catch (e) { this.error = "hc templates failed: " + ((e as Error)?.message ?? e); }
    cx.notify();
  }

  async openTemplate(a: Listed, copy: boolean, cx: Context) {
    const path = this.dir + "/" + a.name + ".md";
    const text = await readTextFile(path).catch((): null => null);
    if (text && parseTemplate(text)) return this.openForm({ ...a, text }, copy, cx);
    this.error = "Can't edit " + path + ": " + (text === null ? "couldn't read it." : "no --- header.");
    cx.notify();
  }

  openForm(source: (Listed & { text: string }) | null, copy: boolean, cx: Context) {
    if (this.form) return; // it may hold unsaved changes
    this.error = "";
    this.form = new TemplateForm({
      dir: this.dir, source, copy, catalog: this.catalog, taken: (this.list ?? []).map((a) => a.name),
      done: (saved, cx) => {
        this.form.release();
        this.form = null;
        this.focus.focus();
        cx.notify();
        if (saved) cx.spawn(async (cx) => this.load(cx));
      },
    }, cx);
    this.formTitle = !source ? "New subagent" : copy ? "Copy of " + source.name : "Edit " + source.name;
    cx.notify();
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  button(id: string, label: string, onClick: (e: ClickEvent, cx: Context) => void, t: Theme, primary = false) {
    return div().id(id).flex_none().px(10).py(4).rounded(6).text_size(12).cursor_pointer()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))).on_mouse_down("left", stop).on_click(onClick).child(label);
  }

  badge(t: Theme, text: string, color: Color = t.muted) {
    return div().flex_none().px(7).py(1).rounded(8).bg(t.raised).text_size(11).text_color(color).child(text);
  }

  icon(t: Theme, program: Known | undefined) {
    const path = program?.icon ?? "icons/agent.svg";
    return program?.icon && !program.tint ? image(path).size(16) : svg(path).size(16).text_color(t.foreground);
  }

  row(t: Theme, a: Listed, running: number) {
    const program = this.programs.find((p) => p.run[0] === a.program || p.key === a.program);
    return v_flex().id("agent-" + a.name).gap(6).p(12).rounded(8).bg(t.background).border(1).border_color(t.border)
      .tooltip(a.command)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().child(this.icon(t, program)))
        .child(div().flex_none().font_semibold().text_size(14).child(a.name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(a.model ?? program?.name ?? a.program))
        .when(!!a.effort, (el) => el.child(this.badge(t, a.effort)))
        .when(program?.installed === false, (el) => el.child(this.badge(t, "not installed", t.blocked)))
        .when(running > 0, (el) => el.child(this.badge(t, running + " running", t.working)))
        .when(!a.error, (el) => el
          .child(this.button("edit-" + a.name, "Edit", (_e, cx) => cx.spawn(async (cx) => this.openTemplate(a, false, cx)), t))
          .child(this.button("copy-" + a.name, "Duplicate", (_e, cx) => cx.spawn(async (cx) => this.openTemplate(a, true, cx)), t))))
      .when(!!a.error, (el) => el.child(div().text_size(12.5).text_color(t.blocked).child(a.error)))
      .when(!!a.description, (el) => el.child(div().text_size(12.5).text_color(t.muted).child(a.description)));
  }

  render() {
    const t = theme() as Theme; // Herdr's types call its colors strings
    const form = this.form;
    const running = new Map<string, number>();
    for (const x of terminals()) {
      if (x.template && x.state === "live") running.set(x.template, (running.get(x.template) ?? 0) + 1);
    }
    const header = h_flex().gap(12).items_center().px(16).py(10).border_b(1).border_color(t.border)
      .child(div().font_semibold().text_size(15).child(form ? this.formTitle : "Subagents"))
      .child(div().text_size(12).text_color(t.muted).child(this.list && !form ? this.list.length + " available" : ""))
      .child(div().flex_1())
      .when(!form, (el) => el
        .child(this.button("new", "New", (_e, cx) => this.openForm(null, false, cx), t))
        .child(this.button("refresh", "Refresh", (_e, cx) => cx.spawn(async (cx) => this.load(cx)), t))
        .child(this.button("close", "Close", () => this.close(), t)));
    const content = this.list?.length
      ? this.list.map((a) => this.row(t, a, running.get(a.name) ?? 0))
      : [div().p(8).text_color(t.muted).child(this.list ? "No subagents yet. Add a template to " + this.dir + "." : this.error ? "" : "Loading…")];
    return v_flex().id("root").size_full().bg(t.surface).text_color(t.foreground).text_size(13)
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (form) return e.key === "escape" ? form.leave(cx) : undefined;
        if (e.key === "escape") return this.close();
        if (e.modifiers?.platform || e.modifiers?.control) return;
        if (e.key === "r") cx.spawn(async (cx) => this.load(cx));
        if (e.key === "n") this.openForm(null, false, cx);
      })
      .child(header)
      .when(!!this.error, (el) => el.child(div().px(16).py(6).text_size(12).bg(t.raised).child(this.error)))
      .when(!!form, (el) => el.child(form.render(t, this.button)))
      .when(!form, (el) => el.child(div().id("body").flex_1().min_h(0).overflow_y_scrollbar().on_mouse_down("left", stop)
        .child(v_flex().p(16).gap(8).children(content))));
  }
}
