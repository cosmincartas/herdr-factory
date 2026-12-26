// Where the Issues tab's list comes from: project-issues.json, and the helper of mods/issues that
// writes it. Also what leaves the screen: a web page, or a terminal for a new login.

import { appHome, exec, home, run, spaces } from "herdr";
import { PROVIDERS, isWeb, signature, stale } from "./issues.js";
import { nodePath } from "./run-store.js";
import { fileOf as projectsFile } from "./store.js";

const RUN_MS = 180000;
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
