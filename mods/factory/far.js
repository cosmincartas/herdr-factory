// The projects of the other machines that have herdr-factory: read there from projects.json, with the
// machine's name before their id (`jarvis/shop`) and in `machine`. They are changed on their own machine:
// Herdr writes files and picks folders only on this one. Their issues, comments, runs and logins are that
// machine's too.

import { exec, readTextFile } from "herdr";
import { CommentStore, IssueStore } from "./issue-store.js";
import { parse, repoFrom } from "./projects.js";
import { idOn } from "./run-state.js";
import { hasFactory, otherMachines, placeOn, reached } from "./run-store.js";

const LOOK_MS = 10000;
const why = (e) => String(e?.message ?? e).slice(0, 300);

export class Far {
  constructor() { this.all = new Map(); } // machine -> { text, loaded, projects, error, reading, issues, comments }

  at(machine) {
    if (!this.all.has(machine)) this.all.set(machine, { text: undefined, loaded: false, projects: [], error: "", reading: null, issues: new IssueStore(machine), comments: new CommentStore(machine) });
    return this.all.get(machine);
  }

  /** The machines the menu lists: those with herdr-factory, also while they can't be reached. */
  machines() { return otherMachines().map((m) => m.name).filter((name) => hasFactory(name) || this.all.get(name)?.loaded).sort(); }

  projects() { return this.machines().flatMap((name) => this.at(name).projects); }

  /** Those that can be asked now. */
  ready() { return this.machines().filter(reached); }

  /** Whether a machine with herdr-factory hasn't been read yet. */
  unread() { return this.ready().some((name) => !this.at(name).loaded); }

  /** Why their projects can't be used: [[machine, text], …]. */
  errors() { return this.ready().map((name) => [name, this.at(name).error]).filter(([, text]) => text); }

  /** Reads all of their files again. → whether one of them changed. */
  async read() { return (await Promise.all(this.ready().map((name) => this.readOne(name)))).some(Boolean); }

  /** One read of a machine at a time: whoever asks meanwhile gets that one's answer. */
  readOne(name) {
    const m = this.at(name);
    return (m.reading ??= this.take(name, m).finally(() => { m.reading = null; }));
  }

  async take(name, m) {
    let text = m.text, projects = m.projects, error = "";
    try {
      const { home } = await placeOn(name);
      text = await readTextFile(home + "/.config/herdr-factory/projects.json", { on: name });
      const parsed = parse(text);
      if (parsed.error) error = `its projects.json can't be used: ${parsed.error}`;
      else projects = parsed.data.projects.map((p) => ({ ...p, id: idOn(name, p.id), machine: name }));
    } catch (e) { error = `couldn't read its projects: ${why(e)}`; } // those from before stay
    const changed = !m.loaded || text !== m.text || error !== m.error;
    if (changed) Object.assign(m, { text, projects, error, loaded: true });
    return changed;
  }

  /** The machine's project whose root is the repository of a folder there, or null. */
  async projectAt(machine, folder) {
    if (!folder || !reached(machine)) return null;
    await this.readOne(machine);
    const r = await exec("git", ["-C", folder, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { on: machine, timeout: LOOK_MS }).catch(() => null);
    const repo = r?.code === 0 ? repoFrom(r.stdout) : null;
    return (repo && this.at(machine).projects.find((p) => p.root === repo.folder)) ?? null;
  }
}
