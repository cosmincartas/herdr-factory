// Where the Factory's projects come from and go to: projects.json, read and written one at a time,
// factory.json's remembered folders (only read), and what git says about a folder. projects.js has
// the rules.

import { exec, home, readTextFile, writeTextFile } from "herdr";
import { parse, remotesFrom, repoFrom, serialize } from "./projects.js";

const LOOK_MS = 10000;
const folderOf = () => home() + "/.config/herdr-factory";
export const fileOf = () => folderOf() + "/projects.json";
const shown = () => "~/.config/herdr-factory/projects.json";
const why = (e) => String(e?.message ?? e).slice(0, 300);
const git = (folder, args) => exec("git", ["-C", folder, ...args], { timeout: LOOK_MS });

export class Store {
  constructor() {
    this.projects = [];
    this.error = ""; // why the file can't be used; then nothing is written
    this.loaded = false;
    this.text = undefined; // what the projects were read from
    this.seen = new Map(); // folder -> { repo } or { problem: "git" | "missing" | "plain", why }
    this.looking = new Map(); // folder -> the promise of that
    this.remotes = new Map(); // common dir -> the promise of its remotes
    this.last = Promise.resolve();
  }

  /** One read or write after the other: writes started together would refuse each other. */
  queue(job) {
    const done = this.last.then(job);
    this.last = done.catch(() => {});
    return done;
  }

  take(text, { data, error }) {
    this.text = text;
    this.loaded = true;
    this.projects = data?.projects ?? [];
    this.error = error ? `${shown()} can't be used: ${error}. Fix it or move it away; until then nothing is written to it.` : "";
  }

  /** Reads the file again. → whether it is another one now. */
  read() {
    return this.queue(async () => {
      let text, parsed;
      try { text = await readTextFile(fileOf()); parsed = parse(text); }
      catch (e) { text = undefined; parsed = { error: why(e) }; }
      const before = [this.text, this.error, this.loaded].join("\0");
      this.take(text, parsed);
      return before !== [this.text, this.error, this.loaded].join("\0");
    });
  }

  /**
   * Applies a change of projects.js to the file as it is now. → its { data, id }, or { error }.
   * `roots`: the change compares repositories, so git looks at the roots it hasn't seen first.
   */
  change(op, { roots = false } = {}) {
    return this.queue(async () => {
      let text;
      const read = async () => { text = await readTextFile(fileOf()); };
      try { await read(); } catch (e) { return { error: `Couldn't read ${shown()}: ${why(e)}` }; }
      for (let again = false; ; again = true) {
        const parsed = parse(text);
        if (parsed.error) { this.take(text, parsed); return { error: this.error }; }
        if (roots) await Promise.all(parsed.data.projects.map((p) => this.known(p.root)));
        const next = op(parsed.data, (root) => this.keyOf(root));
        if (next.error) { this.take(text, parsed); return next; }
        const written = serialize(next.data), before = text;
        try {
          if (before === null) await this.create(written);
          else await writeTextFile(fileOf(), written, before);
        } catch (e) {
          // Another window may have written it meanwhile: apply the change to that, once.
          await read().catch(() => {});
          if (!again && text !== before) continue;
          return { error: `Couldn't save ${shown()}: ${why(e)}` };
        }
        this.take(written, { data: next.data });
        return next;
      }
    });
  }

  /**
   * The first write. writeTextFile replaces a file in one step but doesn't create it in one, so the
   * text goes to a file beside it, which is then linked into place: never over a file that appeared.
   */
  async create(text) {
    const temp = `${fileOf()}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await exec("mkdir", ["-p", folderOf()]).catch(() => {});
    try {
      await writeTextFile(temp, text, null);
      const linked = await exec("ln", [temp, fileOf()]);
      if (linked.code !== 0) throw new Error(linked.stderr.trim() || "the file couldn't be created");
    } finally {
      await exec("rm", ["-f", temp]).catch(() => {});
    }
  }

  /** factory.json's repos: [{ key, folder }]. It is another tool's file: what can't be read counts as none. */
  async remembered() {
    try {
      const repos = JSON.parse(await readTextFile(folderOf() + "/factory.json")).repos ?? {};
      return Object.entries(repos).filter(([, folder]) => typeof folder === "string" && folder)
        .map(([key, folder]) => ({ key, folder: folder.replace(/^~(?=\/|$)/, home()) }));
    } catch { return []; }
  }

  // ---------- git ----------

  keyOf(folder) { return this.seen.get(folder)?.repo?.key ?? null; }

  /** What git says about a folder, asked once. */
  known(folder) { return this.looking.get(folder) ?? this.look(folder); }

  /** Asks git about a folder now. → { repo } or { problem, why } */
  look(folder) {
    const found = this.ask(folder).catch((e) => ({ problem: "git", why: `Git couldn't be run: ${why(e)}` }))
      .then((result) => { this.seen.set(folder, result); return result; });
    this.looking.set(folder, found);
    return found;
  }

  async ask(folder) {
    const r = await git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
    const repo = r.code === 0 ? repoFrom(r.stdout) : null;
    if (!repo) {
      // git's own words are translated, so the folder is asked about instead.
      const there = await exec("test", ["-d", folder], { timeout: LOOK_MS }).then((t) => t.code === 0, () => true);
      return there ? { problem: "plain", why: "It isn't in a git repository." } : { problem: "missing", why: "There is no such folder." };
    }
    // Several folders of one repository: its remotes are asked once.
    if (!this.remotes.has(repo.key)) this.remotes.set(repo.key, git(folder, ["remote", "-v"]).then((x) => (x.code === 0 ? remotesFrom(x.stdout) : [])));
    const remotes = await this.remotes.get(repo.key).catch((e) => { this.remotes.delete(repo.key); throw e; });
    return { repo: { ...repo, remotes } };
  }

  /** A folder the person chose: git looks again, at its remotes too. */
  chosen(folder) {
    this.remotes.clear();
    return this.look(folder);
  }

  /** A repository git has just looked at, about to be a root: nothing more to ask git about it. */
  keep(repo) {
    this.seen.set(repo.folder, { repo });
    this.looking.set(repo.folder, Promise.resolve({ repo }));
  }
}
