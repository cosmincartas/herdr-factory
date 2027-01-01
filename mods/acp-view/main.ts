// Claude Code over ACP in a pane of its own: Markdown, Mermaid diagrams and
// images rendered natively, tool calls as cards, permission prompts as buttons,
// Claude's questions (AskUserQuestion, as ACP form elicitations) as a form
// docked above the composer.
//
// The pane isn't tied to a terminal. It owns one session at a time, in its
// folder: a new one, or any earlier Claude Code session there (Sessions).
//
// Each part of the pane is a class of views/ with its own state, which gets from here only what it names: the composer
// and its / list (composer.ts), the question form (question.ts), the code blocks' editors (code-blocks.ts), the
// transcript (transcript.ts), the Sessions list (sessions.ts) and the controls under the message box (controls.ts).
// This file keeps the session, its connection, the header and the layout.
//
// Two ways this mod runs:
//   launcher  `mod.open:acp-view` (a key): splits the focused pane with a new
//             ACP pane in its folder, then closes itself.
//   pane      props {id, cwd, tab, machine}. Its folder, session id and bridge live in
//             this copy's localStorage, so a reload or an app restart
//             reconnects to the bridge, or resumes the session in a new one.
//   new tab   props {id, cwd, machine, adoptTab: true} from `tab.new {mod: "acp-view"}`
//             (factory-new-menu). A mod pane isn't told its tab, so it waits
//             until it is the shown tab's only, focused pane, keeps that tab
//             id in its store, and only then starts the bridge with its labels.
//             Its bridge is detached: no pane; factory-side's agents list shows it.
//
// Claude and its bridge run on the machine of the pane's space, in `cwd` there
// (null: its home folder); this code always runs in the window that shows the pane.
//
// The bridge runs in an hc terminal with a pane in this tab (link.ts), so the
// session is an hc agent: it is in the Agents sidebar, and agents Claude starts
// with `hc run` are its sub-agents and report to it. The header shows its address.
//
// Key:  keys.json  "ctrl-shift-a": "mod.open:acp-view"

import { View, div } from "gpui-kit";
import type { AsyncContext, Context, FocusHandle } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, focused, home, checking, nextCommand, spaces, agents, panes, notify, playSound, closeOverlay, run, shared, setShared } from "herdr";
import { Link } from "./link.ts";
import { Copied, SPIN, PROSE_SIZES, newId, prose, chip, meter, band, shortPath } from "./views/ui.ts";
import { CodeBlocks } from "./views/code-blocks.ts";
import { Sessions } from "./views/sessions.ts";
import { Controls } from "./views/controls.ts";
import { QuestionForm } from "./views/question.ts";
import { Composer } from "./views/composer.ts";
import { TranscriptView } from "./views/transcript.ts";
import { bareOf, idOn, machineOf } from "../../shared/runs/machine.ts";
import { Store } from "./data/store.ts";
import { Transcript } from "./logic/transcript.ts";
import type { FromView, ToView } from "../../shared/acp/contract.ts";
import type { Theme } from "../../shared/ui/elements.ts";
import { tokens } from "../../shared/ui/text.ts";

export default class AcpView extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare launcher: boolean;
  declare store: Store;
  declare transcript: Transcript;
  declare codes: CodeBlocks;
  declare working: number;
  declare size: { width: number; height: number } | null;
  declare busy: boolean;
  declare sessions: Sessions;
  declare controls: Controls;
  declare conversation: TranscriptView;
  declare focus: FocusHandle;
  declare form: QuestionForm;
  declare tab: string | null;
  declare cwd: string | null;
  declare composer: Composer;
  declare link?: Link;
  declare terminal?: string | null;
  declare copied: Copied;

  init(_props: unknown, cx: AsyncContext) {
    const p = props() ?? {};
    if (p.overlay && !p.id) {
      this.launcher = true;
      if (!checking()) cx.spawn(async () => this.openPane(p.overlay));
      return;
    }
    this.store = new Store();
    this.transcript = new Transcript();
    this.working = 0;
    this.size = null;
    this.busy = false;
    this.focus = cx.focus_handle();

    const st = this.store;
    this.tab = st.get("tab") ?? shownTab(p.tab);
    this.cwd = st.get("cwd") ?? p.cwd ?? (this.machine() ? null : home());
    st.set("cwd", this.cwd);
    const send = (msg: FromView) => this.link?.send(msg);
    const size = () => this.size;
    this.copied = new Copied();
    this.codes = new CodeBlocks({ copied: this.copied, replaced: () => this.sessions.shown });
    this.conversation = new TranscriptView({ transcript: this.transcript, send, cwd: () => this.cwd, size, copied: this.copied, code: (s, id, t) => this.codes.draw(s, id, t) });
    this.form = new QuestionForm({ transcript: this.transcript, focus: cx.focus_handle(), send, size, done: () => this.composer.focus() });
    this.composer = new Composer({ transcript: this.transcript, send, live: () => this.link?.state === "live", working: () => this.working,
      asking: () => this.form.open, stop: () => this.cancel(), sent: () => this.conversation.toEnd() });
    this.controls = new Controls({ transcript: this.transcript, cycleMode: () => this.cycleMode(), setConfig: (id, value) => this.setConfig(id, value) });
    this.sessions = new Sessions({ transcript: this.transcript, store: this.store, machine: () => this.machine(), connected: () => Boolean(this.link),
      list: () => this.link.script("sessions.mjs", [this.cwd ?? "", "40"]), open: (id, cx) => this.switchTo(id, cx) });
    this.composer.bindKeys(cx);

    if (checking()) return;
    if (!this.tab && p.adoptTab) this.adoptTab(cx);
    else this.connect(cx);

    cx.spawn(async (cx) => {
      for (;;) {
        // Herdr's types have a command as a string only.
        const c = await nextCommand() as string & { name?: string };
        if (c === "focus" || c?.name === "focus") this.composer.focus();
        if (c?.name === "stop" || c === "stop") this.cancel();
        cx.notify();
      }
    });
    cx.timer.after(300, () => this.composer.focus());
  }

  // Where the session runs: null is this computer. The tab says it, as each window
  // has its own names for machines; the props only until the tab is known.
  machine() { return this.tab ? machineOf(this.tab) : props()?.machine ?? null; }

  // A pane from `tab.new {mod}` isn't told its tab. Its tab is one whose only
  // pane is an acp-view pane (a started one also has its bridge's pane there)
  // and that no other ACP pane has claimed. Prefer the focused one; with several
  // and none focused, wait for them to settle. After 5 s, start without labels.
  adoptTab(cx: AsyncContext, tries = 50) {
    const claimed = (shared("acp-view.tabs") ?? {}) as Record<string, unknown>;
    const byTab = new Map();
    for (const x of panes()) byTab.set(x.tab, [...(byTab.get(x.tab) ?? []), x]);
    const free = [...byTab].filter(([tab, ps]) => ps.length === 1 && ps[0].mod === "acp-view" && !(tab in claimed)).map(([tab]) => tab);
    const f = focused()?.tab;
    const tab = free.includes(f) ? f : free.length === 1 || (tries <= 0 && free.length) ? free[0] : null;
    if (tab) {
      this.tab = tab;
      this.store.set("tab", tab);
      this.connect(cx);
    } else if (tries <= 0) {
      console.warn("acp-view: could not find this pane's new tab; the bridge starts without Herdr labels");
      this.connect(cx);
    } else cx.timer.after(100, () => this.adoptTab(cx, tries - 1));
  }

  // Which tab each ACP pane uses, so a new pane doesn't take one already in use.
  claimTab() {
    if (!this.tab) return;
    setShared("acp-view.tabs", { ...((shared("acp-view.tabs") ?? {}) as Record<string, unknown>), [this.tab]: props()?.id ?? true });
  }

  connect(cx: Context) {
    this.claimTab();
    const st = this.store;
    this.link = new Link({
      machine: this.machine(),
      cwd: this.cwd,
      pane: props()?.id ?? null,
      tab: this.tab,
      detached: Boolean(props()?.adoptTab || props()?.detached),
      store: st,
      resumeOf: () => st.get("session"),
      onEvent: (msg, cx) => this.onEvent(msg, cx),
      onState: () => {},
    }).start(cx);
  }

  // The pane going away (closed, a reload, quitting; a hidden tab keeps it):
  // the bridge ends 20 s later unless a view reconnects, but never mid-turn.
  // A pane that comes back resumes its session in a new bridge.
  async close() {
    if (this.launcher) return;
    await this.link?.close();
  }

  // The launcher: a new ACP pane to the right of the focused pane, in its folder.
  async openPane(own: string) {
    try {
      // State from the old one-window-per-terminal version.
      if (shared("acp-view.state")) setShared("acp-view.state", null);
      if (shared("acp-view.windows")) setShared("acp-view.windows", null);
      const f = focused();
      const space = spaces().find((s) => s.id === f?.space);
      const machine = space?.machine ?? null;
      // A mod pane (another ACP pane) has no folder: use a terminal's in the same tab.
      const near = panes().find((x) => x.tab === f?.tab && x.terminal && x.cwd)?.cwd;
      const cwd = f?.cwd || near || space?.folder || (machine ? null : home());
      run("pane.split", { direction: "right", ...(f?.pane ? { pane: f.pane } : {}), mod: "acp-view", props: { id: newId(), cwd, machine, tab: f?.tab ?? null } });
    } finally {
      closeOverlay(own);
    }
  }

  // --- sessions --------------------------------------------------------------------

  // A new session (null) or an earlier one, in place of the current one.
  switchTo(id: string | null, cx: Context) {
    if (this.busy) return;
    if (this.working) {
      notify({ title: "Claude is working", body: "Stop the turn first (or let it finish).", level: "warning" });
      return;
    }
    this.busy = true;
    this.sessions.close();
    this.form.syncAsk(null);
    cx.notify();
    cx.spawn(async (cx) => {
      await this.link?.shutdown();
      this.store.set("session", id);
      this.transcript.reset();
      this.composer.dropAttachments();
      this.conversation.follow = true;
      this.busy = false;
      this.connect(cx);
      cx.notify();
    });
  }

  // --- events from the bridge ---------------------------------------------------

  onEvent(msg: ToView, cx: Context) {
    switch (msg.t) {
      case "hello":
        this.transcript.reset();
        for (const ev of msg.history ?? []) this.transcript.apply(ev);
        // Cleared while this view was away: don't resume the session from before.
        if (msg.history?.some((ev) => ev.t === "cleared")) {
          this.store.set("session", msg.history.some((ev) => ev.t === "user") ? this.transcript.session?.sessionId : null);
        }
        this.working = msg.working ?? 0;
        this.terminal = idOn(this.machine(), msg.terminal ?? null);
        if (!this.cwd) this.store.set("cwd", (this.cwd = msg.cwd));
        this.sessions.lookUpTerminal(this.transcript.session?.sessionId, cx);
        break;
      case "asset":
        this.conversation.assetArrived(msg);
        break;
      case "working":
        this.working = msg.working;
        break;
      case "cleared":
        this.transcript.apply(msg);
        this.store.set("session", null);
        this.conversation.follow = true;
        break;
      case "session":
        this.transcript.apply(msg);
        this.sessions.lookUpTerminal(msg.sessionId, cx);
        this.reapplyConfig();
        break;
      default:
        this.transcript.apply(msg);
        this.attention(msg);
        // Only a session with a prompt in it has a transcript to load later.
        if (msg.t === "user" && this.transcript.session?.sessionId) this.store.set("session", this.transcript.session.sessionId);
    }
    this.form.syncAsk(this.transcript.pendingQuestion);
    if (this.conversation.follow) this.conversation.scrollToEnd();
  }

  // Herdr only alerts for agents it lists. When the bridge's terminal is one,
  // Herdr does it; else say it here when the person is looking at another tab.
  attention(msg: ToView) {
    if (focused()?.tab === this.tab) return;
    if (this.terminal && agents().some((a) => a.address === this.terminal)) return;
    const title = this.transcript.title ?? "Claude (ACP)";
    if (msg.t === "permission" || msg.t === "question") {
      playSound("blocked");
      const body = msg.t === "question" ? msg.message || "Claude has a question" : msg.toolCall?.title ?? "Permission requested";
      notify({ title: `${title} needs you`, body, level: "warning", action: this.tab ? { name: "tab.select", args: { id: this.tab } } : undefined });
    } else if (msg.t === "turn_end") {
      playSound("done");
      notify({ title: `${title} finished`, body: this.folder(), level: "success", action: this.tab ? { name: "tab.select", args: { id: this.tab } } : undefined });
    }
  }

  // --- actions --------------------------------------------------------------------

  cancel() {
    this.link?.send({ t: "cancel" });
  }

  cycleMode() {
    const modes = this.transcript.session?.modes?.availableModes ?? [];
    if (!modes.length) return;
    const i = modes.findIndex((m) => m.id === this.transcript.mode);
    this.link?.send({ t: "mode", modeId: modes[(i + 1) % modes.length].id });
  }

  // Model and effort picks. The pane keeps them, so a new session (+ New, a
  // resumed one, a restarted bridge) runs with them too.
  setConfig(configId: string, value: unknown) {
    if (!this.link?.send({ t: "config", configId, value })) return;
    this.store.set("config", { ...(this.store.get("config") ?? {}), [configId]: value });
  }

  // A fresh session starts on Claude Code's defaults: send the pane's picks
  // that differ, model first (it changes the effort levels on offer).
  reapplyConfig() {
    const picks = this.store.get("config") ?? {};
    const order = ["model", "thought_level"];
    for (const cat of order) {
      const o = this.transcript.option(cat);
      const want = o && picks[o.id];
      if (want && want !== o.currentValue && o.choices.some((c) => c.value === want)) this.link?.send({ t: "config", configId: o.id, value: want });
    }
  }

  // --- drawing ----------------------------------------------------------------------

  render(cx: Context) {
    if (this.launcher) return div();
    // Herdr's types have theme() as strings, gpui-kit's want a Color.
    const t = theme() as Theme;
    const clash = this.sessions.clash(t);
    this.codes.startFrame();
    const view = v_flex().id("root").size_full().bg(t.background).text_color(t.foreground).text_size(13.5)
      .track_focus(this.focus)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_drop((e, cx) => { this.composer.attach(e.paths ?? []); cx.notify(); })
      .child(this.header(t))
      .when(Boolean(clash), (el) => el.child(clash))
      .when(this.link?.state === "error" && Boolean(this.link.error), (el) => el.child(band("why", this.link.error, t)
        .when(this.link.refused, (el) => el.child(h_flex().pt(4).child(chip("retry", "Try again", t, (_e, cx) => this.link.retry(cx), "Connect again, once you have logged in"))))))
      .child(this.conversation.area(t, this.sessions.shown ? this.sessions.draw(t) : null))
      .when(!this.conversation.follow && !this.sessions.shown, (el) => el.child(this.conversation.jump(t)))
      .when(Boolean(this.transcript.plan) && !this.sessions.shown, (el) => el.child(this.conversation.plan(this.transcript.plan, t)))
      .child(this.composer.draw(t, this.form.draw(t), this.controls.draw(t)));
    this.codes.endFrame(cx);
    return view;
  }

  // The session's folder; one on another machine in full, after its name.
  folder() {
    const machine = this.machine();
    return machine ? `${machine}:${this.cwd ?? "~"}` : shortPath(this.cwd, null);
  }

  header(t: Theme) {
    const tr = this.transcript;
    const state = this.busy ? "starting" : this.link?.state ?? "starting";
    const status = state === "error" ? this.link?.refused ? "Not connected" : "Reconnecting…"
      : tr.status ?? (state === "starting" ? "Starting…" : this.working ? "Working" : tr.exited ? "Exited" : "Ready");
    const used = tr.usage?.used, size = tr.usage?.size;
    return h_flex().id("header").h(34).px(12).gap(10).items_center().bg(t.chrome).border_b_1().border_color(t.border).text_size(12)
      .child(div().text_color(t.accent).font_semibold().child("✻"))
      .child(div().font_semibold().truncate().max_w(320).child(tr.title ?? "Claude"))
      .child(div().text_color(t.dim).truncate().flex_1().min_w(0).child(this.folder()))
      .when(Boolean(used && size), (el) => el.child(contextMeter(used, size, t)))
      .when(Boolean(tr.cost), (el) => el.child(div().text_color(t.dim).child(`$${tr.cost.amount.toFixed(2)}`)))
      .when(Boolean(this.terminal), (el) => el.child(chip("hc", this.terminal, t, () => (panes().some((x) => x.terminal === this.terminal) ? run("pane.focus", { terminal: this.terminal }) : run("terminal.peek", { terminal: this.terminal })), "This session's hc address: its terminal")))
      .child(h_flex().gap(5).items_center().text_color(state === "error" ? t.blocked : this.working ? t.working : t.muted)
        .when(Boolean(this.working) || state === "starting", (el) => el.child(div().frames(SPIN, 90).child(SPIN[0])))
        .child(div().truncate().max_w(220).child(status)))
      .child(chip("prose", `Aa ${prose().size}`, t, (_e, cx) => {
        setShared("acp-view.prose", PROSE_SIZES[(PROSE_SIZES.indexOf(prose().size) + 1) % PROSE_SIZES.length]);
        cx.notify();
      }, "Text size of the conversation, in every ACP pane"))
      .child(chip("sessions", this.sessions.shown ? "✕ Sessions" : "Sessions", t, (_e, cx) => this.sessions.togglePicker(cx), "Resume an earlier session in this folder"))
      .child(chip("new", "+ New", t, (_e, cx) => this.switchTo(null, cx), "Start a new session in this folder"));
  }
}

// --- helpers ---------------------------------------------------------------------------

// How full the context window is; the numbers are in the tooltip.
function contextMeter(used: number, size: number, t: Theme) {
  const part = used / size;
  const color = part >= 0.9 ? t.blocked : part >= 0.7 ? t.working : t.accent;
  return h_flex().id("context").gap(6).items_center().text_color(part >= 0.7 ? color : t.dim)
    .tooltip(`Context: ${tokens(used)} of ${tokens(size)} tokens used`)
    .child(meter(48, part, color, t))
    .child(div().child(`${Math.round(part * 100)}%`));
}

// The tab of the props as this window names it. Another window that shows the same tab
// (Herdr on that machine itself, say) made the pane, and has other names for machines.
function shownTab(tab: string) {
  if (!tab) return null;
  const tabs = panes().filter((x) => x.mod === "acp-view").map((x) => x.tab);
  return tabs.includes(tab) ? tab : tabs.find((x) => bareOf(x) === bareOf(tab)) ?? tab;
}
