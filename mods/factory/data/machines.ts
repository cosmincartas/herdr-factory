// What the Factory knows of each machine: its projects, their issues and comments. This computer comes first,
// then the others that have herdr-factory. All of it is kept on its own machine and works the same way there;
// only the ids of another machine's projects say where they are (`jarvis/shop`).

import { panes, spaces } from "herdr";
import type { Repository } from "../logic/projects.ts";
import { CommentStore, IssueStore } from "./issue-store.ts";
import { placeOf } from "../../../shared/runs/state.ts";
import { hasFactory, otherMachines, reached } from "../../../shared/runs/store.ts";
import { Store } from "./store.ts";

/** What is kept of one machine; `name` null: this computer. */
type Machine = { name: string | null; store: Store; issues: IssueStore; comments: CommentStore; folders: string[] };

export class Machines {
  declare known: Map<string | null, Machine>;

  constructor() { this.known = new Map(); } // name, null for this computer -> see at()

  /** `folders`: where the open spaces of the machine were at the last look. */
  at(name: string | null): Machine {
    if (!this.known.has(name)) this.known.set(name, { name, store: new Store(name), issues: new IssueStore(name), comments: new CommentStore(name), folders: [] });
    return this.known.get(name)!;
  }

  /** The other machines with herdr-factory, also while they can't be reached. */
  others() { return otherMachines().map((m) => m.name).filter((name) => hasFactory(name) || this.known.get(name)?.store.loaded).sort(); }

  all() { return [null, ...this.others()].map((name) => this.at(name)); }

  /** Those that can be asked now. */
  ready() { return this.all().filter((m) => reached(m.name)); }

  /** Those whose projects can be changed now. */
  open() { return this.ready().filter((m) => m.store.loaded && !m.store.error); }

  projects() { return this.all().flatMap((m) => m.store.projects); }

  /** The repositories of a machine's open spaces, by name. */
  repos(machine: string | null) {
    const { store, folders } = this.at(machine), found = folders.map((f) => store.seen.get(f)?.repo).filter((r): r is Repository => !!r);
    return [...new Map(found.map((r) => [r.key, r])).values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}

/** Where the open spaces of a machine are now. */
export function openFolders(machine: string | null) {
  const all = panes();
  return [...new Set(spaces().filter((s) => (s.machine ?? null) === machine).map((s) => placeOf(s, all)).filter((f): f is string => !!f))];
}
