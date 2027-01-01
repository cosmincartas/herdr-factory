// Where the Factory's projects come from and go to: projects.json, read and written one at a time,
// and what git says about a folder. logic/projects.ts has the rules. A store is one machine's: its file and its
// folders are there. Outside this file the ids of another machine's projects have its name (`jarvis/shop`).

import { exec, readTextFile } from "herdr";
import { homeOf, writeText } from "./files.ts";
import { parse, remotesFrom, repoFrom, serialize } from "../logic/projects.ts";
import type { Change, Data, Project, Remote, Repository } from "../logic/projects.ts";
import { record } from "../../../shared/runs/contract.ts";
import { bareOf, idOn } from "../../../shared/runs/state.ts";

/** What git says about a folder. */
type Found = { repo: Repository; problem?: undefined; why?: undefined } | { repo?: undefined; problem: "git" | "missing" | "plain"; why: string };

const LOOK_MS = 10000;
const FOLDER = "/.config/herdr-factory", FILE = FOLDER + "/projects.json";
const why = (e: unknown) => String((record(e) ? e.message : undefined) ?? e).slice(0, 300);

export class Store {
  declare machine: string | null; // null: this computer
  declare shown: string;
  declare projects: Project[];
  declare error: string;
  declare loaded: boolean;
  declare text: string | null | undefined;
  declare seen: Map<string, Found>;
  declare looking: Map<string, Promise<Found>>;
  declare remotes: Map<string, Promise<Remote[]>>;
  declare last: Promise<unknown>;
  declare reading: Promise<boolean> | null;

  constructor(machine: string | null = null) {
    this.machine = machine;
    this.shown = `~${FILE}${machine ? ` on ${machine}` : ""}`; // what an error calls the file
    this.projects = [];
    this.error = ""; // why the file can't be used; then nothing is written
    this.loaded = false;
    this.text = undefined; // what the projects were read from
    this.seen = new Map(); // folder -> { repo } or { problem: "git" | "missing" | "plain", why }
    this.looking = new Map(); // folder -> the promise of that
    this.remotes = new Map(); // common dir -> the promise of its remotes
    this.last = Promise.resolve();
    this.reading = null; // the read that is going or waits
  }

  exec(command: string, args: string[]) { return exec(command, args, { on: this.machine, timeout: LOOK_MS }); }
  git(folder: string, args: string[]) { return this.exec("git", ["-C", folder, ...args]); }

  /** A project's id as the file has it: what the changes of logic/projects.ts take. */
  idIn(id: string) { return this.machine ? bareOf(id) : id; }

  /** One read or write after the other: writes started together would refuse each other. */
  queue<T>(job: () => Promise<T>) {
    const done = this.last.then(job);
    this.last = done.catch(() => {});
    return done;
  }

  take(text: string | null | undefined, { data, error }: { data?: Data; error?: string }) {
    this.text = text;
    this.loaded = true;
    this.projects = (data?.projects ?? []).map((p) => (this.machine ? { ...p, id: idOn(this.machine, p.id), machine: this.machine } : p));
    this.error = error ? `${this.shown} can't be used: ${error}. Fix it or move it away; until then nothing is written to it.` : "";
  }

  /** The file couldn't be read: for a machine whose connection failed, what was read before still stands. */
  miss(e: unknown) {
    if (!this.machine) return this.take(undefined, { error: why(e) });
    this.error = `Couldn't read ${this.shown}: ${why(e)}`;
  }

  /** Reads the file again. → whether it is another one now. Who asks while a read waits gets that one's answer. */
  read() {
    return (this.reading ??= this.queue(async () => {
      const before = [this.text, this.error, this.loaded].join("\0");
      try { const text = await this.readFile(); this.take(text, parse(text)); } catch (e) { this.miss(e); }
      return before !== [this.text, this.error, this.loaded].join("\0");
    }).finally(() => { this.reading = null; }));
  }

  async readFile() { return readTextFile((await homeOf(this.machine)) + FILE, { on: this.machine }); }

  /**
   * Applies a change of logic/projects.ts to the file as it is now. → its { data, id }, or { error }.
   * `roots`: the change compares repositories, so git looks at the roots it hasn't seen first.
   */
  change(op: (data: Data, keyOf: (root: string) => string | null) => Change, { roots = false } = {}) {
    return this.queue(async (): Promise<Change> => {
      let text: string | null = null;
      const read = async () => { text = await this.readFile(); };
      try { await read(); } catch (e) { return { error: `Couldn't read ${this.shown}: ${why(e)}` }; }
      for (let again = false; ; again = true) {
        const parsed = parse(text);
        if (parsed.error !== undefined) { this.take(text, parsed); return { error: this.error }; }
        if (roots) await Promise.all(parsed.data.projects.map((p) => this.known(p.root)));
        const next = op(parsed.data, (root) => this.keyOf(root));
        if (next.error !== undefined) { this.take(text, parsed); return next; }
        const written = serialize(next.data), before: string | null = text;
        try {
          if (before === null) await this.create(written);
          else await writeText(this.machine, (await homeOf(this.machine)) + FILE, written, before);
        } catch (e) {
          // Another window may have written it meanwhile: apply the change to that, once.
          await read().catch(() => {});
          if (!again && text !== before) continue;
          return { error: `Couldn't save ${this.shown}: ${why(e)}` };
        }
        this.take(written, { data: next.data });
        return { ...next, id: this.machine ? idOn(this.machine, next.id) : next.id };
      }
    });
  }

  /**
   * The first write. writeTextFile replaces a file in one step but doesn't create it in one, so the
   * text goes to a file beside it, which is then linked into place: never over a file that appeared.
   */
  async create(text: string) {
    const home = await homeOf(this.machine), temp = `${home + FILE}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await this.exec("mkdir", ["-p", home + FOLDER]).catch(() => {});
    try {
      await writeText(this.machine, temp, text, null);
      const linked = await this.exec("ln", [temp, home + FILE]);
      if (linked.code !== 0) throw new Error(linked.stderr.trim() || "the file couldn't be created");
    } finally {
      await this.exec("rm", ["-f", temp]).catch(() => {});
    }
  }

  // ---------- git ----------

  keyOf(folder: string) { return this.seen.get(folder)?.repo?.key ?? null; }

  /** What git says about a folder, asked once. */
  known(folder: string) { return this.looking.get(folder) ?? this.look(folder); }

  /** Asks git about a folder now. → { repo } or { problem, why }. When git couldn't be run, known() asks again. */
  look(folder: string): Promise<Found> {
    const found: Promise<Found> = this.ask(folder).catch((e): Found => ({ problem: "git", why: `Git couldn't be run: ${why(e)}` }))
      .then((result) => {
        // A look that a newer one, or keep(), has overtaken doesn't undo what that found.
        if (this.looking.get(folder) === found || !this.seen.has(folder)) {
          this.seen.set(folder, result);
          if (result.problem === "git") this.looking.delete(folder);
        }
        return result;
      });
    this.looking.set(folder, found);
    return found;
  }

  async ask(folder: string): Promise<Found> {
    const r = await this.git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
    const repo = r.code === 0 ? repoFrom(r.stdout) : null;
    if (!repo) {
      // git's own words are translated, so the folder is asked about instead.
      const there = await this.exec("test", ["-d", folder]).then((t) => t.code === 0, () => true);
      return there ? { problem: "plain", why: "It isn't in a git repository." } : { problem: "missing", why: "There is no such folder." };
    }
    // Several folders of one repository: its remotes are asked once.
    if (!this.remotes.has(repo.key)) this.remotes.set(repo.key, this.git(folder, ["remote", "-v"]).then((x) => (x.code === 0 ? remotesFrom(x.stdout) : [])));
    const remotes = await this.remotes.get(repo.key)!.catch((e) => { this.remotes.delete(repo.key); throw e; });
    return { repo: { ...repo, remotes } };
  }

  /** A folder the person chose or typed, also from ~: git looks again, at its remotes too. */
  async chosen(folder: string): Promise<Found> {
    if (folder === "~" || folder.startsWith("~/")) {
      try { folder = (await homeOf(this.machine)) + folder.slice(1); } catch (e) { return { problem: "git", why: why(e) }; }
    }
    if (!folder.startsWith("/")) return { problem: "missing", why: "Type the whole path: it starts with / or ~/" };
    this.remotes.clear();
    return this.look(folder);
  }

  /** A repository git has just looked at, about to be a root: nothing more to ask git about it. */
  keep(repo: Repository) {
    const found = { repo };
    this.seen.set(repo.folder, found);
    this.looking.set(repo.folder, Promise.resolve(found));
  }
}
