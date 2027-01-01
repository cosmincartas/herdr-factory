// The add / edit form: harness, model, effort, description and instructions of
// one template. It holds the fields; main.ts shows it in place of the list.

import { div } from "gpui-kit";
import type { ClickEvent, Color, Context, NativeElement } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, EditorState, Editor } from "gpui-base";
import { exec, home, readTextFile, settings, theme, writeTextFile } from "herdr";
import { HARNESSES, editCommand, parseCommand } from "../logic/command.ts";
import type { ParsedCommand } from "../logic/command.ts";
import { loadModels, matching } from "../data/models.ts";
import type { Model } from "../data/models.ts";
import { nameError, parseTemplate, writeTemplate } from "../logic/template.ts";

/** The colors of `theme()`, by name: Herdr's types say only that they are strings. */
export type Theme = Record<string, Color>;
type Click = (e: ClickEvent, cx: Context) => void;
/** The window's button, which the form draws with too. */
type Button = (id: string, label: string, onClick: Click, t: Theme, primary?: boolean) => NativeElement;
/** The template to edit or copy. */
type Source = { name: string; command?: string; description?: string; text: string };
type Options = {
  dir: string; source: Source | null; copy: boolean; taken: string[];
  catalog: Record<string, Model[]>; done: (saved: string | null, cx: Context) => void;
};

const SHOWN = 8; // model suggestions at once
const stop = (_e: unknown, cx: Context) => cx.stop_propagation();

export class TemplateForm {
  // declare: a field is a property only once the constructor assigns it
  declare dir: string;
  declare taken: string[];
  declare catalog: Record<string, Model[]>;
  declare done: Options["done"];
  declare editing: boolean;
  declare source: string | null;
  declare text: string | null;
  declare command: string;
  declare start: ParsedCommand;
  declare harness: string;
  declare effort: string | null;
  declare error: string;
  declare saving: boolean;
  declare leaving: boolean;
  declare released?: boolean;
  declare name: InputState | null;
  declare description: InputState;
  declare model: InputState;
  declare picked: string;
  declare body: EditorState;
  declare initial: Record<string, string>;

  // source: { name, command, description, text } to edit or copy, or null.
  // catalog: model lists by harness, kept by the window. done(saved, cx) leaves.
  constructor({ dir, source, copy, taken, catalog, done }: Options, cx: Context) {
    const t = theme() as Theme;
    Object.assign(this, { dir, taken, catalog, done });
    this.editing = Boolean(source) && !copy;
    this.source = source?.name ?? null;
    this.text = source?.text ?? null;
    this.command = source?.command ?? HARNESSES.claude.base;
    this.start = parseCommand(this.command);
    this.harness = this.start.program;
    this.effort = this.start.effort;
    this.error = "";
    this.saving = false;
    this.leaving = false; // asked once about unsaved changes
    this.name = this.editing ? null : this.input("", copy ? source.name + "-copy" : "my-reviewer", cx);
    this.description = this.input(source?.description ?? "", "When to use it", cx);
    this.model = this.input(this.start.model ?? "", "Default", cx);
    this.picked = this.start.model ?? ""; // not typed: suggest every model
    this.body = EditorState.new({
      language: "markdown", value: (source?.text && parseTemplate(source.text)?.body) || "", soft_wrap: true, line_numbers: false, folding: false,
      font_family: settings().font_family as string, font_size: 12.5,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4 },
    });
    this.body.on("change", (_e, cx) => this.touch(cx));
    this.initial = this.values();
    this.suggest(cx);
    // The fields mount after this: focus once they are on screen.
    cx.timer.after(100, () => { if (!this.released) (this.name ?? this.model).focus(); });
  }

  input(value: string, placeholder: string, cx: Context) {
    const state = InputState.new({ value, placeholder });
    state.on("change", (_e, cx) => this.touch(cx));
    state.on("submit", (_e, cx) => this.save(cx));
    return state;
  }

  touch(cx: Context) { this.error = ""; this.leaving = false; cx.notify(); }

  values(): Record<string, string> {
    return { name: this.name?.value().trim() ?? "", description: this.description.value(), body: this.body.value(), command: this.newCommand() };
  }

  dirty() { const now = this.values(); return Object.keys(now).some((k) => now[k] !== this.initial[k]); }

  // A harness this form doesn't know keeps its command as written.
  newCommand() {
    if (!HARNESSES[this.harness]) return this.command;
    return editCommand(this.command, { harness: this.harness, model: this.model.value().trim(), effort: this.effort });
  }

  setHarness(key: string, cx: Context) {
    if (key === this.harness) return;
    this.harness = key;
    // Models and efforts differ per harness; going back restores the template's own.
    const own: Pick<ParsedCommand, "model" | "effort"> = key === this.start.program ? this.start : { model: null, effort: null };
    this.setModel(own.model ?? "");
    this.effort = own.effort;
    this.suggest(cx);
    this.touch(cx);
  }

  setModel(id: string) { this.picked = id; this.model.set_value(id); }

  suggest(cx: Context) {
    const key = this.harness;
    if (this.catalog[key] || !HARNESSES[key]) return;
    cx.spawn(async (cx) => {
      this.catalog[key] = await loadModels(key, { exec, home, readTextFile });
      cx.notify();
    });
  }

  leave(cx: Context) {
    if (this.saving) return;
    if (this.dirty() && !this.leaving) { this.leaving = true; cx.notify(); return; }
    this.done(null, cx);
  }

  release() {
    this.released = true;
    for (const s of [this.name, this.description, this.model, this.body]) s?.release();
  }

  save(cx: Context) {
    if (this.saving) return;
    const v = this.values();
    const name = this.editing ? this.source : v.name;
    this.error = (!this.editing && nameError(name, this.taken)) || (v.description.trim() ? "" : "Add a description: it tells agents when to use this one.");
    if (this.error) return cx.notify();
    const keys = { description: v.description, command: v.command };
    // An untouched body stays byte for byte.
    const text = writeTemplate(this.text, this.editing ? keys : { name, ...keys }, v.body === this.initial.body ? undefined : v.body);
    this.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await saveTemplate(this.dir, name, text, this.editing ? this.text : null);
        this.saving = false;
        this.done(name, cx);
      } catch (e) {
        this.saving = false;
        this.error = "Not saved: " + ((e as Error)?.message ?? e);
        cx.notify();
      }
    });
  }

  // ---------- pieces ----------

  chip(t: Theme, id: string, label: string, on: boolean, click: Click) {
    return div().id(id).flex_none().px(9).py(3).rounded(6).text_size(12).cursor_pointer()
      .bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted).border(1).border_color(on ? t.accent : t.raised)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(click).child(label);
  }

  field(t: Theme, label: string, content: NativeElement) {
    return h_flex().items_start().gap(12)
      .child(div().w(84).flex_none().pt(5).text_size(12).text_color(t.muted).child(label))
      .child(v_flex().flex_1().min_w(0).gap(6).child(content));
  }

  box(t: Theme, state: InputState) {
    return Input.new(state).w_full().h(30).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground);
  }

  models(t: Theme) {
    const all = this.catalog[this.harness];
    if (!all) return div().text_size(11.5).text_color(t.dim).child("Loading models…");
    const value = this.model.value().trim();
    const found = matching(all, value === this.picked ? "" : value);
    const more = found.length - SHOWN;
    return h_flex().flex_wrap().gap(4)
      .children(found.slice(0, SHOWN).map((m) => this.chip(t, "model-" + m.id, m.id, m.id === value, (_e, cx) => { this.setModel(m.id); this.touch(cx); })))
      .when(more > 0, (el) => el.child(div().py(4).text_size(11.5).text_color(t.dim).child("+" + more + " more, type to filter")))
      .when(!found.length, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(all.length ? "No listed model matches; the name is used as typed." : "Couldn't list models; type a name.")));
  }

  efforts(t: Theme) {
    const model = this.catalog[this.harness]?.find((m) => m.id === this.model.value().trim());
    const list = [...(model?.efforts ?? HARNESSES[this.harness].efforts)];
    if (this.effort && !list.includes(this.effort)) list.push(this.effort);
    const set = (v: string | null) => (_e: unknown, cx: Context) => { this.effort = v; this.touch(cx); };
    return h_flex().flex_wrap().gap(4)
      .child(this.chip(t, "effort-default", "Default", !this.effort, set(null)))
      .children(list.map((v) => this.chip(t, "effort-" + v, v, v === this.effort, set(v))));
  }

  render(t: Theme, button: Button) {
    const known = Boolean(HARNESSES[this.harness]);
    const harnesses = h_flex().flex_wrap().gap(4)
      .children(Object.entries(HARNESSES).map(([key, h]) => this.chip(t, "harness-" + key, h.label, key === this.harness, (_e, cx) => this.setHarness(key, cx))))
      .when(!HARNESSES[this.start.program], (el) => el.child(this.chip(t, "harness-own", this.start.program || "none", !known, (_e, cx) => this.setHarness(this.start.program, cx))));
    const note = this.error || (this.leaving ? "Unsaved changes." : "");
    return v_flex().flex_1().min_h(0)
      .child(v_flex().id("form").flex_1().min_h(0).p(16).gap(12).overflow_y_scrollbar().on_mouse_down("left", stop)
        .when(Boolean(this.name), (el) => el.child(this.field(t, "Name", this.box(t, this.name))))
        .child(this.field(t, "Harness", harnesses))
        .when(known, (el) => el
          .child(this.field(t, "Model", v_flex().gap(6).child(this.box(t, this.model)).child(this.models(t))))
          .child(this.field(t, "Reasoning", this.efforts(t))))
        .child(this.field(t, "Command", div().pt(5).text_size(12).text_color(t.muted).font_family(settings().font_family as string).child(this.newCommand())))
        .child(this.field(t, "Description", this.box(t, this.description)))
        // Takes the height the other fields leave.
        .child(h_flex().flex_1().min_h(240).items_stretch().gap(12)
          .child(div().w(84).flex_none().pt(5).text_size(12).text_color(t.muted).child("Instructions"))
          .child(div().flex_1().min_w(0).h_full().rounded(6).border(1).border_color(t.input).bg(t.background).overflow_hidden()
            .child(Editor.new(this.body).size_full()))))
      .child(h_flex().gap(8).items_center().px(16).py(10).border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(12).text_color(this.error ? t.blocked : t.muted).child(note))
        .child(button("cancel", this.leaving ? "Discard" : "Cancel", (_e, cx) => this.leave(cx), t))
        .child(button("save", this.saving ? "Saving…" : "Save", (_e, cx) => this.save(cx), t, true)));
  }
}

// Writes only if the file is still what the form read (expected null: a new one).
export async function saveTemplate(dir: string, name: string, text: string, expected: string | null) {
  let path = dir + "/" + name + ".md";
  if (expected === null) await exec("mkdir", ["-p", dir]);
  else {
    // Through a link (dotfiles), so it stays one.
    const real = await exec("readlink", ["-f", path]).catch((): null => null);
    if (real?.code === 0 && real.stdout.trim()) path = real.stdout.trim();
  }
  await writeTextFile(path, text, expected);
}
