// What the New space dialog decides: which repositories, places and programs it offers, and the command
// that results. Pure, tested by node. A machine is its name, or null for this computer.

/** A choice of Where or Open with. `off`: why it can't be used. */
export type Option = { id: string; label: string; about?: string; off: string | null; argv?: unknown };
/** An agent of `knownAgents`: what the dialog only hands on, or tests for truth, stays unknown. */
export type Agent = { key: string; name: string; run?: unknown; installed?: unknown };
/** A machine of `hc machine ls`. */
export type MachineEntry = { name: string; state?: unknown; why?: unknown; temporary?: unknown };
export type Repo = { key: string; folder: string; name: string };
export type Place = { machine: string | null; folder: string };
export type Group = { machine: string | null; away: string | null; projects: { folder: string; name: string }[] };
/** Of Herdr's spaces and panes, what placeOf reads. */
type SpacePlace = { tabs?: { id: string }[]; folder?: string | null };
type PanePlace = { tab: string; cwd?: string | null };
type Overlay = { mod: string; kind: "dialog"; width: number; height: number; props: Record<string, unknown> };
export type Plan =
  | { overlay: Overlay; acp?: never; command?: never; args?: never }
  | { acp: [folder: string, machine: string | null]; overlay?: never; command?: never; args?: never }
  | { command: string; args: Record<string, unknown>; overlay?: never; acp?: never };

const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const isMachine = (m: unknown): m is MachineEntry => record(m) && typeof m.name === "string";
const isAgent = (a: unknown): a is Agent => record(a) && typeof a.key === "string" && typeof a.name === "string";

/** The machines in what `hc machine ls --json` printed; null when it printed nothing to read them from. */
export function machinesIn(said: unknown): MachineEntry[] | null {
  if (said === null) return null;
  const list = record(said) ? said.machines : null;
  return Array.isArray(list) ? list.filter(isMachine) : [];
}

/** A machine's agents in the + menu's shared list, which any mod can write. */
export function agentsIn(known: unknown, machine: string | null): Agent[] {
  const list = record(known) ? known[machine ?? ""] : null;
  return Array.isArray(list) ? list.filter(isAgent) : [];
}

const base = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
const absolute = (path: string) => /^(\/|[A-Za-z]:[\\/])/.test(path);
/** One folder on one machine, as a key. */
export const at = (machine: string | null | undefined, folder: string) => JSON.stringify([machine ?? null, folder]);

/** Where a space is now: its first terminal's live folder, else where it was made. */
export function placeOf(space: SpacePlace, panes: PanePlace[]): string | null {
  const tabs = new Set((space.tabs ?? []).map((t) => t.id));
  return panes.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder || null;
}

/**
 * The repository behind `git rev-parse --path-format=absolute --show-toplevel --git-common-dir`:
 * { key, folder, name }. A worktree counts as its main checkout. A bare repository has none, so its
 * worktree stands for it.
 */
export function repoFrom(stdout: string): Repo | null {
  const [top, common] = stdout.trim().split(/\r?\n/);
  if (!top || !common) return null;
  if (common.endsWith("/.git")) return { key: common, folder: common.slice(0, -5), name: base(common.slice(0, -5)) };
  const bare = common.endsWith("/.bare"); // hidden beside its worktrees: named after the folder around both
  return { key: common, folder: top, name: bare ? base(common.slice(0, -6)) : base(top) };
}

/** Why a machine can't be used now, or null. `core`: its entry in `hc machine ls`, if any. */
export function away(name: string | null, core?: MachineEntry): string | null {
  if (!name || !core?.state || core.state === "connected") return null;
  if (core.state === "needs_login") return `It needs a login: run  hc machine login ${name}  in a terminal.`;
  if (/^a different core answers there/.test(String(core.why ?? ""))) return "It was rebuilt or replaced: press Connect beside it in the sidebar.";
  return "It can't be reached now" + (core.why ? `: ${core.why}` : ".");
}

/**
 * The projects to choose from, this computer first: [{ machine, away, projects: [{ folder, name }] }].
 *   places   [{ machine, folder }]: where the open spaces are
 *   repos    Map at(machine, folder) -> repoFrom's answer, null outside git; absent while git is asked
 *   core     the machines of `hc machine ls`, or null when it didn't answer
 */
export function groupProjects({ places, repos, core }: { places: Place[]; repos: Map<string, Repo | null>; core: MachineEntry[] | null }): Group[] {
  const known = new Map<string | null, MachineEntry>((core ?? []).map((m) => [m.name, m]));
  const remote = new Set<string>([...known.values()].filter((m) => !m.temporary).map((m) => m.name));
  for (const p of places) if (p.machine) remote.add(p.machine);
  return [null, ...[...remote].sort((a, b) => a.localeCompare(b))].map((machine) => {
    const found = new Map<string, { folder: string; name: string }>();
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
export function firstPick({ groups, repos, machine, folder, settled }: { groups: Group[]; repos: Map<string, Repo | null>; machine: string | null; folder: string | null; settled: boolean }): { machine: string | null; folder: string | null } | null {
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
export function typedPath(text: string, home: string | null | undefined): { path: string; error?: never } | { error: string; path?: never } {
  const typed = text.trim() || "~";
  if (typed !== "~" && !typed.startsWith("~/")) return absolute(typed) ? { path: typed } : { error: "Type the whole path: it starts with / or ~/" };
  if (!home) return { error: "Couldn't find the home folder there: type the whole path." };
  return { path: home.replace(/\/+$/, "") + typed.slice(1) || "/" };
}

/** Where the space can be: [{ id, label, about, off }]; `off` says why not. `git`: false for a folder outside git, undefined before it was looked at. */
export function whereChoices(git: boolean | undefined): Option[] {
  const off = git === false ? "Git finds no repository in this folder, so it can only be opened as it is." : null;
  return [
    { id: "folder", label: "The folder itself", about: "Opens it as it is.", off: null },
    { id: "worktree", label: "New worktree…", about: "A new branch in a folder of its own. Next you name it and pick where it starts.", off },
    { id: "branch", label: "Existing branch…", about: "A branch you have, in a folder of its own. Next you pick it.", off },
  ];
}

/** What the space can start with: [{ id, label, off, argv? }]. `agents`: knownAgents of that machine. */
export const whatChoices = (agents: Agent[] | null | undefined): Option[] => [
  { id: "terminal", label: "Terminal", off: null },
  { id: "acp", label: "Claude (ACP)", off: null },
  ...(agents ?? []).filter((a) => a.installed).map((a) => ({ id: "agent:" + a.key, label: a.name, off: null, argv: a.run })),
];

/** The chosen one if it can be used, else the first that can. */
export const usable = (choices: Option[], id: string) => choices.find((c) => c.id === id && !c.off) ?? choices.find((c) => !c.off);

/**
 * What Create does: { overlay } hands over to another dialog, { acp: [folder, machine] } makes a space with
 * Claude (ACP), { command, args } runs a command. `where` and `what`: a choice of each list.
 */
export function plan({ machine, folder, where, what }: { machine?: string | null; folder: string; where: { id: string }; what: { id: string; argv?: unknown } }): Plan {
  const argv = what.argv ? { argv: what.argv } : {};
  if (where.id === "folder") return what.id === "acp" ? { acp: [folder, machine ?? null] } : { command: "space.new", args: { folder, machine: machine ?? "", ...argv } };
  return { overlay: { mod: "factory-worktree", kind: "dialog", width: 460, height: 420, props: {
    folder, machine: machine ?? null, action: "new", ...argv, ...(what.id === "acp" ? { acp: true } : {}), ...(where.id === "branch" ? { existing: true } : {}),
  } } };
}
