// A pane's bookkeeping (folder, session id, bridge info), in that pane copy's
// own localStorage. Herdr keeps it per copy and across restarts; each pane is
// opened with a unique `id` prop so two panes never share one.

/** What is kept under each key. */
type Stored = {
  "bridge-info": string;
  "view-id": string;
  "relay-info": string;
  session: string;
  cwd: string;
  tab: string;
  config: Record<string, unknown>;
  "bridge-terminal": string | null;
};

export class Store {
  get<K extends keyof Stored>(key: K): Stored[K] | null {
    try {
      const v = localStorage.getItem(`acp-view:${key}`);
      return v ? JSON.parse(v) as Stored[K] : null;
    } catch {
      return null;
    }
  }

  set<K extends keyof Stored>(key: K, value: Stored[K] | null | undefined) {
    try {
      if (value === null || value === undefined) localStorage.removeItem(`acp-view:${key}`);
      else localStorage.setItem(`acp-view:${key}`, JSON.stringify(value));
    } catch {}
  }
}
