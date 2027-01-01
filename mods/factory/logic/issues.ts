// The rules of a project's Issues tab: which issues of project-issues.json are its own, how they are
// filtered and ordered, when the file is too old, and what the tab says. Pure, tested by node.
//
// The file (mods/issues/helper writes it): { generated, projects: [{ id, github, jira, units }],
// units: [{ id, provider, name, host, limit, fetched, truncated, error: { kind, text }, issues }] }.

export const STALE_MS = 5 * 60e3;
export const PROVIDERS = { github: "GitHub", jira: "Jira" };
const RANK = { doing: 0, todo: 1 };

const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const recordOf = (data, project) => data?.projects.find((p) => p.id === project.id) ?? null;

/** Whether the file was made for the sources the project has now. */
export function known(data, project) {
  const record = recordOf(data, project);
  return !!record && sameList(record.github, project.github) && sameList(record.jira, project.jira);
}

export const sourced = (project) => project.github.length + project.jira.length > 0;

/** The project's units, without those of a source that was removed since the fetch. */
export function unitsOf(data, project) {
  const byId = new Map(data?.units.map((u) => [u.id, u]));
  const names = (u) => (project[u.provider] ?? []).map((n) => n.toLowerCase());
  return (recordOf(data, project)?.units ?? []).map((id) => byId.get(id)).filter((u) => u && names(u).includes(u.name.toLowerCase()));
}

/** One issue once, also when two units brought it. */
export const issuesOf = (units) => [...new Map(units.flatMap((u) => u.issues).map((x) => [x.key, x])).values()];

/** A Map of project id → its number of open issues. A project of which nothing was fetched has none. */
export function counts(data, projects) {
  const all = new Map(); // an id can be "constructor"
  for (const project of projects) {
    const units = unitsOf(data, project);
    if (units.some((u) => u.fetched)) all.set(project.id, issuesOf(units).length + (units.some((u) => u.truncated) ? "+" : ""));
  }
  return all;
}

/** `provider`: "github", "jira" or null for both. `words`: every one of them has to be there. */
export function matches(issues, { provider = null, mine = false, words = "" }) {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return issues.filter((x) => {
    if (provider && x.provider !== provider) return false;
    if (mine && x.assignedToMe !== true) return false;
    const text = [x.title, x.ref, x.status, x.type, x.priority, ...(x.labels ?? []), ...(x.assignees ?? [])].join(" ").toLowerCase();
    return wanted.every((w) => text.includes(w));
  });
}

/** The trackers that didn't say who is asking: "Assigned to me" leaves their issues out. */
export const unknownMe = (issues) => [...new Set(issues.filter((x) => typeof x.assignedToMe !== "boolean").map((x) => PROVIDERS[x.provider]))];

/** `by`: "recent", or "status": doing, then todo, then the rest; one status together. */
export function ordered(issues, by) {
  const recent = (a, b) => (b.updated ?? 0) - (a.updated ?? 0);
  const status = (a, b) => (RANK[a.category] ?? 2) - (RANK[b.category] ?? 2) || String(a.status).localeCompare(String(b.status));
  return [...issues].sort(by === "status" ? (a, b) => status(a, b) || recent(a, b) : recent);
}

/** The status to show, or null: GitHub's "Open" tells nothing in a list of open issues. */
export const statusOf = (x) => (!x.status || (x.provider === "github" && x.status.toLowerCase() === "open") ? null : x.status);

/** What a fetch was made for. */
export const signature = (projects) => JSON.stringify(projects.map((p) => [p.id, p.github, p.jira]));

/**
 * Whether to fetch now. `tried`: when this screen last did, 0 for never, so a failing helper isn't
 * started at every tick. `triedFor`: the signature it did it for.
 */
export function stale(data, projects, { now, tried, triedFor }) {
  if (!projects.some(sourced)) return false;
  if (now - Math.max(data?.generated ?? 0, tried) > STALE_MS) return true;
  // A login made since the screen opened doesn't rewrite the file: look once.
  if (tried === 0 && data?.units.some((u) => u.error?.kind === "login")) return true;
  return signature(projects) !== triedFor && projects.some((p) => !known(data, p));
}

export function age(t, now = Date.now()) {
  const s = (now - t) / 1000;
  return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago";
}

/** The sources that failed or were cut off: [{ unit, text, reconnect }]. */
export function problems(units, now = Date.now()) {
  return units.flatMap((unit) => {
    const name = `${PROVIDERS[unit.provider]} ${unit.name}`;
    const older = unit.fetched ? ` (showing issues from ${age(unit.fetched, now)})` : "";
    return [
      unit.error && { unit, text: `${name}: ${unit.error.text}${older}`, reconnect: unit.error.kind === "login" },
      unit.truncated && { unit, text: `${name}: the list was cut off, not every open issue is here. Its "limit" in connectors.json is ${unit.limit}.`, reconnect: false, cut: true },
    ].filter(Boolean);
  });
}

/**
 * Whether to fetch an issue's comments. `entry`: what is kept of it, { updated: the issue's when its
 * comments came, tried: the issue's at the last fetch }. `opened`: it was just selected. Otherwise the
 * list may have changed, and a failure isn't retried for the same `updated`.
 */
export const wantsComments = (entry, updated, opened) => !entry || (opened ? !entry.comments || entry.updated !== updated : entry.tried !== updated);

export const commentsTitle = (total) => (total === 0 ? "No comments." : total === 1 ? "1 comment" : `${total} comments`);

/** The line for the comments that aren't shown, or "". */
export function leftOut(total, shown) {
  const n = total - shown;
  return n > 0 ? `${n} older ${n === 1 ? "comment isn't" : "comments aren't"} shown.` : "";
}

/** Why the list has no rows. A project without a source has its own words in the view. */
export function emptyText({ loaded, refreshing, fetched, failed, total }) {
  if (!loaded) return "Loading…";
  if (total) return "Nothing matches.";
  if (refreshing && !fetched) return "Asking your issue trackers…";
  if (failed) return "No issues to show: an issue source failed.";
  return fetched ? "No open issues." : "Not fetched yet.";
}

/** Only web addresses: an issue's text can name any other handler of the desktop. */
export const isWeb = (url) => /^https?:\/\//i.test(url ?? "");
