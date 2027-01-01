// The Sessions list that takes the transcript's place, and the warning that this session is also open in a Claude
// terminal. main.ts lists the sessions and opens the one picked here.

import { div } from "gpui-kit";
import type { Context } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, agents, terminals } from "herdr";
import { SPIN, band } from "./ui.ts";
import { idOn } from "../../../shared/runs/machine.ts";
import type { Store } from "../data/store.ts";
import type { Transcript } from "../logic/transcript.ts";
import type { ListedSession } from "../../../shared/acp/contract.ts";
import type { Theme } from "../../../shared/ui/elements.ts";

/** The Sessions list while it is open. */
type Picker = { state: "loading" | "ok" | "error"; list?: ListedSession[]; error?: string };

type Deps = {
  transcript: Transcript;                    // the session that runs now
  store: Store;                              // the session the pane resumes ("session")
  machine: () => string | null;              // where the session runs; null: this computer. The tab can come late
  connected: () => boolean;                  // there is a Link: the tab and the machine are known
  list: () => Promise<{ code: number; stdout?: string; stderr: string }>;  // sessions.mjs for this folder, on that machine
  open: (id: string, cx: Context) => void;   // that session in place of the current one (main's switchTo)
};

export class Sessions {
  declare d: Deps;
  declare picker: Picker | null;
  declare recorded?: string | null;

  constructor(d: Deps) {
    this.d = d;
    this.picker = null;
  }

  get shown() { return Boolean(this.picker); }

  close() { this.picker = null; }

  togglePicker(cx: Context) {
    if (!this.d.connected()) return; // the tab isn't known yet, nor the machine
    if (this.picker) { this.picker = null; cx.notify(); return; }
    this.picker = { state: "loading", list: [] };
    cx.notify();
    cx.spawn(async (cx) => {
      const r: { code: number; stdout?: string; stderr: string } = await this.d.list().catch((e) => ({ code: 1, stderr: String(e) }));
      if (!this.picker) return;
      try {
        if (r.code !== 0) throw new Error((r.stderr || "could not list sessions").trim());
        this.picker = { state: "ok", list: JSON.parse(r.stdout) as ListedSession[] };
      } catch (e) {
        this.picker = { state: "error", error: String((e as Error).message ?? e) };
      }
      cx.notify();
    });
  }

  // A live Claude terminal of the session's machine that last ran it, or null.
  // `recorded`: its address there.
  // Turns taken there and here at once would split the session.
  terminalOf(session: string | null | undefined, recorded: string | null | undefined) {
    if (!session || !recorded) return null;
    recorded = idOn(this.d.machine(), recorded);
    const live = terminals().some((t) => t.address === recorded && t.state === "live");
    const claude = agents().find((a) => a.address === recorded)?.app === "claude-code";
    return live && claude ? recorded : null;
  }

  lookUpTerminal(session: string | null | undefined, cx: Context) {
    this.recorded = null;
    if (session) cx.spawn(async (cx) => { this.recorded = await recordedTerminal(session, this.d.machine()); cx.notify(); });
  }

  // Earlier Claude Code sessions in this folder, newest first.
  draw(t: Theme) {
    const pk = this.picker;
    const current = this.d.store.get("session") ?? this.d.transcript.session?.sessionId;
    const box = v_flex().id("sessions").w_full().gap(2)
      .child(div().pb(6).text_size(12).text_color(t.dim).child("Resume a session in this folder"));
    if (pk.state === "loading") return box.child(h_flex().gap(6).text_size(12).text_color(t.dim).child(div().frames(SPIN, 90).child(SPIN[0])).child("Loading…"));
    if (pk.state === "error") return box.child(div().text_size(12).text_color(t.blocked).child(pk.error));
    if (!pk.list.length) return box.child(div().text_size(12).text_color(t.dim).child("No earlier sessions here."));
    return box.children(pk.list.map((s) => {
      const mine = s.id === current;
      const term = this.terminalOf(s.id, s.terminal);
      return h_flex().id(`ss-${s.id}`).px(10).py(6).gap(10).rounded(6).items_center().text_size(12.5)
        .when(!mine, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => this.d.open(s.id, cx)))
        .child(div().flex_1().min_w(0).truncate().text_color(mine ? t.accent : t.foreground).child(s.title))
        .when(Boolean(term), (el) => el.child(div().text_size(12).text_color(t.blocked).child(`open in ${term}`)))
        .child(div().text_size(12).text_color(t.dim).child(mine ? "this pane" : ago(s.modified)));
    }));
  }

  // Shown when this pane's session is also open in a live Claude terminal.
  clash(t: Theme) {
    const rec = this.terminalOf(this.d.transcript.session?.sessionId, this.recorded);
    if (!rec) return null;
    return band("clash", `This session is also open in ${rec}: don't take turns in both, the conversation would split.`, t);
  }
}

// The hc terminal whose `claude` last recorded this session (hooks/session-start.sh), or null.
async function recordedTerminal(session: string, machine: string | null) {
  const find = 'cd "$HOME/.local/state/herdr-acp-view/terminals" 2>/dev/null && grep -l -F -- "$1" $(ls -t -- *.json 2>/dev/null) 2>/dev/null | head -n 1';
  const r = await exec("sh", ["-c", find, "sh", session], { on: machine }).catch((): null => null);
  const name = r?.stdout.trim();
  return name ? name.replace(/\.json$/, "") : null;
}

function ago(ms: number) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(ms).toISOString().slice(0, 10);
}
