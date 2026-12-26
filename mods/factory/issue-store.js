// Where the Issues tab's list comes from: project-issues.json, and the helper of mods/issues that
// writes it. The same helper answers an open issue's comments, which are kept in memory only. Also what
// leaves the screen: a web page, or a terminal for a new login.

import { appHome, exec, home, run, spaces } from "herdr";
import { PROVIDERS, isWeb, signature, stale, wantsComments } from "./issues.js";
import { nodePath } from "./run-store.js";
import { fileOf as projectsFile } from "./store.js";

const RUN_MS = 180000;
const COMMENTS_MS = 60000;
const DEBOUNCE_MS = 300;
const KEPT = 50; // issues whose comments stay in memory
export const issuesFile = () => home() + "/.local/state/herdr-factory/project-issues.json";
const helper = (name) => appHome() + "/mods/issues/helper/" + name;
const why = (e) => String(e?.message ?? e).trim().slice(0, 300);

/** A file's text, or null when there is none. With cat: readTextFile stops at 1 MiB, and every project's issues pass that. */
async function read(path) {
  const r = await exec("cat", [path], { timeout: 10000 });
  if (r.code === 0) return r.stdout;
  // cat's own words are translated, so the file is asked about instead.
  if ((await exec("test", ["-e", path])).code !== 0) return null;
  throw new Error(r.stderr || "cat failed");
}

export class IssueStore {
  constructor() {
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
    let text, data = null, error = "";
    try {
      text = await read(issuesFile());
      if (text !== null) {
        data = JSON.parse(text);
        if (!Array.isArray(data?.projects) || !Array.isArray(data?.units)) throw new Error("it isn't a list of issues");
      }
    } catch (e) { error = `Couldn't read ~/.local/state/herdr-factory/project-issues.json: ${why(e)}`; }
    const changed = !this.loaded || text !== this.text || error !== this.unreadable;
    this.loaded = true;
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
    const r = await nodePath()
      .then((node) => exec(node, [helper("issues.mjs"), "--projects", projectsFile(), "--out", issuesFile()], { timeout: RUN_MS }))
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

  /** The login asks questions: a terminal on this computer does that. → whether it is open. */
  async reconnect(unit) {
    const name = "Connect " + PROVIDERS[unit.provider];
    try {
      const argv = [await nodePath(), helper("auth.mjs"), "login", unit.provider, ...(unit.host ? ["--host", unit.host] : []), "--pause"];
      const here = spaces().find((s) => s.active);
      if (here && !here.machine) await run("tab.new", { name, folder: home(), argv });
      else await run("space.new", { name, folder: home(), machine: "", argv });
      return true;
    } catch (e) { this.error = "Couldn't open a terminal: " + why(e); return false; }
  }
}

export class CommentStore {
  constructor() {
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
      const r = await exec(await nodePath(), [helper("issues.mjs"), "--comments", ref, "--unit", unit, "--projects", projectsFile()], { timeout: COMMENTS_MS });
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
