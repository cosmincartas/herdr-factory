// Where the Issues tab's list comes from: project-issues.json, and the helper of mods/issues that
// writes it. The same helper answers an open issue's comments, which are kept in memory only. Also what
// leaves the screen: a web page, or a terminal for a new login. With a machine, all of it is that one's:
// the file, the helper and its logins; its project ids get the machine's name, as in far.js.

import { exec, home, run, spaces } from "herdr";
import { PROVIDERS, isWeb, signature, stale, wantsComments } from "./issues.js";
import { idOn } from "./run-state.js";
import { argvOf, placeOn, script } from "./run-store.js";

const RUN_MS = 180000;
const COMMENTS_MS = 60000;
const DEBOUNCE_MS = 300;
const KEPT = 50; // issues whose comments stay in memory
const ISSUES = "mods/issues/helper/issues.mjs", AUTH = "mods/issues/helper/auth.mjs";
/** The home folder there. */
const homeOf = async (machine) => (machine ? (await placeOn(machine)).home : home());
const issuesFile = (home) => home + "/.local/state/herdr-factory/project-issues.json";
const projectsFile = (home) => home + "/.config/herdr-factory/projects.json";
const why = (e) => String(e?.message ?? e).trim().slice(0, 300);

/** A file's text, or null when there is none. With cat: readTextFile stops at 1 MiB, and every project's issues pass that. */
async function read(path, on) {
  const r = await exec("cat", [path], { on, timeout: on ? 30000 : 10000 });
  if (r.code === 0) return r.stdout;
  // cat's own words are translated, so the file is asked about instead.
  if ((await exec("test", ["-e", path], { on })).code !== 0) return null;
  throw new Error(r.stderr || "cat failed");
}

/** What changes when a file on another machine does, so that only then it is sent over; "" when it can't be told. */
async function markOf(path, on) {
  const r = await exec("sh", ["-c", 'stat -c "%Y %s %i" "$1" 2>/dev/null || stat -f "%m %z %i" "$1"', "sh", path], { on, timeout: 10000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : "";
}

export class IssueStore {
  constructor(machine = null) {
    this.machine = machine;
    this.mark = ""; // of the file as it was last read there
    this.data = null; // the file, or null before there is one
    this.text = undefined; // what the data was read from
    this.loaded = false;
    this.unreadable = ""; // why the file can't be read
    this.error = ""; // why the last refresh, link or login failed
    this.refreshing = false;
    this.tried = 0;
    this.triedFor = "";
  }

  /** Reads the file again. → whether it is another one now. */
  async load() {
    let text, data = null, error = "", mark = "";
    try {
      const path = issuesFile(await homeOf(this.machine));
      if (this.machine) {
        mark = await markOf(path, this.machine);
        if (mark && mark === this.mark && !this.unreadable) return false;
      }
      text = await read(path, this.machine);
      if (text !== null) {
        data = JSON.parse(text);
        if (!Array.isArray(data?.projects) || !Array.isArray(data?.units)) throw new Error("it isn't a list of issues");
        if (this.machine) data.projects = data.projects.map((p) => ({ ...p, id: idOn(this.machine, p.id) }));
      }
    } catch (e) { error = `Couldn't read ~/.local/state/herdr-factory/project-issues.json${this.machine ? ` on ${this.machine}` : ""}: ${why(e)}`; }
    const changed = !this.loaded || text !== this.text || error !== this.unreadable;
    this.loaded = true;
    this.mark = error ? "" : mark;
    this.text = text;
    this.unreadable = error;
    if (!error) this.data = data; // else the list from before stays
    return changed;
  }

  due(projects) { return stale(this.data, projects, { now: Date.now(), tried: this.tried, triedFor: this.triedFor }); }

  /** Has the helper ask the trackers; one run at a time. `redraw` shows that it started and ended. */
  async refresh(projects, redraw) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.tried = Date.now();
    this.triedFor = signature(projects);
    this.error = "";
    redraw();
    const r = await homeOf(this.machine)
      .then((home) => script(this.machine, ISSUES, ["--projects", projectsFile(home), "--out", issuesFile(home)], RUN_MS))
      .catch((e) => ({ code: -1, stdout: "", stderr: why(e) }));
    if (r.code) this.error = "Refresh failed: " + why(r.stderr || r.stdout || "exit " + r.code);
    await this.load();
    this.refreshing = false;
    redraw();
  }

  async browse(url) {
    if (!isWeb(url)) return;
    let r = await exec("xdg-open", [url]).catch(() => null);
    if (!r) r = await exec("open", [url]).catch(() => null); // macOS
    if (r?.code !== 0) this.error = "Couldn't open " + url;
  }

  /** The login asks questions: a terminal on the store's machine does that. → whether it is open. */
  async reconnect(unit) {
    const name = "Connect " + PROVIDERS[unit.provider];
    try {
      const argv = [...(await argvOf(this.machine, AUTH)), "login", unit.provider, ...(unit.host ? ["--host", unit.host] : []), "--pause"];
      const here = spaces().find((s) => s.active), folder = await homeOf(this.machine);
      if (here && (here.machine ?? null) === this.machine) await run("tab.new", { name, folder, argv });
      else await run("space.new", { name, folder, machine: this.machine ?? "", argv });
      return true;
    } catch (e) { this.error = "Couldn't open a terminal: " + why(e); return false; }
  }
}

export class CommentStore {
  constructor(machine = null) {
    this.machine = machine;
    this.cache = new Map(); // issue key → { tried, updated, total, comments, error }, the oldest use first
    this.running = new Set(); // the keys being fetched
    this.waiting = null; // the key the timer is for
    this.timer = null;
  }

  of(key) { return this.cache.get(key); }

  busy(key) { return this.waiting === key || this.running.has(key); }

  keep(key, entry) {
    this.cache.delete(key);
    this.cache.set(key, entry);
    if (this.cache.size > KEPT) this.cache.delete(this.cache.keys().next().value);
  }

  /** Ends the wait for the delay: nothing starts for the issue that was left. */
  stop() {
    this.timer?.cancel();
    this.timer = null;
    this.waiting = null;
  }

  /**
   * The shown issue of `unit`: just `opened`, or maybe changed by a new list. Fetches after a short
   * delay, so that moving through the list asks only for the issue it stops at.
   */
  see(issue, unit, opened, redraw, cx) {
    const { key, updated } = issue, entry = this.of(key);
    if (opened) this.stop();
    if (entry && opened) this.keep(key, entry); // used again
    if (this.running.has(key) || !wantsComments(entry, updated, opened)) return;
    this.stop();
    delete entry?.tried; // a wait that is stopped starts again when the issue is back
    this.waiting = key;
    this.timer = cx.timer.after(DEBOUNCE_MS, (cx) => {
      this.stop();
      cx.spawn(async (cx) => this.fetch(issue, unit, redraw, cx));
    });
  }

  /** Asks the helper now; one run per issue. The answer is kept for this issue, whatever is shown by then. */
  async fetch(issue, unit, redraw, cx) {
    const { key, updated, ref } = issue;
    if (this.running.has(key)) return;
    this.running.add(key);
    this.keep(key, { ...this.of(key), tried: updated, error: "" });
    redraw(cx);
    try {
      const r = await script(this.machine, ISSUES, ["--comments", ref, "--unit", unit, "--projects", projectsFile(await homeOf(this.machine))], COMMENTS_MS);
      if (r.code) throw new Error(r.stderr || r.stdout || "exit " + r.code);
      const { total, comments } = JSON.parse(r.stdout);
      if (!Array.isArray(comments)) throw new Error("the helper didn't answer with comments");
      this.keep(key, { tried: updated, updated, total, comments, error: "" });
    } catch (e) {
      this.keep(key, { ...this.of(key), tried: updated, error: "Couldn't load the comments: " + why(e) });
    }
    this.running.delete(key);
    redraw(cx);
  }
}
