// Starts (or finds) a session's bridge and keeps a WebSocket to it.
//
// The bridge runs in an hc terminal (`hc run --bg`), labeled with this pane's
// space and tab, so Herdr gives it a pane there and lists it in the Agents
// sidebar. That terminal is the session's hc address: agents Claude starts
// with `hc run` are its children and report to it (see bridge/terminal.ts).
// Its info file holds { pid, port, token }; the mod keeps that file's path in
// its store, so a reload or an app restart finds the running bridge again.
//
// The bridge, and so Claude, runs on the machine of the pane's space. Herdr draws
// a mod where the window is, so for another machine a relay here (bridge/relay.ts)
// passes the WebSocket on to the bridge over SSH. A machine that can't be reached
// says nothing about its bridge: it is waited for, not replaced.

import { WebSocket } from "websocket";
import type { WebSocketSocket } from "websocket";
import type { AsyncContext, Context } from "gpui-kit";
import { exec, hc, appHome, home, readTextFile, spaces, terminals } from "herdr";
import type { ExecResult } from "herdr";
import { askPlace, bareOf, idOn, machineOf } from "../../shared/runs/machine.ts";
import type { Place } from "../../shared/runs/machine.ts";
import type { Store } from "./data/store.ts";
import type { BridgeInfo, Closing, FromView, RelayInfo, ToView } from "../../shared/acp/contract.ts";

/** Where a bridge or a relay listens, by its info file, or why a relay could not start. */
type Info = { port?: number; token?: string; pid?: number; bridge?: string; error?: string; refused?: boolean };
/** What runs a program, on the machine it is for. */
type Run = (command: string, args: string[], options?: Parameters<typeof exec>[2]) => Promise<ExecResult>;
/** Where things are on the bridge's machine; `path` for another one. */
type Where = Pick<Place, "app" | "home"> & { path?: string };
type State = "starting" | "live" | "error" | "ended";
type LinkOptions = {
  machine?: string | null; cwd?: string | null; pane?: string | null; tab?: string | null; detached?: boolean; store: Store;
  resumeOf?: () => string | null; shouldStart?: () => boolean;
  onEvent: (msg: ToView, cx: AsyncContext) => void; onState?: (state: State, cx: AsyncContext) => void;
};

const STATE = ".local/state/herdr-acp-view", BRIDGE = "mods/acp-view/bridge";
const reason = (e: unknown) => String((e as Error | null | undefined)?.message ?? e ?? "failed").replace(/^Error: /, "");

export class Link {
  declare store: Store;
  declare machine: string | null;
  declare cwd: string | null;
  declare pane: string | null;
  declare tab: string | null;
  declare detached: boolean;
  declare resumeOf: () => string | null;
  declare shouldStart: () => boolean;
  declare onEvent: LinkOptions["onEvent"];
  declare onState: LinkOptions["onState"];
  declare ws: WebSocketSocket | null;
  declare addr: Info | null;
  declare stopped: boolean;
  declare state: State;
  declare error: string | null;
  declare refused: boolean;
  declare info: string | null;
  declare place: Where | null;
  declare viewId: string | null;
  declare leaving?: boolean;

  // onEvent(msg, cx) gets every message from the bridge.
  // resumeOf(): the ACP session id to load, or null; asked at each start.
  // store: where the bridge's info file path is kept (see data/store.ts).
  // shouldStart(): false to stop instead of starting a new bridge when the
  // running one is gone.
  // machine: where the bridge runs; null is this computer.
  // cwd: the session's folder there; null is the home folder.
  // pane: this pane's id, the same in every window that shows it.
  // tab: the pane's tab id; the bridge's terminal gets a pane there.
  // detached: no pane. The terminal gets acp-view.space/acp-view.tab labels
  // instead of Herdr's, so Herdr leaves it alone and the herdr-factory
  // layout's agents list (factory-side) shows it under that tab.
  constructor({ machine, cwd, pane, tab, detached, store, resumeOf, shouldStart, onEvent, onState }: LinkOptions) {
    this.store = store;
    this.machine = machine ?? null;
    this.cwd = cwd ?? null;
    this.pane = pane ?? null;
    this.tab = tab ?? null;
    this.detached = Boolean(detached);
    this.resumeOf = resumeOf ?? (() => null);
    this.shouldStart = shouldStart ?? (() => true);
    this.onEvent = onEvent;
    this.onState = onState;
    this.ws = null;
    this.addr = null;
    this.stopped = false;
    this.state = "starting";
    this.error = null;
    this.refused = false; // the machine refused the login: it waits for retry()
    this.info = this.store.get("bridge-info"); // the bridge's info file, on its machine
    this.place = null; // see where()
    // This pane's id towards the bridge, kept across reloads. A reload stops the
    // old build without closing its socket, so the bridge drops an older
    // connection with the same id instead of counting it as a second view.
    this.viewId = this.store.get("view-id");
    if (!this.viewId) {
      this.viewId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      this.store.set("view-id", this.viewId);
    }
  }

  start(cx: Context) {
    cx.spawn(async (cx) => this.loop(cx));
    return this;
  }

  set(state: State, cx: AsyncContext, error: string | null = null) {
    this.state = state;
    this.error = error;
    this.onState?.(state, cx);
    cx.notify();
  }

  async loop(cx: AsyncContext) {
    let backoff = 500;
    let fresh = 0;
    while (!this.stopped) {
      try {
        let addr = (this.info ? await this.read(this.info) : null) ?? await this.find();
        if (!addr) {
          if (!this.shouldStart()) { this.stopped = true; this.set("ended", cx); break; }
          if (fresh > 3) throw new Error("the bridge did not start; see ~/.local/state/herdr-acp-view/*.log");
          if (this.state !== "error") this.set("starting", cx); // the reason of the last try stays while the next one runs
          this.info = await this.spawn();
          fresh++; // only a bridge that was started counts
          this.store.set("bridge-info", this.info);
          addr = await this.waitFor(this.info, cx);
        }
        if (this.machine) addr = await this.relay(cx);
        this.addr = addr;
        const ws = await this.dial(addr);
        // The view went away meanwhile: an open socket would count as a view.
        if (this.stopped) { await (this.leaving ? sayClosing(ws) : ws.close()); break; }
        this.ws = ws;
        this.set("live", cx);
        for (;;) {
          const text = await this.ws.read();
          if (this.stopped) break;
          if (typeof text !== "string") continue;
          backoff = 500; // only now: a relay takes the connection before it has reached the bridge
          fresh = 0;
          let msg;
          try { msg = JSON.parse(text) as ToView; } catch { continue; }
          this.onEvent(msg, cx);
          cx.notify();
        }
      } catch (e) {
        if (this.stopped) break;
        this.ws = null;
        // A dead bridge leaves its info file behind only after a crash.
        if (this.info && (await this.read(this.info).catch(() => "unknown")) === null) this.info = null;
        this.refused = Boolean((e as { refused?: boolean } | null | undefined)?.refused);
        this.set("error", cx, reason(e));
        // Trying on would fail the same way, and an SSH server may block a computer that keeps failing.
        if (this.refused) {
          while (this.refused && !this.stopped) await cx.sleep(300);
          backoff = 500;
          continue;
        }
        await cx.sleep(backoff);
        backoff = Math.min(backoff * 2, 8000);
      }
    }
  }

  // Tries again after a refused login.
  retry(cx: AsyncContext) {
    this.refused = false;
    this.set("starting", cx);
  }

  dial(addr: Info) {
    return WebSocket.connect(`ws://127.0.0.1:${addr.port}/?token=${addr.token}&view=${encodeURIComponent(this.viewId as string)}`);
  }

  // --- the bridge's machine ---

  // Where things are there: { app, home }, and for another machine also { path }.
  async where(): Promise<Where> {
    return (this.place ??= this.machine ? await askPlace(exec, this.machine) : { app: appHome(), home: home() });
  }

  // Runs a program there. What starts it on another machine may lack its login shell's PATH.
  async exec(command: string, args: string[], options: Parameters<typeof exec>[2] = {}) {
    if (!this.machine) return exec(command, args, options);
    const { path } = await this.where();
    return exec("env", [`PATH=${path}`, command, ...args], { ...options, on: this.machine });
  }

  // Runs a script of bridge/ there.
  async script(name: string, args: string[]) {
    return this.exec("node", [`${(await this.where()).app}/${BRIDGE}/${name}`, ...args]);
  }

  // What an info file says, or null when its process is gone. Rejects when the machine doesn't answer.
  async read(info: string, machine: string | null = this.machine) {
    return readInfo(info, machine);
  }

  // The bridge that another window started for this pane: a tab is the same in every window that shows it.
  async find() {
    const t = this.pane && terminals().find((t) => t.state === "live" && t.labels?.["acp-view.pane"] === this.pane && machineOf(t.address) === this.machine);
    if (!t) return null;
    const info = `${(await this.where()).home}/${STATE}/${t.labels["acp-view"]}.json`;
    const addr = await this.read(info);
    if (addr) this.store.set("bridge-info", (this.info = info));
    return addr;
  }

  async spawn() {
    const { app, home, path } = await this.where();
    const id = newId();
    const info = `${home}/${STATE}/${id}.json`, log = `${home}/${STATE}/${id}.log`, dir = `${app}/${BRIDGE}`;
    const node = await prepare((...a: Parameters<Run>) => this.exec(...a), `${home}/${STATE}`, dir, this.machine);

    const cwd = this.cwd ?? home;
    const argv = [node, `${dir}/bridge.mjs`, "--cwd", cwd, "--app-home", app, "--info", info, "--log", log];
    const resume = this.resumeOf();
    if (resume) argv.push("--resume", resume);
    // In an hc terminal of its own, so the session has an hc address. With the
    // tab's Herdr labels, it gets a pane in this tab and shows in the Agents list.
    // Labels have the ids as the machine itself has them.
    const labels = ["--label", `acp-view=${id}`];
    if (this.pane) labels.push("--label", `acp-view.pane=${this.pane}`);
    const space = this.tab ? spaces().find((s) => s.tabs.some((t) => t.id === this.tab)) : null;
    const ns = this.detached ? "acp-view" : "herdr";
    if (space && (space.machine ?? null) === this.machine) {
      const own = (x: string | null) => (this.machine ? bareOf(x) : x);
      labels.push("--label", `${ns}.space=${own(space.id)}`, "--label", `${ns}.tab=${own(this.tab)}`);
    }
    const run = ["run", "--bg", "--json", "--no-parent", "--cwd", cwd, ...labels, "--"];
    const r = this.machine ? await this.exec("hc", [...run, "env", `PATH=${path}`, ...argv]) : await hc([...run, ...argv]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "the bridge did not start");
    try { this.store.set("bridge-terminal", idOn(this.machine, JSON.parse(r.stdout).address ?? null)); } catch {}
    return info;
  }

  // The relay to the bridge of `info`: the one that runs, else a new one.
  async relay(cx: AsyncContext) {
    const kept = this.store.get("relay-info");
    const live = kept ? await this.read(kept, null) : null;
    if (live && live.bridge === this.info) return live;
    const state = `${home()}/${STATE}`, dir = `${appHome()}/${BRIDGE}`, id = newId();
    const info = `${state}/relay-${id}.json`, log = `${state}/relay-${(this.machine as string).replace(/[^\w.-]/g, "_")}.log`;
    const node = await prepare(exec, state, dir);
    const r = await hc(["run", "--bg", "--json", "--no-parent", "--label", `acp-view.relay=${this.machine}`, "--",
      node, `${dir}/relay.mjs`, "--machine", this.machine as string, "--bridge", this.info as string, "--app-home", appHome(), "--info", info, "--log", log]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "the relay did not start");
    let addr;
    try { addr = await this.waitFor(info, cx, null); }
    catch (e) { await exec("rm", ["-f", info]).catch(() => {}); throw e; } // it says only why, and each try makes one
    this.store.set("relay-info", info);
    return addr;
  }

  async waitFor(info: string, cx: AsyncContext, machine: string | null = this.machine) {
    for (let i = 0; i < 150; i++) {
      const a = await this.read(info, machine);
      if (a?.error) throw Object.assign(new Error(a.error), { refused: a.refused });
      if (a) return a;
      await cx.sleep(200);
    }
    throw new Error(`the ${machine === this.machine ? "bridge" : "relay"} did not start in 30 s`);
  }

  send(msg: FromView) {
    if (!this.ws) return false;
    this.ws.write(JSON.stringify(msg)).catch(() => {});
    return true;
  }

  // Ends the bridge (and Claude with it) and waits for it to exit, so the
  // session's transcript is complete before anyone else resumes it.
  async shutdown() {
    this.stopped = true;
    const info = this.info;
    this.info = null;
    this.store.set("bridge-info", null);
    try { this.send({ t: "shutdown" }); } catch {}
    this.ws?.close().catch(() => {});
    this.ws = null;
    if (info) await stopBridge(info, this.machine);
  }

  // This view is going away: the bridge ends unless a view reconnects soon.
  // Between connections (reconnecting) it opens one just to say so; without
  // that, the bridge would run on, with its own copy of the session, until its
  // idle timeout.
  async close() {
    this.stopped = true;
    this.leaving = true;
    const ws = this.ws;
    this.ws = null;
    if (ws && await sayClosing(ws).then(() => true, () => false)) return;
    try {
      // Herdr gives cleanup 250 ms: use the address from the last try, if any.
      const addr = this.addr ?? (this.info && !this.machine ? await this.read(this.info) : null);
      if (addr) await sayClosing(await this.dial(addr));
    } catch {}
  }

  // Leaves the bridge running (a reload, a hidden pane).
  detach() {
    this.stopped = true;
    this.ws?.close().catch(() => {});
    this.ws = null;
  }
}

async function sayClosing(ws: WebSocketSocket) {
  await ws.write(JSON.stringify({ t: "closing" } satisfies Closing));
  await ws.close();
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Makes the state folder and the bridge's packages ready (bridge/packages.sh). `run`: exec, on the machine it is for.
// → node's absolute path, for the detached start.
async function prepare(run: Run, state: string, dir: string, machine?: string | null) {
  const r = await run("sh", ["-c", [
    'mkdir -p "$1" || exit 1',
    'cd "$2" 2>/dev/null || exit 3',
    "[ -f packages.sh ] || exit 4",
    "sh ./packages.sh || exit 1",
    "command -v node",
  ].join("\n"), "sh", state, dir], { timeout: 600000 }); // packages.sh gives up waiting before this does
  const node = r.stdout.trim().split("\n").pop();
  if (r.code === 3 && machine) throw new Error(`herdr-factory isn't installed on ${machine}`);
  if (r.code === 4) throw new Error(`herdr-factory${machine ? ` on ${machine}` : ""} is older than this one: update it${machine ? " there" : ""}`);
  if (r.code !== 0 || !node) throw new Error(r.stderr.trim() || "node or the bridge's dependencies are missing");
  return node;
}

async function readInfo(info: string, machine: string | null): Promise<Info | null> {
  const text = await readTextFile(info, { on: machine }).catch((e) => { if (machine) throw e; return null; });
  let a: Info | null = null;
  // (null, for no file, is read as the text "null".)
  try { a = (JSON.parse as (text: string | null) => BridgeInfo | RelayInfo | null)(text); } catch {}
  if (!a || a.error) return a;
  const r = await exec("kill", ["-0", String(a.pid)], { on: machine }).catch((e) => { if (machine) throw e; return { code: 1 }; });
  return r.code === 0 ? a : null;
}

// Stops the bridge behind an info file, by pid, and waits up to 5 s for it to go.
export async function stopBridge(info: string, machine: string | null = null) {
  const gone = async () => !(await readInfo(info, machine).catch(() => null));
  const a = await readInfo(info, machine).catch(() => null);
  if (!a?.pid) return;
  await exec("kill", [String(a.pid)], { on: machine }).catch(() => {});
  for (let i = 0; i < 50 && !(await gone()); i++) await exec("sleep", ["0.1"]).catch(() => {});
}
