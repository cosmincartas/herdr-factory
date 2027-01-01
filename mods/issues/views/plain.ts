// The dialog's form: a repository, where the space is, and what it starts with. logic/space.ts decides what
// is possible and what Create does.

import { div } from "gpui-kit";
import type { Context, KeyEvent, NativeElement } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, exec, focused, hc, knownAgents, openOverlay, panes, pickFolder, run, setShared, shared, spaces } from "herdr";
import { openAcpSpace } from "../../../shared/acp/space.ts";
import { agentsIn, at, firstPick, groupProjects, machinesIn, placeOf, plan, repoFrom, typedPath, usable, whatChoices, whereChoices } from "../logic/space.ts";
import type { Group, MachineEntry, Option, Place, Repo } from "../logic/space.ts";
import { button, heading, stop, tilde } from "./ui.ts";
import type { Theme } from "./ui.ts";

const KNOWN = "new-menu.agents"; // the + menu's list: each machine's agents as last reported
const LOOK_MS = 10000;

/** What the dialog is opened with, see main.ts. */
export type Opened = { machine?: string | null; folder?: string };
/** A machine's Other folder…: what was typed or picked there, and what git says of it. */
type Other = { text: string; folder?: string; git?: boolean; error?: string };
/** The chosen project, see choice(). */
type Chosen = { machine: string | null; folder: string | null; git: boolean | undefined; other: boolean; error: string };

/** What was thrown, as text. */
const messageOf = (e: unknown) => String((typeof e === "object" && e !== null && "message" in e ? e.message : null) ?? e);

/** A folder's repository, or null outside git. Throws when git can't start there. */
async function repoAt(folder: string, on: string | null) {
  const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: folder, on, timeout: LOOK_MS });
  return r.code === 0 ? repoFrom(r.stdout) : null;
}

/** Runs a line of the shell that a machine has: `sh`, or PowerShell on Windows. → its output, or null. The lines are fixed: a path goes in as `cwd`. */
async function shell(sh: string, powershell: string, on: string | null, cwd?: string) {
  const shells: [string, string[]][] = [["sh", ["-c", sh]], ["powershell.exe", ["-NoProfile", "-Command", powershell]]];
  for (const [cmd, args] of shells) {
    const r = await exec(cmd, args, { cwd, on, timeout: LOOK_MS }).catch((): null => null);
    if (r?.code === 0) return r.stdout;
  }
  return null;
}

/** Like repoAt, and null in a folder of a machine without git. Throws when the folder can't be looked at. */
async function look(folder: string, on: string | null) {
  try { return await repoAt(folder, on); }
  catch (e) {
    // No git there, or no such folder: only the second is an error. A program can't start in a folder that isn't there.
    const starts = async (cwd?: string) => (await shell("exit 0", "exit 0", on, cwd)) !== null;
    if (await starts(folder)) return null;
    throw (await starts()) ? new Error("There is no such folder.") : e;
  }
}

export class PlainForm {
  // declare: a field is a property only once it is assigned
  declare close: () => void;
  declare machine: string | null;
  declare folder: string | null;
  declare places: Place[];
  declare repos: Map<string, Repo | null>;
  declare core: MachineEntry[] | null;
  declare settled: boolean;
  declare asking: boolean;
  declare picked: { machine: string | null; folder: string | null } | null;
  declare others: Record<string, Other>;
  declare where: string;
  declare what: string;
  declare section: number;
  declare asked: Set<string | null>;
  declare typing: boolean;
  declare busy: boolean;
  declare error: string;
  declare path: InputState;

  /** `machine`: null is this computer, undefined the shown space's. `close` closes the dialog. */
  constructor({ machine, folder }: Opened, close: () => void) {
    this.close = close;
    const here = spaces().find((s) => s.active), where = focused();
    this.machine = machine === undefined ? here?.machine ?? null : machine;
    const mine = here && (here.machine ?? null) === this.machine;
    this.folder = folder ?? (mine ? (where?.space === here.id && where?.cwd) || placeOf(here, panes()) : null);
    this.places = []; // [{ machine, folder }]: the open spaces
    this.repos = new Map(); // at(machine, folder) -> its repository, null outside git
    this.core = null; // `hc machine ls`
    this.settled = false; // every place that can be reached was looked at
    this.asking = false;
    this.picked = null; // { machine, folder }, folder null: Other folder…; null until the person chooses
    this.others = {}; // machine ("" is this computer) -> { folder, git, error }: its Other folder…
    this.where = "folder";
    this.what = "terminal";
    this.section = 0; // which list the arrow keys move in: project, where, what
    this.asked = new Set(); // the machines whose agents were asked for
    this.typing = false;
    this.busy = false;
    this.error = "";
    this.path = InputState.new({ value: "~", placeholder: "/path/on/that/machine" });
    this.path.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.path.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.path.on("change", (_e, cx) => {
      const c = this.choice();
      // Another text is another folder: it is looked at again. set_value() reports a change too.
      if (c?.other && c.machine && this.others[c.machine]?.text !== this.path.value()) this.others[c.machine] = { text: this.path.value() };
      this.error = "";
      cx.notify();
    });
    this.path.on("submit", (_e, cx) => this.create(cx));
  }

  // ---------- what there is ----------

  async load(cx: Context) {
    await this.askMachines();
    cx.notify();
    const all = panes(), seen = new Set<string>();
    this.places = [...(this.folder ? [{ machine: this.machine, folder: this.folder }] : []), ...spaces().map((s) => ({ machine: s.machine ?? null, folder: placeOf(s, all) }))]
      .filter((p) => p.folder && !seen.has(at(p.machine, p.folder)) && seen.add(at(p.machine, p.folder)));
    await this.lookAll(cx);
  }

  async askMachines() {
    const r = await hc(["machine", "ls", "--json"]).catch((): null => null);
    try { if (r?.code === 0) this.core = machinesIn(JSON.parse(r.stdout)) ?? this.core; } catch {}
  }

  async lookAll(cx: Context) {
    const off = new Set(this.groups().filter((g) => g.away).map((g) => g.machine));
    await Promise.all(this.places.filter((p) => !off.has(p.machine) && !this.repos.has(at(p.machine, p.folder))).map(async (p) => {
      const repo = await look(p.folder, p.machine).catch((): undefined => undefined);
      const first = p.folder === this.folder && p.machine === this.machine;
      if (repo === undefined && first) this.folder = null; // it is gone: start at the machine's first project
      if (repo !== undefined) this.repos.set(at(p.machine, p.folder), repo);
      if (repo === null && first && !this.others[p.machine ?? ""]) {
        this.others[p.machine ?? ""] = { folder: p.folder, git: false, text: p.folder };
        if (p.machine) this.path.set_value(p.folder);
      }
      cx.notify();
    }));
    this.settled = true;
    cx.notify();
  }

  /** Herdr reconnects to machines by itself; this only asks how they are now. */
  async again(cx: Context) {
    if (this.asking) return;
    this.asking = true;
    cx.notify();
    await this.askMachines();
    this.asking = false;
    cx.notify();
    await this.lookAll(cx);
  }

  groups() { return groupProjects({ places: this.places, repos: this.repos, core: this.core }); }

  /** The chosen project: { machine, folder, git, other, error }, or null. */
  choice(groups = this.groups()): Chosen | null {
    const p = this.picked ?? firstPick({ groups, repos: this.repos, machine: this.machine, folder: this.folder, settled: this.settled });
    if (!p || groups.find((g) => g.machine === p.machine)?.away !== null) return null;
    if (p.folder !== null) return { ...p, git: true, other: false, error: "" };
    const { folder = null, git, error = "" }: Partial<Other> = this.others[p.machine ?? ""] ?? {};
    return { machine: p.machine, folder, git, other: true, error };
  }

  agents(machine: string | null) { return agentsIn(shared(KNOWN), machine); }

  /** Asks a machine for its agents, once per dialog. */
  askAgents(machine: string | null, cx: Context) {
    if (checking() || this.asked.has(machine)) return;
    this.asked.add(machine);
    cx.spawn(async (cx) => {
      try {
        const found = await knownAgents({ on: machine });
        const known = shared(KNOWN);
        setShared(KNOWN, { ...(typeof known === "object" ? known : {}), [machine ?? ""]: found });
      } catch { return; } // the last known ones stay
      cx.notify();
    });
  }

  // ---------- choosing ----------

  pick(machine: string | null, folder: string | null, cx: Context) {
    if (this.busy) return;
    this.picked = { machine, folder };
    this.error = "";
    if (folder === null && machine) this.path.set_value(this.others[machine]?.text ?? "~");
    cx.notify();
  }

  /** Other folder… on this computer: the system's folder picker. */
  async browse(cx: Context) {
    const folder = await pickFolder({ prompt: "Use this folder" }).catch((): null => null);
    if (folder) {
      const mine = this.others[""] = { text: folder }; // not the one chosen before, while git looks at it
      this.pick(null, null, cx);
      // The system chose it, so it is there: without git it is just a folder.
      const git = (await repoAt(folder, null).catch((): null => null)) !== null;
      if (this.others[""] === mine) this.others[""] = { folder, text: folder, git }; // else another was picked meanwhile
    }
    cx.notify();
  }

  /** What a path typed for another machine is: { folder, git, text } or { error, text }. */
  async check(machine: string, text: string): Promise<Other> {
    let home: string | null | undefined = null;
    if (/^\s*(~|$)/.test(text)) home = (await shell('printf %s "$HOME"', "[Console]::Write($HOME)", machine))?.trim().replace(/\\/g, "/");
    const { path, error } = typedPath(text, home);
    if (error) return { text, error };
    try { return { folder: path, text, git: (await look(path, machine)) !== null }; }
    catch (e) { return { text, error: messageOf(e).slice(0, 300) }; }
  }

  create(cx: Context) {
    const c = this.choice();
    if (this.busy || !c) return;
    if (c.folder) return this.carryOut(c, cx);
    if (!c.machine) return cx.spawn(async (cx) => this.browse(cx));
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const text = this.path.value(), found = await this.check(c.machine, text);
      this.busy = false;
      if (this.path.value() !== text) return cx.notify(); // typed on meanwhile: that is another folder
      this.others[c.machine] = found;
      const now = this.choice();
      // Any other place needs a dialog that this one can only open from a click or a key.
      if (now?.other && now.machine === c.machine && now.folder && this.where === "folder") this.carryOut(now, cx);
      cx.notify();
    });
  }

  carryOut(c: Chosen, cx: Context) {
    const where = usable(whereChoices(c.git), this.where), what = usable(whatChoices(this.agents(c.machine)), this.what);
    const todo = plan({ ...c, where, what });
    if (todo.overlay) { // closing first, as Herdr's menus do: closing the opener later ends the new dialog's first task
      this.close();
      openOverlay(todo.overlay);
      return;
    }
    this.error = "";
    if (todo.command) {
      try { run(todo.command, todo.args); } catch (e) { this.error = messageOf(e); return cx.notify(); }
      return this.close();
    }
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await openAcpSpace(...todo.acp); }
      catch (e) { this.error = messageOf(e); this.busy = false; return cx.notify(); }
      this.close(); // last: it ends this task
    });
  }

  key(e: KeyEvent, cx: Context) {
    if (e.key === "enter") { if (!this.typing) this.create(cx); return; } // in the path field, its own submit
    const steps: Record<string, number> = { up: -1, down: 1 }, sides: Record<string, number> = { left: -1, right: 1 };
    const step = steps[e.key], side = sides[e.key];
    if (this.busy || (side && this.typing) || (!step && !side)) return;
    cx.stop_propagation();
    if (side) { this.section = (this.section + side + 3) % 3; return cx.notify(); }
    const groups = this.groups(), c = this.choice(groups);
    const next = <T>(list: T[], now: number) => list[Math.max(0, Math.min(list.length - 1, now < 0 ? 0 : now + step))];
    if (this.section === 0) {
      const rows = groups.filter((g) => !g.away).flatMap((g) => [...g.projects.map((p) => ({ machine: g.machine, folder: p.folder })), { machine: g.machine, folder: null }]);
      const to = next(rows, rows.findIndex((r) => c && r.machine === c.machine && r.folder === (c.other ? null : c.folder)));
      return this.pick(to.machine, to.folder, cx);
    }
    if (!c) return;
    const [list, name]: [Option[], "where" | "what"] = this.section === 1 ? [whereChoices(c.git), "where"] : [whatChoices(this.agents(c.machine)), "what"];
    const can = list.filter((x) => !x.off);
    this[name] = next(can, can.indexOf(usable(list, this[name]))).id;
    cx.notify();
  }

  // ---------- pieces ----------

  option(t: Theme, id: string, x: Option, on: boolean, set: (id: string) => void): NativeElement {
    return v_flex().id(id).flex_none().gap(2).px(12).py(7).rounded(7).border(1).border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background)
      .when(!x.off, (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => { if (!this.busy) set(x.id); this.error = ""; cx.notify(); }))
      .child(div().text_color(x.off ? t.dim : t.foreground).child(x.label))
      .when(!!(x.off || x.about), (el) => el.child(div().text_size(11.5).text_color(x.off ? t.dim : t.muted).child(x.off || x.about)));
  }

  group(t: Theme, g: Group, c: Chosen | null): NativeElement {
    const name = g.machine ?? "This computer", mark = g.machine ?? "";
    const row = (id: string, title: string, sub: string | undefined, on: boolean, onClick: (e: unknown, cx: Context) => unknown) => v_flex().id(id).flex_none().gap(1).px(10).py(6).rounded(7).cursor_pointer()
      .bg(on ? t.selected : t.surface).when(!on, (el) => el.hover((s) => s.bg(t.hover))).on_mouse_down("left", stop).on_click(onClick)
      .child(div().truncate().child(title)).when(!!sub, (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(sub)));
    const head = h_flex().flex_none().gap(8).items_center().px(10).pt(8).pb(2).child(div().flex_1().min_w(0).truncate().text_size(11.5).font_semibold().text_color(g.away ? t.dim : t.muted).child(name));
    if (g.away) return v_flex().flex_none()
      .child(head.child(button("again-" + mark, this.asking ? "Asking…" : "Try again", (_e, cx) => cx.spawn(async (cx) => this.again(cx)), t)))
      .child(div().px(10).pb(6).text_size(11.5).text_color(t.dim).child(g.away));
    const mine = c?.machine === g.machine, other = this.others[mark]?.folder;
    return v_flex().flex_none().child(head)
      .children(g.projects.map((p) => row(`project-${mark}-${p.folder}`, p.name, g.machine ? p.folder : tilde(p.folder), mine && !c.other && c.folder === p.folder, (_e, cx) => this.pick(g.machine, p.folder, cx))))
      .child(row("other-" + mark, "Other folder…", other && (g.machine ? other : tilde(other)), mine && c.other, (_e, cx) => {
        if (this.busy) return;
        if (!g.machine) return cx.spawn(async (cx) => this.browse(cx));
        this.pick(g.machine, null, cx);
        cx.timer.after(50, () => this.path.focus()); // the field shows from the next frame
      }));
  }

  render(t: Theme, cx: Context) {
    const groups = this.groups(), c = this.choice(groups);
    if (c) this.askAgents(c.machine, cx);
    const wheres = whereChoices(c?.git), whats = whatChoices(c ? this.agents(c.machine) : []);
    const where = usable(wheres, this.where), what = usable(whats, this.what);
    const typed = c?.other && c.machine, target = groups.find((g) => g.machine === (this.picked?.machine ?? this.machine));
    const none = target?.away ? "Choose a repository on a machine that can be reached." : "Looking at your open spaces…";
    const error = this.error || c?.error;
    return h_flex().size_full().min_h(0).items_stretch()
      .child(v_flex().id("projects").w(380).flex_none().min_h(0).p(8).border_r(1).border_color(t.border).overflow_y_scrollbar()
        .child(div().px(10).pt(4).child(heading(t, "Repository", this.section === 0)))
        .children(groups.map((g) => this.group(t, g, c))))
      .child(v_flex().flex_1().min_w(0).min_h(0).bg(t.background)
        .child(v_flex().id("choices").flex_1().min_h(0).p(16).gap(16).overflow_y_scrollbar()
          .when(!c, (el) => el.child(div().text_color(t.muted).child(none)))
          .when(!!typed, (el) => el.child(v_flex().flex_none().gap(6).child(heading(t, `Folder on ${c.machine}`))
            .child(div().on_mouse_down("left", stop).child(Input.new(this.path).w_full().h(30).px(8).items_center().rounded(6).border(1).border_color(this.typing ? t.accent : t.input).bg(t.background).text_color(t.foreground)))))
          .when(!!c && !typed && !c.folder, (el) => el.child(div().text_color(t.muted).child("Press Enter to choose a folder.")))
          .when(!!c, (el) => el
            .child(v_flex().flex_none().gap(6).child(heading(t, "Where", this.section === 1)).children(wheres.map((x) => this.option(t, "where-" + x.id, x, x === where, (id) => { this.where = id; }))))
            .child(v_flex().flex_none().gap(6).child(heading(t, "Open with", this.section === 2)).children(whats.map((x) => this.option(t, "what-" + x.id, x, x === what, (id) => { this.what = id; }))))))
        .child(h_flex().flex_none().gap(12).items_center().px(16).py(10).border_t(1).border_color(t.border)
          .child(div().id("plain-note").flex_1().min_w(0).text_size(12).text_color(error ? t.blocked : t.muted).child(error || "↑↓ choose · ←→ next list · Enter create"))
          .when(!!c, (el) => el.child(button("create", this.busy ? "Working…" : !c.folder && !c.machine ? "Choose a folder…" : where.id === "folder" ? "Create" : "Next…", (_e, cx) => this.create(cx), t, "primary")))));
  }
}
