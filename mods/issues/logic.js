// What the New space dialog decides: which projects, places and programs it offers, and the command
// that results. Pure, tested by node. A machine is its name, or null for this computer.

import { goTo } from "./run-state.js";

const base = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
const absolute = (path) => /^(\/|[A-Za-z]:[\\/])/.test(path);
/** One folder on one machine, as a key. */
export const at = (machine, folder) => JSON.stringify([machine ?? null, folder]);

/** Where a space is now: its first terminal's live folder, else where it was made. */
export function placeOf(space, panes) {
  const tabs = new Set((space.tabs ?? []).map((t) => t.id));
  return panes.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder || null;
}

/**
 * The repository behind `git rev-parse --path-format=absolute --show-toplevel --git-common-dir`:
 * { key, folder, name }. A worktree counts as its main checkout. A bare repository has none, so its
 * worktree stands for it.
 */
export function repoFrom(stdout) {
  const [top, common] = stdout.trim().split(/\r?\n/);
  if (!top || !common) return null;
  if (common.endsWith("/.git")) return { key: common, folder: common.slice(0, -5), name: base(common.slice(0, -5)) };
  const bare = common.endsWith("/.bare"); // hidden beside its worktrees: named after the folder around both
  return { key: common, folder: top, name: bare ? base(common.slice(0, -6)) : base(top) };
}

/** Why a machine can't be used now, or null. `core`: its entry in `hc machine ls`, if any. */
export function away(name, core) {
  if (!name || !core?.state || core.state === "connected") return null;
  if (core.state === "needs_login") return `It needs a login: run  hc machine login ${name}  in a terminal.`;
  if (/^a different core answers there/.test(core.why ?? "")) return "It was rebuilt or replaced: press Connect beside it in the sidebar.";
  return "It can't be reached now" + (core.why ? `: ${core.why}` : ".");
}

/**
 * The projects to choose from, this computer first: [{ machine, away, projects: [{ folder, name }] }].
 *   places   [{ machine, folder }]: where the open spaces are
 *   repos    Map at(machine, folder) -> repoFrom's answer, null outside git; absent while git is asked
 *   core     the machines of `hc machine ls`, or null when it didn't answer
 */
export function groupProjects({ places, repos, core }) {
  const known = new Map((core ?? []).map((m) => [m.name, m]));
  const remote = new Set([...known.values()].filter((m) => !m.temporary).map((m) => m.name));
  for (const p of places) if (p.machine) remote.add(p.machine);
  return [null, ...[...remote].sort((a, b) => a.localeCompare(b))].map((machine) => {
    const found = new Map();
    for (const p of places) {
      const repo = (p.machine ?? null) === machine ? repos.get(at(machine, p.folder)) : null;
      if (repo && !found.has(repo.key)) found.set(repo.key, { folder: repo.folder, name: repo.name });
    }
    return { machine, away: away(machine, known.get(machine)), projects: [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder)) };
  });
}

/**
 * What is chosen before the person does: the project of `folder`, else the machine's first one, else
 * its Other folder…: { machine, folder }, where folder null is Other folder…. null: not known yet,
 * or the machine is away. `settled`: every open space's folder was looked at.
 */
export function firstPick({ groups, repos, machine, folder, settled }) {
  const group = groups.find((g) => g.machine === machine);
  if (!group || group.away) return null;
  if (folder) {
    const key = at(machine, folder);
    if (!repos.has(key)) return null;
    const repo = repos.get(key);
    // A folder outside git is offered as Other folder…, already filled in.
    return { machine, folder: repo ? group.projects.find((p) => p.name === repo.name && p.folder === repo.folder)?.folder ?? repo.folder : null };
  }
  return settled ? { machine, folder: group.projects[0]?.folder ?? null } : null; // the first one can still change
}

/** A typed folder of another machine: { path } or { error }. `home`: that machine's. */
export function typedPath(text, home) {
  const typed = text.trim() || "~";
  if (typed !== "~" && !typed.startsWith("~/")) return absolute(typed) ? { path: typed } : { error: "Type the whole path: it starts with / or ~/" };
  if (!home) return { error: "Couldn't find the home folder there: type the whole path." };
  return { path: home.replace(/\/+$/, "") + typed.slice(1) || "/" };
}

/** Where the space can be: [{ id, label, about, off }]; `off` says why not. `git`: false for a folder outside git, undefined before it was looked at. */
export function whereChoices(git) {
  const off = git === false ? "Git finds no repository in this folder, so it can only be opened as it is." : null;
  return [
    { id: "folder", label: "The folder itself", about: "Opens it as it is.", off: null },
    { id: "worktree", label: "New worktree…", about: "A new branch in a folder of its own. Next you name it and pick where it starts.", off },
    { id: "branch", label: "Existing branch…", about: "A branch you have, in a folder of its own. Next you pick it.", off },
  ];
}

/** What the space can start with: [{ id, label, off, argv? }]. `agents`: knownAgents of that machine. */
export const whatChoices = (machine, agents) => [
  { id: "terminal", label: "Terminal", off: null },
  { id: "acp", label: "Claude (ACP)", off: machine ? "this computer only" : null },
  ...(agents ?? []).filter((a) => a.installed).map((a) => ({ id: "agent:" + a.key, label: a.name, off: null, argv: a.run })),
];

/** The chosen one if it can be used, else the first that can. */
export const usable = (choices, id) => choices.find((c) => c.id === id && !c.off) ?? choices.find((c) => !c.off);

/**
 * What Create does: { overlay } hands over to another dialog, { acp: folder } makes a space with
 * Claude (ACP), { command, args } runs a command. `where` and `what`: a choice of each list.
 */
export function plan({ machine, folder, where, what }) {
  const argv = what.argv ? { argv: what.argv } : {};
  if (where.id === "folder") return what.id === "acp" ? { acp: folder } : { command: "space.new", args: { folder, machine: machine ?? "", ...argv } };
  return { overlay: { mod: "factory-worktree", kind: "dialog", width: 460, height: 420, props: {
    folder, machine: machine ?? null, action: "new", ...argv, ...(what.id === "acp" ? { acp: true } : {}), ...(where.id === "branch" ? { existing: true } : {}),
  } } };
}

/** The newest run that is working on an issue or waits for the person, or null. */
export const goingRun = (runs, key) => (runs ?? []).filter((r) => r.issue?.key === key && ["running", "needs-you"].includes(r.status))
  .reduce((best, r) => (!best || r.created > best.created ? r : best), null);

/** The command that goes to an issue's going run, or null. */
export function goToIssueRun(runs, key, spaces) {
  const run = goingRun(runs, key);
  return run && goTo(run, spaces);
}
