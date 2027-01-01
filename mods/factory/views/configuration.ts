// The Configuration page of the Factory screen: the approval gates, with a switch for each gate a
// runbook has. runs.mjs (mods/runs) reads and writes the settings; the page shows what it answers.

import { div } from "gpui-kit";
import type { Context, NativeElement } from "gpui-kit";
import { v_flex } from "gpui-base";
import { checking } from "herdr";
import { shown } from "../logic/issues.ts";
import { record } from "../../../shared/runs/contract.ts";
import type { GateSettings } from "../../../shared/runs/contract.ts";
import { command } from "../../../shared/runs/store.ts";
import { setting, settings, toggle } from "./ui.ts";
import { errorLine } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";
import { messageOf } from "../../../shared/ui/text.ts";

export const CONFIGURATION = "@configuration"; // a page; no project id has an @
export const NO_ANSWER = "The helper gave no answer.";

type Gated = GateSettings["runbooks"][number];
type Gate = Gated["gates"][number];

// What the page would throw on while drawing is refused; the rest is taken as runs.mjs wrote it.
const isGate = (g: unknown) => record(g) && shown(g.title);
const isGated = (r: unknown) => record(r) && [r.name, r.title, r.error].every(shown) && Array.isArray(r.gates) && r.gates.every(isGate);
const isSettings = (x: unknown): x is GateSettings => record(x) && shown(x.error) && Array.isArray(x.runbooks) && x.runbooks.every(isGated);

/** What the page gets from the screen. `closed`: the screen is gone, and an answer redraws nothing. */
type Deps = { closed: () => boolean };

/** What the page knows, does and draws. */
export class Configuration {
  declare d: Deps;
  declare data: GateSettings | null;
  declare looking: boolean;
  declare wanted: Map<string, { on: boolean; presses: number }>;
  declare last: Promise<string>;
  declare readError: string;
  declare saveError: string;

  constructor(d: Deps) {
    this.d = d;
    this.data = null; // what `runs.mjs gates` answered last; null: not read yet
    this.looking = false; // a read waits or runs
    this.wanted = new Map(); // "runbook gate" -> { on, presses }: pressed, not saved yet
    this.last = Promise.resolve(""); // the newest call: they run one at a time, in the order they were made
    this.forget();
  }

  /** The page is shown. */
  shown(cx: Context) { this.check(cx); }

  /** The notes belong to one visit of the page. */
  forget() {
    this.readError = "";
    this.saveError = "";
  }

  /** Runs a command after those before it and keeps the settings it prints. → why it failed, or "". */
  call(args: string[]) {
    return (this.last = this.last.then(async () => {
      try {
        const data = await command(args);
        if (!isSettings(data)) return NO_ANSWER;
        this.data = data;
        return "";
      } catch (e) { return messageOf(e); }
    }));
  }

  /** Reads the settings, unless a read is already on its way: a slow helper gets no pile of them. */
  check(cx: Context) {
    if (checking() || this.looking) return;
    this.looking = true;
    const read = this.call(["gates"]);
    cx.spawn(async (cx) => {
      const why = await read;
      this.looking = false;
      this.readError = why && `Couldn't read the gates. ${why}`;
      if (!this.d.closed()) cx.notify();
    });
    cx.notify();
  }

  /** The switch as it shows: what was pressed last, until that is saved. */
  on(runbook: string, gate: Gate) { return this.wanted.get(`${runbook} ${gate.id}`)?.on ?? gate.on; }

  toggle(runbook: string, id: string, cx: Context) {
    const gate = this.data?.runbooks.find((r) => r.name === runbook)?.gates.find((g) => g.id === id);
    if (!gate) return;
    const key = `${runbook} ${id}`, on = !this.on(runbook, gate);
    this.wanted.set(key, { on, presses: (this.wanted.get(key)?.presses ?? 0) + 1 });
    this.saveError = "";
    // Queued at the press, not in the task: closing the screen then doesn't drop it.
    const saved = this.call(["gates", "set", runbook, id, on ? "on" : "off"]);
    cx.spawn(async (cx) => {
      const why = await saved, mine = this.wanted.get(key);
      if (!--mine.presses) this.wanted.delete(key);
      if (this.d.closed()) return;
      if (why) {
        this.saveError = `Couldn't save the switch. ${why}`;
        this.check(cx); // the switches show what the file has
      } else this.readError = "";
      cx.notify();
    });
    cx.notify();
  }

  draw(t: Theme): NativeElement {
    const { data } = this;
    const line = (id: string, text: string) => div().id(id).flex_none().text_size(12).text_color(t.muted).child(text);
    const failed = (id: string, text: string) => errorLine(t, text).id(id).flex_none().text_size(12);
    const row = (r: Gated, g: Gate) => {
      const on = this.on(r.name, g);
      const about = `${on === null ? "Unknown. " : ""}Stops after the ${g.stage} stage, for you to approve ${g.file}.`;
      // What can't be read can't be switched either.
      return setting(t, g.title, about, toggle(t, `gate-${r.name}-${g.id}`, `${r.title ?? r.name}: ${g.title}`, on,
        (_on, cx) => this.toggle(r.name, g.id, cx), !!(data.error || r.error)));
    };
    return v_flex().id("configuration").flex_1().min_h(0).py(14).overflow_y_scrollbar()
      .child(v_flex().flex_none().w_full().max_w(640).gap(20)
        .child(v_flex().flex_none().gap(4)
          .child(div().font_semibold().child("Approval gates"))
          .child(div().text_size(12).text_color(t.muted)
            .child("A run stops at a gate until you approve what it wrote. These count for all projects, and for runs that start later.")))
        .when(!data && this.looking, (el) => el.child(line("gates-loading", "Loading…")))
        .when(!!this.readError, (el) => el.child(failed("gates-read-error", this.readError)))
        .when(!!this.saveError, (el) => el.child(failed("gates-save-error", this.saveError)))
        .when(!!data?.error, (el) => el.child(failed("gates-error", data.error)))
        .children((data?.runbooks ?? []).map((r) => v_flex().id("gates-" + r.name).flex_none().gap(8)
          .child(settings(t, r.title ?? r.name, r.gates.map((g) => row(r, g))))
          .when(!data.error && !!r.error, (el) => el.child(failed("gates-error-" + r.name, r.error)))))
        // Last: it comes and goes with every press, and nothing should move then.
        .when(this.wanted.size > 0, (el) => el.child(line("gates-saving", "Saving…"))));
  }
}
