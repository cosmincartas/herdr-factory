// Neovim and Helix share the same per-terminal queue. F12 in either editor
// runs `herdr-explorer take`, which prints the queued path and deletes it.
//
// herdr-core holds `hc keys` until about 3 s after a person last typed or clicked in that
// terminal, so a press can wait seconds after you touch the editor. Opens made meanwhile don't press
// again: they replace the queued path, and the press already waiting opens the newest file, once.
import { baseOf } from "../../../shared/ui/text.ts";
import { panes, focused, exec, hc, run, readTextFile, writeTextFile } from "herdr";
import type { PaneInfo } from "herdr";

/** A pane of a terminal (not of a mod). */
type TerminalPane = PaneInfo & { terminal: string };
/** What is stored per tab. */
type Kind = "paired" | "lastEditor";
type Stored = Record<Kind, Record<string, string>>;
type Sleep = (ms: number) => Promise<void>;

/** Program keys for panes with the F12 binding. */
export const EDITORS = new Set(["hx", "nvim"]);
/** The key both editors bind to the queue reader. */
export const OPEN_KEY = "f12";
/** `hc keys` takes about 32 ms per key, so OPEN_KEY goes alone first. If the editor hasn't taken
 *  the file within this many ms (a picker or prompt is open, or insert mode without the
 *  binding), Esc then OPEN_KEY follow. Remote editor panes always get both at once. */
export const FALLBACK_AFTER = 150;
/** What a new editor pane runs when no editor pane is open. */
export const EDITOR_ARGV = ["nvim"];

// Only numeric positions enter the Ex command. A filename is always one
// separate argument, even with spaces or Ex metacharacters.
function editorArgs(path: string) {
  if (EDITOR_ARGV[0] !== "nvim") return [...EDITOR_ARGV, path];
  const at = /^(.+?):(\d+)(?::(\d+))?$/.exec(path);
  if (!at) return [...EDITOR_ARGV, "--", path];
  return [...EDITOR_ARGV, `+call setcursorcharpos(${at[2]},${at[3] ?? 1})`, "--", at[1]];
}

// $1: the terminal's id, $2: the path. Written whole, then renamed, so `take` never reads half.
const QUEUE = 'd="${XDG_RUNTIME_DIR:-/tmp}/herdr-explorer"; mkdir -p "$d" && printf "%s" "$2" > "$d/$1.tmp" && mv -f "$d/$1.tmp" "$d/$1" && printf "%s" "$d/$1"';

/** localStorage key: the paired and last focused editor per tab, shared with link.js (Ctrl+clicks). */
const STORE = "router";

/** terminal -> its hand-over still being pressed. Module-wide, so every Router (link.js makes its
 *  own) sees it. Local editors only: a remote queue file isn't read back. */
const sending = new Map<string, Promise<void>>();

const machineOf = (address: string) => (address?.includes("/") ? address.split("/")[0] : null);
const idOf = (address: string) => baseOf(address);
export const isEditor = (p: PaneInfo | null | undefined): p is TerminalPane => Boolean(p?.terminal) && EDITORS.has(p!.program?.key);

export class Router {
  // declare: no property of its own until it is assigned
  declare lastPane: Map<string, string>;
  declare seen: Map<string, string>;
  /** Set by the explorer, once it knows its runtime folder. */
  declare runtime?: string | null;

  // Everything is kept per tab: a file only ever goes to an editor in the tab you're in.
  // `paired` (tab -> the editor files go to: the last one opened into, or the one that asked
  // to reveal) and `lastEditor` (tab -> the last focused editor) live in localStorage, so the
  // explorer and link.js (a separate copy of this class) pick the same editor.
  constructor() {
    /** tab -> the last focused terminal pane (to split beside). */
    this.lastPane = new Map();
    this.seen = new Map();  // tab -> the lastEditor last stored, so render doesn't rewrite it
  }

  stored(): Stored {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) ?? "{}");
      return { paired: s.paired ?? {}, lastEditor: s.lastEditor ?? {} };
    } catch { return { paired: {}, lastEditor: {} }; }
  }

  remember(kind: Kind, tab: string, terminal: string) {
    const s = this.stored();
    if (s[kind][tab] === terminal) return;
    s[kind][tab] = terminal;
    const live = new Set(panes().map(p => p.tab));  // closed tabs drop out
    for (const k of ["paired", "lastEditor"] as const) for (const t of Object.keys(s[k])) if (!live.has(t)) delete s[k][t];
    localStorage.setItem(STORE, JSON.stringify(s));
  }

  /** Call on render: remembers what had the keyboard before the explorer. */
  observe() {
    const f = focused();
    if (!f?.terminal || !f.pane) return;
    const p = panes().find(p => p.pane === f.pane);
    if (!p?.terminal) return;
    this.lastPane.set(p.tab, p.pane);
    if (isEditor(p) && this.seen.get(p.tab) !== p.terminal) {
      this.seen.set(p.tab, p.terminal);
      this.remember("lastEditor", p.tab, p.terminal);
    }
  }

  /** Pairs an editor (one that asked to reveal) for its own tab. */
  pair(terminal: string) {
    const tab = panes().find(p => p.terminal === terminal)?.tab ?? focused()?.tab;
    if (tab) this.remember("paired", tab, terminal);
  }

  /** The editor pane in `tab` (default: the current one) to open in: the paired one, else the
   *  last focused one, else any. Null: that tab has none (an editor in another tab doesn't count). */
  target(tab: string | null | undefined = focused()?.tab): TerminalPane | null {
    if (!tab) return null;
    const editors = panes().filter((p): p is TerminalPane => p.tab === tab && isEditor(p)), s = this.stored();
    const live = (t: string | undefined) => (t ? editors.find(p => p.terminal === t) : null);
    return live(s.paired[tab]) ?? live(s.lastEditor[tab]) ?? editors[0] ?? null;
  }

  /** Opens `path` in the target editor, or in a new editor pane. Resolves with
   *  { terminal, queued, on } for a handed-over file, or null for a new pane. */
  /** `sleep(ms)`: the caller's cx.sleep (scripts have no setTimeout); without one, Esc and
   *  OPEN_KEY go together. `tab`: open in that tab's editor; `beside`: the pane a new one splits from. */
  async open(path: string, { folder, focus = true, sleep, tab, beside }:
    { folder?: string; focus?: boolean; sleep?: Sleep; tab?: string | null; beside?: string | null } = {},
  ): Promise<{ terminal: string; queued: string; on: string | null } | null> {
    const p = this.target(tab);
    if (!p) { this.spawn(path, folder, beside); return null; }
    const on = machineOf(p.terminal);
    // Focus first: the pane answers at once, the file follows a few key presses later.
    if (focus) run("pane.focus", { terminal: p.terminal });
    const queued = await this.queue(idOf(p.terminal), path, on);
    if (on || !sleep) await this.press(p.terminal, ["esc", OPEN_KEY]);
    else for (;;) {
      const busy = sending.get(p.terminal);
      if (!busy) {
        const send = this.deliver(p.terminal, queued, sleep);
        sending.set(p.terminal, send);
        try { await send; } finally { if (sending.get(p.terminal) === send) sending.delete(p.terminal); }
        break;
      }
      // That press opens this path. Should it end with the path still queued (written just
      // after it last looked), the next round presses again.
      await busy.catch(() => {});
      if ((await readTextFile(queued).catch(() => null)) === null) break;
    }
    this.remember("paired", p.tab, p.terminal);
    return { terminal: p.terminal, queued, on };
  }

  /** Presses OPEN_KEY until the editor has taken `queued`: Esc then OPEN_KEY if it hasn't within
   *  FALLBACK_AFTER, and once more if a newer path landed after the editor took the last one (an open
   *  that came while this press was held, but just after the editor ran `take`). Resolves once the editor
   *  has taken the path or the fallback has had FALLBACK_AFTER to work. */
  async deliver(terminal: string, queued: string, sleep: Sleep): Promise<void> {
    for (let round = 0; round < 2; round++) {
      await this.press(terminal, [OPEN_KEY]);
      if (!(await this.taken(queued, FALLBACK_AFTER, sleep))) {
        await this.press(terminal, ["esc", OPEN_KEY]);
        await this.taken(queued, FALLBACK_AFTER, sleep);  // so an open waiting on this doesn't press too
        return;
      }
      if ((await readTextFile(queued).catch(() => null)) === null) return;
    }
  }

  /** Leaves `path` where `herdr-explorer take` finds it; resolves with that file. Here it's
   *  written in-process (`runtime`: the explorer's runtime folder, once known), else by a shell. */
  async queue(id: string, path: string, on: string | null): Promise<string> {
    if (!on && this.runtime) {
      const file = `${this.runtime}/${id}`;
      // A file the editor never took gets replaced; `take` may delete it under us, so try again.
      for (let i = 0; i < 3; i++) {
        try { await writeTextFile(file, path, await readTextFile(file)); return file; } catch {}
      }
    }
    const q = await exec("sh", ["-c", QUEUE, "herdr-explorer", id, path], { on });
    if (q.code !== 0) throw new Error(q.stderr.trim() || "Cannot queue the file for the editor");
    return q.stdout;
  }

  async press(terminal: string, keys: string[]) {
    const k = await hc(["keys", terminal, ...keys]);
    if (k.code !== 0) throw new Error(k.stderr.trim() || `hc keys ${terminal} failed`);
  }

  /** True once the editor has taken the queued file (`take` deletes it), false after `ms`. */
  async taken(file: string, ms: number, sleep: Sleep) {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if ((await readTextFile(file).catch(() => "")) === null) return true;
      await sleep(10);
    }
    return false;
  }

  /** Focuses the editor files go to; false when there is none. */
  focusEditor() {
    const p = this.target();
    if (p) run("pane.focus", { terminal: p.terminal });
    return Boolean(p);
  }

  spawn(path: string, folder?: string, beside?: string | null) {
    const args = { argv: editorArgs(path), folder };
    // A split goes beside the focused pane; start from this tab's last terminal pane, not the explorer.
    const tab = focused()?.tab, last = beside ?? (tab ? this.lastPane.get(tab) : null);
    if (last && panes().some(p => p.pane === last)) run("pane.focus", { pane: last });
    try { run("terminal.open", { ...args, place: "right" }); }
    catch { run("terminal.open", { ...args, place: "tab" }); }
  }
}
