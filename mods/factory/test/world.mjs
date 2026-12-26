// A made-up computer for the Factory's tests: its files, folders and git, behind the `herdr` fakes.
// Import it before the mod.
import { host, resetHost } from "../../runs/test/fakes.mjs";

export const FILE = "/home/me/.config/herdr-factory/projects.json";
export const CONFIG = "/home/me/.config/herdr-factory/factory.json";

/** A main checkout at `folder`, with `git remote -v`'s remotes. */
export const repo = (folder, remotes = {}) => ({ top: folder, common: folder + "/.git", remotes });
export const project = (id, more) => ({ id, name: id, root: "/code/" + id, color: "ansi6", github: [], jira: [], ...more });
export const file = (...projects) => JSON.stringify({ version: 1, projects });

/**
 * folders: path -> repo(…), or null for a folder outside git; a path that isn't listed doesn't exist.
 * → { files, folders, ran: git commands, writes, saved() }
 */
export function world({ files = {}, folders = {}, open = [], more = {} } = {}) {
  const w = { files: new Map(Object.entries(files)), folders, ran: [], writes: [], saved: () => JSON.parse(w.files.get(FILE)).projects };
  resetHost({
    spaces: () => open.map((folder, i) => ({ id: "s" + i, tabs: [], folder })),
    readTextFile: async (path) => w.files.get(path) ?? null,
    writeTextFile: async (path, text, expected) => {
      if ((w.files.get(path) ?? null) !== expected) throw new Error("stale");
      w.writes.push(path);
      w.files.set(path, text);
    },
    exec: async (command, args) => {
      const out = (stdout, code = 0) => ({ code, stdout, stderr: "" });
      if (command === "test") return out("", args[1] in w.folders ? 0 : 1);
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
export { host };
