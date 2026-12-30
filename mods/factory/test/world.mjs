// A made-up computer for the Factory's tests: its files, folders and git, behind the `herdr` fakes.
// Import it before the mod.
import { host, resetHost } from "../../runs/test/fakes.mjs";

export const FILE = "/home/me/.config/herdr-factory/projects.json";
export const ISSUES = "/home/me/.local/state/herdr-factory/project-issues.json";
const NODE = "/usr/bin/node";
const READ_MAX = 1 << 20, EXEC_MAX = 8 << 20; // herdr's limits: readTextFile's file, exec's output

function within(text, max) {
  if (text !== null && Buffer.byteLength(text) > max) throw new Error(`over ${max} bytes`);
  return text;
}

/** A main checkout at `folder`, with `git remote -v`'s remotes. */
export const repo = (folder, remotes = {}) => ({ top: folder, common: folder + "/.git", remotes });
export const project = (id, more) => ({ id, name: id, root: "/code/" + id, color: "ansi6", github: [], jira: [], ...more });
export const file = (...projects) => JSON.stringify({ version: 1, projects });

/**
 * folders: path -> repo(…), or null for a folder outside git; a path that isn't listed doesn't exist.
 * `helper(args)`: what a run of a helper does and answers; as is, nothing. `runs`: what `runs.mjs list` answers.
 * `jarvis`: another machine with herdr-factory, { files, runs, helper } as above, its home folder being /home/j. As `w.jarvis`
 * it also has its `layout`, and the `commands` that ran there: a test can change all of it.
 * → { files, folders, ran: git commands, commands: the others, writes, saved() }
 */
export function world({ files = {}, folders = {}, open = [], jarvis = null, more = {} } = {}) {
  const w = { files: new Map(Object.entries(files)), folders, ran: [], commands: [], writes: [], runs: [], helper: () => {}, saved: () => JSON.parse(w.files.get(FILE)).projects };
  const far = jarvis && (w.jarvis = { layout: "ready", runs: [], helper: () => {}, commands: [], ...jarvis, files: new Map(Object.entries(jarvis.files ?? {})) });
  /** What a program answers there. */
  const there = async (command, args) => {
    const out = (stdout, code = 0) => ({ code, stdout, stderr: "" });
    if (far.layout !== "ready") throw new Error("jarvis is unreachable");
    if (args[1]?.includes("@herdr-factory")) return out("\n@herdr-factory\n/j/node\n/j/bin\n/j/app\n/home/j\n");
    far.commands.push([command, ...args]);
    if (command === "cat") return far.files.has(args[0]) ? out(far.files.get(args[0])) : out("", 1);
    if (command === "test") return out("", far.files.has(args[1]) ? 0 : 1);
    if (command === "git") return out("/code/app\n/code/app/.git\n");
    if (command !== "env") return out("", 1);
    if (args[3] === "list") return out(JSON.stringify({ runs: far.runs }));
    return { ...out(""), ...(await far.helper(args.slice(2))) };
  };
  resetHost({
    machines: () => [{ name: null, layout: "ready" }, ...(far ? [{ name: "jarvis", layout: far.layout }] : [])],
    spaces: () => open.map((folder, i) => ({ id: "s" + i, tabs: [], folder })),
    readTextFile: async (path, { on } = {}) => within((on ? far : w).files.get(path) ?? null, READ_MAX),
    writeTextFile: async (path, text, expected) => {
      if ((w.files.get(path) ?? null) !== expected) throw new Error("stale");
      if (!path.includes(".tmp-")) w.writes.push(path); // a temporary file isn't one a person has
      w.files.set(path, text);
    },
    exec: async (command, args, { on } = {}) => {
      if (on) return there(command, args);
      const out = (stdout, code = 0) => ({ code, stdout, stderr: "" });
      if (command !== "git") w.commands.push([command, ...args]);
      if (args[1] === "command -v node") return out(NODE + "\n");
      if (command === NODE && args[1] === "list") return out(JSON.stringify({ runs: w.runs })); // the list of runs.mjs
      if (command === NODE) return { ...out(""), ...(await w.helper(args)) };
      if (command === "cat") return w.files.has(args[0]) ? out(within(w.files.get(args[0]), EXEC_MAX)) : out("", 1);
      if (command === "test") return out("", (args[0] === "-e" ? w.files.has(args[1]) : args[1] in w.folders) ? 0 : 1);
      if (command === "ln") { // a hard link: never over a file that is there
        const [from, to] = args;
        if (w.files.has(to)) return out("", 1);
        w.files.set(to, w.files.get(from));
        w.writes.push(to);
        return out("");
      }
      if (command === "rm") w.files.delete(args.at(-1));
      if (command !== "git") return out("");
      const [, folder, ...rest] = args, found = w.folders[folder];
      w.ran.push([rest[0], folder]);
      if (!found) return out("", 128);
      if (rest[0] === "rev-parse") return out(`${found.top}\n${found.common}\n`);
      return out(Object.entries(found.remotes).map(([n, url]) => `${n}\t${url} (fetch)\n${n}\t${url} (push)\n`).join(""));
    },
    ...more,
  });
  return w;
}
/** Makes a `herdr` call wait, when `only` says so. → releases it. */
export function hold(name, only = () => true) {
  const real = host[name];
  let release;
  const gate = new Promise((done) => { release = done; });
  host[name] = async (...args) => { if (only(...args)) await gate; return real(...args); };
  return release;
}
export { host };
