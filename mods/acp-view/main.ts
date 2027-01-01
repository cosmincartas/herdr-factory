// Claude Code over ACP in a pane of its own: Markdown, Mermaid diagrams and
// images rendered natively, tool calls as cards, permission prompts as buttons,
// Claude's questions (AskUserQuestion, as ACP form elicitations) as a form
// docked above the composer.
//
// The pane isn't tied to a terminal. It owns one session at a time, in its
// folder: a new one, or any earlier Claude Code session there (Sessions).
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

import { View, div, image } from "gpui-kit";
import type { AsyncContext, ClickEvent, Color, Context, Element, FocusHandle } from "gpui-kit";
import type { ScrollHandle as Scroll, TextareaState as Textbox } from "gpui-base";
import { v_flex, h_flex, TextView, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { theme, props, focused, home, checking, exec, appHome, nextCommand, settings, spaces, agents, panes, notify, playSound, closeOverlay, run, shared, setShared, writeTextFile } from "herdr";
import { Link } from "./link.ts";
import { Copied, SPIN, PROSE_SIZES, newId, md, monoFont, prose, mono, diffText, wash, tinted, chip, meter, button, band, fmtK, shortPath } from "./views/ui.ts";
import { CodeBlocks } from "./views/code-blocks.ts";
import { Sessions } from "./views/sessions.ts";
import { Controls } from "./views/controls.ts";
import { QuestionForm } from "./views/question.ts";
import { bareOf, idOn, machineOf } from "../../shared/runs/machine.ts";
import { Store } from "./data/store.ts";
import { Transcript } from "./logic/transcript.ts";
import { segments, hashKey, fence } from "./logic/segments.ts";
import { slashMatches, completion, commandRanges, kindLabel } from "./logic/slash.ts";
import { rows, gapBefore, groupTitle, running, diffStat, duration, turnTokens } from "./logic/groups.ts";
import { answerLines } from "./logic/questions.ts";
import type { Theme } from "../../shared/runs/ui.ts";
import type { Segment } from "./logic/segments.ts";
import type { Group, Row } from "./logic/groups.ts";
import type { BannerItem, ChunkItem, PermissionItem, QuestionItem, ToolItem, TurnItem } from "./logic/transcript.ts";
import type { Block, Command, FromView, Render, ToolContent, ToView } from "../../shared/acp/contract.ts";

/** A picture asked for with `render`, and its `asset` once it is there. */
type Asset = { state: "pending" | "ok" | "error"; path?: string; width?: number; height?: number; error?: string };
/** A segment of HTML or Mermaid. */
type Drawn = Extract<Segment, { kind: "mermaid" | "html" }>;

const SLASH_KEYS = [
  ["up", "acp_slash_up"], ["ctrl-p", "acp_slash_up"],
  ["down", "acp_slash_down"], ["ctrl-n", "acp_slash_down"],
  ["tab", "acp_slash_complete"], ["escape", "acp_slash_close"],
];
const PLACEHOLDER = "Message Claude — Enter to send, Shift+Enter for a new line, paste or drop images to attach";
const KIND: Record<string, string> = { read: "≡", edit: "✎", delete: "⌫", move: "⇄", search: "⌕", execute: "❯", think: "◌", fetch: "⇣", switch_mode: "⇆", other: "◇" };
const MAX_TOOL_TEXT = 6000;
// What may be wider than the text column: diffs, diagrams, pictures.
const WIDE = 960;
const CLEAR = "#00000000";

export default class AcpView extends View {
  // declare: a field is a property only once it is assigned (init, mostly)
  declare launcher: boolean;
  declare store: Store;
  declare transcript: Transcript;
  declare assets: Map<string, Asset>;
  declare codes: CodeBlocks;
  declare toggled: Set<string>;
  declare attachments: string[];
  declare pasting: Promise<void> | null;
  declare follow: boolean;
  declare working: number;
  declare size: { width: number; height: number } | null;
  declare busy: boolean;
  declare sessions: Sessions;
  declare controls: Controls;
  declare scroll: Scroll;
  declare focus: FocusHandle;
  declare slashIndex: number;
  declare slashClosed: string | null;
  declare slashScroll: Scroll;
  declare marked: string;
  declare form: QuestionForm;
  declare tab: string | null;
  declare cwd: string | null;
  declare input: Textbox;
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
    this.assets = new Map();
    this.toggled = new Set();
    this.attachments = [];
    this.pasting = null;
    this.follow = true;
    this.working = 0;
    this.size = null;
    this.busy = false;
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
    // The `/` panel: the highlighted command, and the text Esc closed it on.
    this.slashIndex = 0;
    this.slashClosed = null;
    this.slashScroll = ScrollHandle.new();
    // The composer's text when its commands were last marked; see markCommands.
    this.marked = "";

    const st = this.store;
    this.tab = st.get("tab") ?? shownTab(p.tab);
    this.cwd = st.get("cwd") ?? p.cwd ?? (this.machine() ? null : home());
    st.set("cwd", this.cwd);
    const send = (msg: FromView) => this.link?.send(msg);
    const size = () => this.size;
    this.copied = new Copied();
    this.codes = new CodeBlocks({ copied: this.copied, replaced: () => this.sessions.shown });
    this.form = new QuestionForm({ transcript: this.transcript, focus: cx.focus_handle(), send, size, done: () => this.input.focus() });
    this.controls = new Controls({ transcript: this.transcript, cycleMode: () => this.cycleMode(), setConfig: (id, value) => this.setConfig(id, value) });
    this.sessions = new Sessions({ transcript: this.transcript, store: this.store, machine: () => this.machine(), connected: () => Boolean(this.link),
      list: () => this.link.script("sessions.mjs", [this.cwd ?? "", "40"]), open: (id, cx) => this.switchTo(id, cx) });

    // No placeholder of its own: the composer draws it, or Claude's suggested next message.
    this.input = TextareaState.new({});
    this.input.set_auto_grow(1, 10);
    this.input.on("submit", (e, cx) => {
      if (e?.shift) return;
      const list = this.slashList();
      if (list?.length) this.chooseSlash(list[Math.min(this.slashIndex, list.length - 1)], true, cx);
      else this.submit(cx);
    });
    this.input.on("change", (_e, cx) => {
      this.slashIndex = 0;
      if (this.input.value() !== this.slashClosed) this.slashClosed = null;
      // Marking is a step of its own for Undo and leaves the text as it was:
      // marking again after that step is undone would trap Undo there.
      if (this.input.value() !== this.marked) this.markCommands();
      cx.notify();
    });
    // A paste with no text in it: attach the clipboard's image.
    this.input.on("paste_other", (_e, cx) => this.pasteImage(cx));
    // The `/` panel's keys. "AcpSlash > Input" matches at the textarea itself,
    // as deep as its own bindings, and a later binding wins a tie. Each context
    // is bound on its own: a list is all-or-nothing, so one predicate the app
    // can't parse must not take the other down with it.
    for (const context of ["AcpSlash > Input", "AcpSlash"]) {
      try {
        cx.bind_keys(SLASH_KEYS.map(([keystroke, action]) => ({ keystroke, action, context })));
      } catch {}
    }
    // Tab takes the suggested message while the composer is empty and shows one.
    for (const context of ["AcpSuggest > Input", "AcpSuggest"]) {
      try {
        cx.bind_keys([{ keystroke: "tab", action: "acp_suggest_accept", context }]);
      } catch {}
    }

    if (checking()) return;
    if (!this.tab && p.adoptTab) this.adoptTab(cx);
    else this.connect(cx);

    cx.spawn(async (cx) => {
      for (;;) {
        // Herdr's types have a command as a string only.
        const c = await nextCommand() as string & { name?: string };
        if (c === "focus" || c?.name === "focus") this.input.focus();
        if (c?.name === "stop" || c === "stop") this.cancel();
        cx.notify();
      }
    });
    cx.timer.after(300, () => this.input.focus());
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
      this.attachments = [];
      this.follow = true;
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
        this.assets.set(msg.key, msg.error ? { state: "error", error: msg.error } : { state: "ok", path: msg.path, width: msg.width, height: msg.height });
        break;
      case "working":
        this.working = msg.working;
        break;
      case "cleared":
        this.transcript.apply(msg);
        this.store.set("session", null);
        this.follow = true;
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
    if (this.follow) this.scrollToEnd();
  }

  scrollToEnd() {
    // The "end" sentinel: after the rows (or after the empty-state card).
    this.scroll.scroll_to_item(Math.max(1, rows(this.transcript.items).length));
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

  submit(cx: Context) {
    // An image still being pasted belongs to this message.
    if (this.pasting) {
      cx.spawn(async (cx) => { await this.pasting; this.submit(cx); });
      return;
    }
    const text = this.input.value().replace(/\s+$/, "");
    if (!text && !this.attachments.length) return;
    if (!this.link?.send({ t: "prompt", text, images: this.attachments })) return;
    this.input.set_value("");
    this.marked = "";
    this.attachments = [];
    this.follow = true;
    this.scrollToEnd();
    cx.notify();
  }

  cancel() {
    this.link?.send({ t: "cancel" });
  }

  // Claude's predicted next message, while the composer is empty and it's the person's turn.
  suggested() {
    const tr = this.transcript;
    if (this.working || tr.exited || this.form.open || tr.pendingPermission || this.input.value()) return null;
    return tr.suggestion;
  }

  takeSuggestion(cx: Context) {
    const text = this.suggested();
    if (!text) return;
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.markCommands();
    this.input.focus();
    cx.notify();
  }

  // The commands the `/` panel offers for the composer's text, or null when it's closed.
  slashList() {
    const text = this.input.value();
    if (text === this.slashClosed) return null;
    return slashMatches(this.transcript.commands, text);
  }

  // Enter (run) sends a command that takes no input, or one whose whole name
  // is typed already; otherwise, and on Tab or a click, the name goes in the
  // composer for its arguments to follow.
  chooseSlash(c: Command, run: boolean, cx: Context) {
    if (run && (!c.input || this.input.value() === `/${c.name}`)) {
      this.input.set_value(`/${c.name}`);
      this.submit(cx);
      return;
    }
    const text = completion(c);
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.markCommands();
    this.input.focus();
    cx.notify();
  }

  // Makes the commands named in the composer inline tokens, which it draws in
  // color; value() keeps their text. A token is deleted whole, so a name only
  // becomes one once a space or a new line follows it, and is text again when
  // more is typed onto it.
  markCommands() {
    const text = this.input.value();
    this.marked = text;
    const want = commandRanges(this.transcript.commands, text).filter((r) => /\s/.test(text[r.end] ?? ""));
    const have = this.input.tokens();
    const same = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start === b.start && a.end === b.end;
    const stale = have.filter((h) => !want.some((r) => same(r, h.range)));
    const fresh = want.filter((r) => !have.some((h) => same(r, h.range)));
    if (!stale.length && !fresh.length) return;
    const cursor = this.input.selected_range();
    for (const { range, token } of stale) {
      this.input.set_selected_range(range);
      this.input.replace(token.text);
    }
    for (const r of fresh) this.input.replace_range_with_token(r, { id: newId(), text: text.slice(r.start, r.end) });
    this.input.set_selected_range(cursor);
  }

  // ↑/↓ (or Ctrl+P/Ctrl+N) move the highlight, Tab completes, Esc closes.
  // These come in as actions (SLASH_KEYS), not key events: the textarea's own
  // bindings (move the cursor, indent, unselect) run before any on_key_down
  // above it, so a key handler on the composer never sees these keys.
  slashAction(what: "up" | "down" | "complete" | "close", cx: Context) {
    const list = this.slashList();
    if (!list?.length) return;
    const sel = Math.min(this.slashIndex, list.length - 1);
    if (what === "complete") this.chooseSlash(list[sel], false, cx);
    else if (what === "close") this.slashClosed = this.input.value();
    else {
      this.slashIndex = (sel + (what === "down" ? 1 : -1) + list.length) % list.length;
      this.slashScroll.scroll_to_item(this.slashIndex);
    }
    cx.notify();
  }

  permit(id: string, optionId: string) {
    this.link?.send({ t: "permit", id, optionId });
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

  attach(paths: string[]) {
    for (const p of paths) if (/\.(png|jpe?g|gif|webp)$/i.test(p) && !this.attachments.includes(p)) this.attachments.push(p);
  }

  // The mod API reads only text from the clipboard, so a script saves the image to a file.
  pasteImage(cx: Context) {
    if (this.pasting) return;
    this.pasting = exec("sh", [`${appHome()}/mods/acp-view/clipboard-image.sh`], { timeout: 10000 })
      .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }))
      .then((r) => {
        this.pasting = null;
        if (r.code === 0) this.attach([r.stdout.trim()]);
        else notify({ title: "Could not paste an image", body: r.stderr.trim() || "Reading the clipboard failed", level: "warning" });
      });
    cx.spawn(async (cx) => { await this.pasting; cx.notify(); });
  }

  asset(key: string, request: Pick<Render, "kind" | "src" | "colors">) {
    let a = this.assets.get(key);
    if (!a) {
      a = { state: "pending" };
      if (this.link?.send({ t: "render", key, ...request })) this.assets.set(key, a);
    }
    return a;
  }

  // --- drawing ----------------------------------------------------------------------

  render(cx: Context) {
    if (this.launcher) return div();
    // Herdr's types have theme() as strings, gpui-kit's want a Color.
    const t = theme() as Theme;
    const items = this.transcript.items;
    const clash = this.sessions.clash(t);
    this.codes.startFrame();
    const list = rows(items);
    const view = v_flex().id("root").size_full().bg(t.background).text_color(t.foreground).text_size(13.5)
      .track_focus(this.focus)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_drop((e, cx) => { this.attach(e.paths ?? []); cx.notify(); })
      .child(this.header(t))
      .when(Boolean(clash), (el) => el.child(clash))
      .when(this.link?.state === "error" && Boolean(this.link.error), (el) => el.child(band("why", this.link.error, t)
        .when(this.link.refused, (el) => el.child(h_flex().pt(4).child(chip("retry", "Try again", t, (_e, cx) => this.link.retry(cx), "Connect again, once you have logged in"))))))
      .child(v_flex().id("scroll").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .on_scroll_wheel((e, cx) => {
          if ((e.delta?.y ?? 0) > 0 && this.follow) { this.follow = false; cx.notify(); }
        })
        .px(22).pt(16).pb(10)
        .children(this.sessions.shown ? [this.sessions.draw(t)] : [
          ...(items.length ? [] : [this.empty(t)]),
          ...list.map((it, i) => this.row(it, gapBefore(list[i - 1], it, (x) => x.kind === "tool" && this.isOpen(x)), t)),
          div().id("end").h(2),
        ]))
      .when(!this.follow && !this.sessions.shown, (el) => el.child(h_flex().justify_center().pb(4)
        .child(h_flex().id("jump").px(10).py(3).rounded(10).bg(t.raised).border_1().border_color(t.border).text_size(12).text_color(t.muted)
          .cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.follow = true; this.scrollToEnd(); cx.notify(); })
          .child("↓ Latest"))))
      .when(Boolean(this.transcript.plan) && !this.sessions.shown, (el) => el.child(this.plan(this.transcript.plan, t)))
      .child(this.composer(t));
    this.codes.endFrame(cx);
    return view;
  }

  // One row of the transcript, in a centered column of a readable width.
  row(it: Row, gap: number, t: Theme) {
    const wide = it.kind === "agent" // its segments pick their own width
      || (it.kind === "tool" && this.isOpen(it) && (it.children?.length || hasDiff(it)));
    return h_flex().id(`r-${it.uid}`).w_full().flex_shrink_0().justify_center().pt(gap)
      .child(div().w_full().min_w(0).max_w(wide ? WIDE : prose().width).child(this.item(it, t)));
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

  empty(t: Theme) {
    return v_flex().pt(40).gap(6).items_center().text_color(t.dim)
      .child(div().text_size(28).text_color(t.accent).child("✻"))
      .child(div().text_size(14).text_color(t.muted).child("Claude Code, rendered"))
      .child(div().text_size(12).child("Markdown, Mermaid diagrams and images show inline."));
  }

  // `nested`: a step inside a subagent's card, not a row of the transcript.
  item(it: Row, t: Theme, nested = false): Element {
    switch (it.kind) {
      case "user": return this.user(it, t);
      case "agent": return this.agent(it, t, nested);
      case "thought": return this.thought(it, t);
      case "group": return this.group(it, t);
      case "tool": return it.children?.length ? this.subagent(it, t) : this.tool(it, t);
      case "permission": return this.permission(it, t);
      case "question": return this.question(it, t);
      case "turn": return this.turn(it, t);
      case "banner": return this.banner(it, t);
      case "notice": return div().id(`n-${it.uid}`).text_size(12).text_color(t.dim).child(it.text);
      case "error": return div().id(`e-${it.uid}`).px(10).py(6).rounded(6).bg(t.raised).text_size(12).text_color(t.blocked).child(it.text);
      default: return div();
    }
  }

  user(it: ChunkItem, t: Theme) {
    const i = it.uid;
    return h_flex().id(`u-${i}`).justify_end().child(
      readable(v_flex()).max_w(this.columnWidth() * 0.85).px(12).py(8).gap(6).rounded(10).bg(t.raised).border_1().border_color(t.border)
        .children(it.text ? segments(it.text).map((s, j) => this.segment(s, `u${i}-${j}`, t, this.transcript.commands)) : [])
        .children(it.images.map((a, j) => this.picture(`ui-${i}-${j}`, a, t, 240))));
  }

  agent(it: ChunkItem, t: Theme, nested: boolean) {
    const i = it.uid;
    const col = prose().width;
    const box = (el: Element, w: number) => div().w_full().min_w(0).max_w(w > col ? WIDE : col).child(el);
    return readable(v_flex()).id(`a-${i}`).gap(12).w_full().when(!nested, (el) => el.items_center())
      .children(segments(it.text).map((s, j) => box(this.segment(s, `${i}-${j}`, t), this.naturalWidth(s, t))))
      .children(it.images.map((a, j) => box(this.picture(`ai-${i}-${j}`, a, t), a.width ?? 0)));
  }

  // How wide a segment would like to be: a diagram's or a picture's own width, once known.
  naturalWidth(s: Segment, t: Theme) {
    if (s.kind === "mermaid" && s.closed) return (this.asset(...mermaidAsset(s, t)).width ?? 0) + 18;
    if (s.kind === "img") return this.asset(`f:${s.src}`, { kind: "file", src: s.src }).width ?? 0;
    return 0;
  }

  // Under each finished turn: how long it took, its tokens, and Copy for the reply.
  turn(it: TurnItem, t: Theme) {
    const tok = turnTokens(it.usage);
    const parts = [
      it.note,
      it.ms !== null ? duration(it.ms) : null,
      tok ? `↑ ${fmtK(tok.input)}${tok.cached ? ` (${tok.cached}% cached)` : ""}  ↓ ${fmtK(tok.output)}` : null,
    ].filter(Boolean);
    const copied = this.copied.is(it.uid);
    return h_flex().id(`turn-${it.uid}`).gap(8).items_center().text_size(12).text_color(t.dim)
      .when(parts.length > 0, (el) => el.child(div().child(parts.join(" · "))))
      .when(Boolean(it.reply), (el) => el.child(div().id(`turnc-${it.uid}`).px(6).py(1).rounded(4).cursor_pointer()
        .text_color(copied ? t.done : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Copy Claude's last reply as Markdown")
        .on_click((_e, cx) => this.copied.copy(it.uid, it.reply, cx))
        .child(copied ? "✓ Copied" : "Copy")));
  }

  // A notice from Claude Code: a hook's message, an MCP server that failed, a model fallback.
  banner(it: BannerItem, t: Theme) {
    const [mark, color]: [string, Color] = ({ warning: ["!", t.working], error: ["✕", t.blocked], success: ["✓", t.done] } as Partial<Record<string, [string, Color]>>)[it.severity] ?? ["i", t.accent];
    return h_flex().id(`b-${it.uid}`).w_full().px(10).py(6).gap(8).items_start().rounded(6).bg(t.surface).border_1().border_color(color).text_size(12)
      .child(div().w(10).flex_shrink_0().font_semibold().text_color(color).child(mark))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_medium().child(it.title))
        .when(Boolean(it.description), (el) => el.child(div().text_color(t.muted).child(it.description))));
  }

  // `commands`: the ones to highlight where the text names them.
  segment(s: Segment, id: string, t: Theme, commands: Command[] = null): Element {
    if (s.kind === "md") {
      const view = tinted(md(`md-${id}`, s.text), commandRanges(commands, s.text), t.accent);
      return s.indent ? div().w_full().pl(s.indent * 8).child(view) : view;
    }
    if (s.kind === "img") {
      const a = this.asset(`f:${s.src}`, { kind: "file", src: s.src });
      if (a.state === "ok") return this.picture(`img-${id}`, a, t);
      return div().id(`img-${id}`).text_size(12).text_color(a.state === "error" ? t.blocked : t.dim)
        .child(a.state === "error" ? `[image ${s.alt || s.src}: ${a.error}]` : `Loading ${s.alt || s.src}…`);
    }
    if (s.kind === "html") return this.htmlBlock(s, id, t);
    if (s.kind === "code") return this.codes.draw(s, id, t);
    // mermaid
    const box = (inner: Element) => v_flex().id(`mm-${id}`).w_full().p(8).rounded(8).bg(t.surface).border_1().border_color(t.border).gap(4)
      .child(div().text_size(12).text_color(t.dim).child("mermaid"))
      .child(inner);
    if (!s.closed) return box(h_flex().gap(6).text_size(12).text_color(t.dim).child(div().frames(SPIN, 90).child(SPIN[0])).child("Drawing diagram…"));
    const a = this.asset(...mermaidAsset(s, t));
    if (a.state === "ok") return box(this.picture(`mmi-${id}`, a, t, this.maxWidth() - 18, true));
    if (a.state === "error") return box(v_flex().gap(4)
      .child(div().text_size(12).text_color(t.blocked).child(`Could not draw this diagram: ${a.error}`))
      .child(mono(`mms-${id}`, fence("", s.src))));
    return box(h_flex().gap(6).text_size(12).text_color(t.dim).child(div().frames(SPIN, 90).child(SPIN[0])).child("Drawing diagram…"));
  }

  // ```html: drawn as native HTML text (structure, no CSS or scripts). Source
  // shows the code; Open shows the page with its CSS in the browser. While the
  // block is still being written it shows as code.
  htmlBlock(s: Drawn, id: string, t: Theme) {
    const key = `hs-${id}`;
    const source = !s.closed || this.toggled.has(key);
    const btn = (bid: string, label: string, fn: (e: ClickEvent, cx: Context) => void) => div().id(bid).px(6).h(18).rounded(4).flex().items_center()
      .text_size(12).text_color(t.dim).cursor_pointer().hover((e) => e.bg(t.hover).text_color(t.foreground))
      .on_click(fn).child(label);
    return v_flex().id(`ht-${id}`).w_full().p(8).rounded(8).bg(t.surface).border_1().border_color(t.border).gap(4)
      .child(h_flex().gap(4).items_center()
        .child(div().flex_1().text_size(12).text_color(t.dim).child(s.closed ? "html" : "html · writing…"))
        .when(s.closed, (el) => el
          .child(btn(`hts-${id}`, source ? "Rendered" : "Source", (_e, cx) => { toggle(this.toggled, key); cx.notify(); }))
          .child(btn(`hto-${id}`, "Open", () => this.openHtml(s.src)))))
      .child(source
        ? mono(`htc-${id}`, fence("html", s.src))
        : TextView.html(`htv-${id}`, htmlText(s.src)).selectable(true));
  }

  // The block as a page in the browser: a content-named file next to the pictures.
  async openHtml(src: string) {
    const page = /<html[\s>]/i.test(src) ? src : `<!doctype html>\n<meta charset="utf-8">\n${src}\n`;
    const path = `${appHome()}/mods/acp-view-assets/${hashKey(page)}.html`;
    await writeTextFile(path, page, null).catch(() => {}); // already there: same content
    exec("xdg-open", [path]).catch(() => {});
  }

  // A picture at its natural size (rendered at 2x for diagrams), shrunk to fit.
  picture(id: string, a: { path?: string; width?: number; height?: number }, t: Theme, maxW = this.maxWidth(), retina = false) {
    let w = a.width || 320, h = a.height || 240;
    if (retina) { w = w / 1; h = h / 1; }
    const scale = Math.min(1, maxW / w);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
    return div().id(id).w(w).h(h).rounded(4).overflow_hidden().cursor_pointer()
      .on_click(() => { exec("xdg-open", [`${appHome()}/${a.path}`]).catch(() => {}); })
      .child(image(a.path).size_full());
  }

  thought(it: ChunkItem, t: Theme) {
    const i = it.uid;
    const open = this.toggled.has(`th-${i}`);
    const first = it.text.trim().split("\n")[0] ?? "";
    return v_flex().id(`th-${i}`).gap(4).px(10).text_color(t.muted)
      .child(h_flex().id(`thh-${i}`).min_h(26).items_center().gap(8).text_size(12.5).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { toggle(this.toggled, `th-${i}`); cx.notify(); })
        .child(div().w(14).flex_shrink_0().text_color(t.dim).child(KIND.think)).child(div().flex_shrink_0().child("Thinking"))
        .child(div().truncate().flex_1().min_w(0).text_color(t.dim).child(open ? "" : first))
        .child(div().text_color(t.dim).child(open ? "▾" : "▸")))
      .when(open, (el) => el.child(readable(div(), 13).ml(6).pl(15).pb(4).border_l_1().border_color(t.border).child(md(`thm-${i}`, it.text))));
  }

  // Reads and searches in a row, as one quiet line that opens to their cards.
  group(g: Group, t: Theme) {
    const open = this.toggled.has(g.uid);
    const now = g.items.findLast(running);
    return v_flex().id(`g-${g.uid}`).w_full().gap(4)
      .child(h_flex().id(`gh-${g.uid}`).h(26).px(10).rounded(6).gap(8).items_center().text_size(12.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { toggle(this.toggled, g.uid); cx.notify(); })
        .child(div().w(14).flex_shrink_0().text_color(t.dim).child(KIND.read))
        .child(div().flex_shrink_0().child(groupTitle(g.items)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(oneLine(now?.title ?? "")))
        .child(now ? div().text_color(t.working).frames(SPIN, 90).child(SPIN[0]) : div().text_color(t.dim).child("✓"))
        .child(div().text_color(t.dim).child(open ? "▾" : "▸")))
      .when(open, (el) => el.child(v_flex().ml(16).pl(8).gap(4).border_l_1().border_color(t.border).children(g.items.map((it) => this.tool(it, t)))));
  }

  // A subagent's card: its steps nested inside, and what it is doing now while closed.
  subagent(it: ToolItem, t: Theme) {
    const key = it.toolCallId;
    const open = this.toggled.has(key);
    // Its report, when it has one, is the card's body: the call's own result only points to it.
    const report = it.children.find(isReport);
    const inside = it.children.filter((c) => c !== report);
    const steps = inside.filter((c) => c.kind === "tool");
    const now = running(it) ? steps.at(-1) : null;
    return v_flex().id(`t-${it.uid}`).w_full().rounded(8).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
      .child(this.toolHead(it, open, t, div().flex_shrink_0().text_color(t.dim).text_size(12).child(`${steps.length} ${steps.length === 1 ? "step" : "steps"}`)))
      .when(Boolean(now) && !open, (el) => el.child(h_flex().px(10).pb(6).pl(32).text_size(12).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(oneLine(now.title || "Working…")))))
      .when(open, (el) => el.child(v_flex().px(10).pb(10).pt(8).gap(8).border_t_1().border_color(t.border)
        .child(v_flex().pl(10).gap(6).border_l_2().border_color(t.accent).children(rows(inside).map((c) => this.item(c, t, true))))
        .children(this.toolBody((report ?? it) as ToolItem, it.uid, t))));
  }

  // A tool card's top line; a click opens or closes it. `extra` sits before the status mark.
  toolHead(it: ToolItem, open: boolean, t: Theme, extra: Element = null) {
    const key = it.toolCallId;
    // Quiet unless it needs a look: running, or failed.
    const color = ({ completed: t.dim, failed: t.blocked, in_progress: t.working, pending: t.dim } as Partial<Record<string, Color>>)[it.status] ?? t.dim;
    const mark = it.status === "completed" ? "✓" : it.status === "failed" ? "✕" : null;
    return h_flex().id(`th-${key}`).h(open ? 30 : 26).px(10).gap(8).items_center().text_size(12.5).cursor_pointer()
      .text_color(open ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { toggle(this.toggled, key); cx.notify(); })
      .child(div().w(14).flex_shrink_0().text_color(open ? t.accent : t.dim).child(KIND[it.toolKind] ?? KIND.other))
      .child(div().flex_1().min_w(0).truncate().font_family(monoFont()).child(oneLine(it.title || it.name || "Tool")))
      .when(Boolean(extra), (el) => el.child(extra))
      .child(mark ? div().text_color(color).child(mark) : div().text_color(color).frames(SPIN, 90).child(SPIN[0]))
      .child(div().text_color(t.dim).child(open ? "▾" : "▸"));
  }

  // Cards start closed, except the ones with a diff.
  isOpen(it: ToolItem) {
    return (hasDiff(it) && !it.children?.length) !== this.toggled.has(it.toolCallId);
  }

  // Closed, it's one plain line; only an open one gets a card's frame.
  tool(it: ToolItem, t: Theme) {
    const open = this.isOpen(it);
    const stat = diffStat(it);
    const counts = stat && h_flex().flex_shrink_0().gap(5).text_size(12)
      .child(div().text_color(t.ansi2 ?? t.done).child(`+${stat.added}`))
      .child(div().text_color(t.ansi1 ?? t.blocked).child(`−${stat.removed}`));
    return v_flex().id(`t-${it.uid}`).w_full().rounded(8).border_1().border_color(open ? t.border : CLEAR).when(open, (el) => el.bg(t.surface)).overflow_hidden()
      .child(this.toolHead(it, open, t, counts))
      .when(open, (el) => el.child(v_flex().px(10).pb(10).pt(8).gap(8).border_t_1().border_color(t.border).children(this.toolBody(it, it.uid, t))));
  }

  toolBody(it: ToolItem, i: number, t: Theme): Element[] {
    if (isReport(it)) return [readable(div()).child(md(`tr-${i}`, it.rawInput.message))];
    const out: Element[] = [];
    const cmd = it.rawInput?.command;
    if (cmd) out.push(mono(`tc-${i}`, fence("sh", "$ " + cmd)));
    // Takes the content for a list, which the agent need not send (a string would throw here).
    ((it.content ?? []) as ToolContent[]).forEach((c, j) => {
      if (c.type === "diff") {
        out.push(div().text_size(12).text_color(t.muted).child(`${c.isNew ? "new file " : ""}${shortPath(c.path, this.cwd)}`));
        out.push(diffText(`td-${i}-${j}`, c.unified.replace(/^(---|\+\+\+) .*\n?/gm, ""), t));
      } else if (c.type === "content") {
        const b: Block | Record<string, never> = c.content ?? {};
        if (b.type === "image" && b.path) out.push(this.picture(`tim-${i}-${j}`, b, t));
        else if (b.type === "text" && b.text?.trim()) out.push(mono(`tt-${i}-${j}`, fenced(b.text)));
      } else if (c.type === "terminal") {
        out.push(div().text_size(12).text_color(t.dim).child("(terminal output)"));
      }
    });
    if (!out.length || (out.length === 1 && cmd)) {
      if (typeof it.rawOutput === "string" && it.rawOutput.trim()) out.push(mono(`to-${i}`, fenced(it.rawOutput)));
      else if (!cmd && it.rawInput && Object.keys(it.rawInput).length) out.push(mono(`ti-${i}`, fence("json", JSON.stringify(it.rawInput, null, 2).slice(0, MAX_TOOL_TEXT))));
    }
    if (!out.length) out.push(div().text_size(12).text_color(t.dim).child("No output."));
    return out;
  }

  permission(it: PermissionItem, t: Theme) {
    const i = it.uid;
    const answered = it.answer !== undefined;
    const chosen = it.options.find((o) => o.optionId === it.answer);
    const tc = it.toolCall ?? {};
    return v_flex().id(`p-${i}`).w_full().p(12).gap(8).rounded(8).border_1().border_color(answered ? t.border : t.blocked).bg(t.surface)
      .child(h_flex().gap(8).text_size(12.5)
        .child(div().text_color(t.blocked).child("⚑"))
        .child(div().font_semibold().child("Permission"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).font_family(monoFont()).child(oneLine(tc.title ?? ""))))
      .when(Boolean(tc.rawInput?.command), (el) => el.child(mono(`pc-${i}`, fence("sh", "$ " + tc.rawInput.command))))
      .when(answered, (el) => el.child(div().text_size(12).text_color(t.dim).child(chosen ? `Answered: ${chosen.name}` : "Cancelled")))
      .when(!answered, (el) => el.child(h_flex().gap(6).flex_wrap().children(it.options.map((o) => {
        const allow = o.kind?.startsWith("allow");
        return h_flex().id(`po-${i}-${o.optionId}`).h(28).px(12).items_center().rounded(6).text_size(12).cursor_pointer()
          .bg(allow ? t.solid : t.raised).text_color(allow ? t.solid_foreground : t.foreground).border_1().border_color(allow ? t.solid : t.input)
          .hover((s) => s.opacity(0.85))
          .on_click(() => this.permit(it.id, o.optionId))
          .child(o.name);
      }))));
  }

  // The transcript's record of a question: where to answer it, then what was answered.
  question(it: QuestionItem, t: Theme) {
    const i = it.uid;
    const answered = it.answer !== undefined;
    const card = v_flex().id(`q-${i}`).w_full().p(12).gap(6).rounded(8).border_1().border_color(answered ? t.border : t.blocked).bg(t.surface)
      .child(h_flex().gap(8).text_size(12.5).items_center()
        .child(div().text_color(answered ? t.accent : t.blocked).font_semibold().child("?"))
        .child(div().font_semibold().child(answered ? "Claude asked" : "Claude asks"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(it.fields.length > 1 ? `${it.fields.length} questions` : it.message)));
    if (!answered) return card.child(div().text_size(12).text_color(t.muted).child("Answer it below, above the message box."));
    return card.children(answerLines(it.fields, it.answer).map((l, j) => h_flex().id(`qa-${i}-${j}`).gap(8).text_size(12)
      .when(Boolean(l.title), (el) => el.child(div().flex_shrink_0().max_w(320).truncate().text_color(t.muted).child(l.title)))
      .child(div().flex_1().min_w(0).text_color(it.answer.action === "accept" ? t.foreground : t.dim).child(l.text))));
  }

  // The current plan, pinned above the message box: progress and the current
  // step on one line, every step when opened.
  plan(entries: Transcript["plan"], t: Theme) {
    const mark: Record<string, string> = { completed: "✓", in_progress: "◐", pending: "○" };
    const open = this.toggled.has("plan");
    const done = entries.filter((e) => e.status === "completed").length;
    const all = done === entries.length;
    const now = entries.find((e) => e.status === "in_progress") ?? entries.find((e) => e.status !== "completed");
    return v_flex().id("plan").px(14).py(6).gap(6).border_t_1().border_color(t.border).bg(t.chrome).text_size(12)
      .child(h_flex().id("plan-head").gap(8).items_center().cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { toggle(this.toggled, "plan"); cx.notify(); })
        .child(div().text_color(t.dim).child(open ? "▾" : "▸"))
        .child(div().flex_shrink_0().font_medium().child(`Plan ${done}/${entries.length}`))
        .child(meter(72, done / entries.length, all ? t.done : t.accent, t))
        .child(div().flex_1().min_w(0).truncate().text_color(all ? t.done : t.dim).child(all ? "Done" : now?.content ?? "")))
      .when(open, (el) => el.child(v_flex().id("plan-list").max_h(200).overflow_y_scrollbar().pl(18).gap(3)
        .children(entries.map((e, j) => h_flex().id(`ple-${j}`).gap(8).items_start()
          .child(div().w(12).flex_shrink_0().text_color(e.status === "completed" ? t.done : e.status === "in_progress" ? t.working : t.dim).child(mark[e.status] ?? "○"))
          .child(div().flex_1().min_w(0).text_color(e.status === "completed" ? t.dim : t.foreground).child(e.content))))));
  }

  composer(t: Theme) {
    const live = this.link?.state === "live" && !this.transcript.exited;
    const pendingPerm = this.transcript.pendingPermission;
    const form = this.form.draw(t);
    const slash = this.slashList();
    const suggestion = this.suggested();
    const controls = this.controls.draw(t);
    return v_flex().px(14).pt(8).pb(12).gap(6).border_t_1().border_color(t.border).bg(t.chrome)
      .when(this.attachments.length > 0, (el) => el.child(h_flex().gap(6).flex_wrap().children(this.attachments.map((p, j) =>
        h_flex().id(`att-${j}`).gap(6).px(8).py(2).rounded(6).bg(t.raised).text_size(12).items_center()
          .child(div().child(p.split("/").pop()))
          .child(div().id(`attx-${j}`).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.attachments.splice(j, 1); cx.notify(); }).child("✕"))))))
      .when(Boolean(pendingPerm), (el) => el.child(div().text_size(12).text_color(t.blocked).child("Claude is waiting for a permission answer above.")))
      .when(Boolean(form), (el) => el.child(form))
      .when(Boolean(slash?.length), (el) => el.child(this.slashPanel(slash, t)))
      .child(h_flex().gap(8).items_end()
        .child(div().id("composer-box")
          // Only while the panel is open, so ↑/↓/Tab/Esc are the textarea's otherwise.
          .when(Boolean(slash?.length), (el) => el.key_context("AcpSlash"))
          .when(Boolean(suggestion), (el) => el.key_context("AcpSuggest"))
          .on_action("acp_suggest_accept", (_e, cx) => this.takeSuggestion(cx))
          .on_action("acp_slash_up", (_e, cx) => this.slashAction("up", cx))
          .on_action("acp_slash_down", (_e, cx) => this.slashAction("down", cx))
          .on_action("acp_slash_complete", (_e, cx) => this.slashAction("complete", cx))
          .on_action("acp_slash_close", (_e, cx) => this.slashAction("close", cx))
          .relative().flex_1().min_w(0).rounded(8).border_1().border_color(t.input).bg(t.background).px(10).py(6)
          .child(Textarea.new(this.input).w_full().text_size(13.5).text_color(t.foreground)
            .token((s) => div().rounded(3).bg(s.selected ? t.selected : wash(t.accent) ?? t.raised).text_color(t.accent).child(s.token.text)))
          .when(!this.input.value(), (el) => el.child(h_flex().absolute().left(10).right(10).top(0).bottom(0).gap(8).items_center().text_size(13.5).text_color(t.dim)
            .child(div().flex_1().min_w(0).truncate().child(suggestion?.replace(/\s+/g, " ") ?? PLACEHOLDER))
            .when(Boolean(suggestion), (e) => e.child(div().id("suggest").flex_shrink_0().px(6).rounded(4).border_1().border_color(t.border).bg(t.raised)
              .text_size(12).text_color(t.muted).cursor_pointer().hover((h) => h.text_color(t.foreground))
              .tooltip("Use Claude's suggested message").on_click((_e, cx) => this.takeSuggestion(cx)).child("Tab"))))))
        .child(this.working
          ? button("stop", "Stop", t, false, () => this.cancel())
          : button("send", "Send", t, true, (_e, cx) => this.submit(cx), !live)))
      .when(Boolean(controls), (el) => el.child(controls));
  }

  // The session's slash commands that fit what is typed, above the composer.
  slashPanel(list: Command[], t: Theme) {
    const sel = Math.min(this.slashIndex, list.length - 1);
    return v_flex().gap(4)
      .child(v_flex().id("slash").max_h(264).overflow_y_scrollbar().track_scroll(this.slashScroll)
        .p(4).rounded(8).border_1().border_color(t.border).bg(t.popover ?? t.raised).text_size(12.5)
        .children(list.map((c, i) => h_flex().id(`slash-${c.name}`).gap(10).px(8).py(4).rounded(5).items_center().cursor_pointer()
          .when(i === sel, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.chooseSlash(c, false, cx))
          .child(div().flex_shrink_0().text_color(i === sel ? t.accent : t.foreground).child(`/${c.name}`))
          .when(Boolean(c.input?.hint), (el) => el.child(div().flex_shrink_0().max_w(200).truncate().text_color(t.dim).child(c.input.hint)))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(c.description ?? ""))
          .when(Boolean(kindLabel(c)), (el) => el.child(div().flex_shrink_0().text_size(11).text_color(c.kind === "claude" ? t.dim : t.accent).child(kindLabel(c)))))))
      .child(div().px(4).text_size(12).text_color(t.muted).child("↑↓ choose · Tab complete · Enter run · Esc close"));
  }

  maxWidth() {
    return Math.min(WIDE, Math.max(160, (this.size?.width ?? 760) - 52));
  }

  columnWidth() {
    return Math.min(prose().width, this.maxWidth());
  }
}

// --- helpers ---------------------------------------------------------------------------

// What TextView.html can draw: the body's markup, without comments and the
// elements that only mean something with CSS, scripts or a canvas.
function htmlText(src: string) {
  let s = src.replace(/<!--[\s\S]*?-->/g, "");
  const body = /<body[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(s);
  if (body) s = body[1];
  s = s.replace(/<(script|style|head|title|template|noscript|svg|canvas|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|link|meta|base)\b[^>]*>/gi, "")
    // What TextView.html drops or draws unreadably (white on yellow):
    .replace(/<\/?mark\b[^>]*>/gi, "")
    .replace(/<hr\b[^>]*>/gi, "<p>\u2015\u2015\u2015</p>")
    .replace(/<br\b[^>]*>/gi, "</p><p>");
  return s.trim() || "<p><em>Nothing to show without CSS or scripts: use Open.</em></p>";
}

function fenced(text: string) {
  const s = text.length > MAX_TOOL_TEXT ? text.slice(0, MAX_TOOL_TEXT) + "\n…" : text;
  return fence("", s.replace(/\n+$/, ""));
}

// A title of several lines (a script, say) on the one line there is for it.
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

// Takes the content for a list, which the agent need not send (a string would throw here).
const hasDiff = (it: ToolItem) => ((it.content ?? []) as ToolContent[]).some((c) => c.type === "diff");

// Sets an element's text up for reading. Herdr's own Geist has one weight, so
// bold and italic look like the rest in it; fonts/ has the same face with both.
// A layout's or the person's own ui_font is used as it is.
function readable(el: Element, size = prose().size) {
  const own = settings().ui_font_family as string | undefined;
  return el.text_size(size).line_height(`${Math.round(size * 1.6)}px`).font_family(!own || own === "Geist" ? "Geist Prose" : own);
}

function mermaidAsset(s: Drawn, t: Theme): [string, Pick<Render, "kind" | "src" | "colors">] {
  const colors = mermaidColors(t);
  return [`m:${hashKey(s.src + JSON.stringify(colors))}`, { kind: "mermaid", src: s.src, colors }];
}

// A subagent's last step: what it reports back, as Markdown.
const isReport = (it: { kind: string; name?: unknown; rawInput?: ToolItem["rawInput"] }) => it.name === "SubagentHandback" && typeof it.rawInput?.message === "string";

function toggle(set: Set<string>, key: string) {
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

// How full the context window is; the numbers are in the tooltip.
function contextMeter(used: number, size: number, t: Theme) {
  const part = used / size;
  const color = part >= 0.9 ? t.blocked : part >= 0.7 ? t.working : t.accent;
  return h_flex().id("context").gap(6).items_center().text_color(part >= 0.7 ? color : t.dim)
    .tooltip(`Context: ${fmtK(used)} of ${fmtK(size)} tokens used`)
    .child(meter(48, part, color, t))
    .child(div().child(`${Math.round(part * 100)}%`));
}

function mermaidColors(t: Theme) {
  const c = (x: string) => (typeof x === "string" ? x.slice(0, 7) : undefined);
  return { bg: c(t.surface), fg: c(t.foreground), line: c(t.muted), accent: c(t.accent), muted: c(t.dim), surface: c(t.raised), border: c(t.border) };
}

// The tab of the props as this window names it. Another window that shows the same tab
// (Herdr on that machine itself, say) made the pane, and has other names for machines.
function shownTab(tab: string) {
  if (!tab) return null;
  const tabs = panes().filter((x) => x.mod === "acp-view").map((x) => x.tab);
  return tabs.includes(tab) ? tab : tabs.find((x) => bareOf(x) === bareOf(tab)) ?? tab;
}
