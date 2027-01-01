// The rules of a project's Issues tab: which issues of project-issues.json are its own, how they are
// filtered and ordered, when the file is too old, and what the tab says. Pure, tested by node.
//
// The file (mods/issues/helper writes it): { generated, projects: [{ id, github, jira, units }],
// units: [{ id, provider, name, host, limit, fetched, truncated, error: { kind, text }, issues }] }.

import type { Category, Comment, Comments, Issue, ProjectIssues, Provider, Unit } from "../../../shared/issues/contract.ts";
import { record } from "../../../shared/runs/contract.ts";
import type { Project } from "./projects.ts";

type Sources = Pick<Project, "id" | "github" | "jira">;

export const STALE_MS = 5 * 60e3;
export const PROVIDERS: Record<Unit["provider"], string> & Partial<Record<Provider, string>> = { github: "GitHub", jira: "Jira" };
const RANK: Partial<Record<Category, number>> = { doing: 0, todo: 1 };

// ---------- what is read ----------
// Only what would make the screen throw while drawing is refused: a field that is missing, and that the code
// copes with, is taken as it is. So the types say more than is looked at, as the contract is what the helper writes.

/** Whether a value can be shown as text: not an object, which no element takes as a child. */
export const shown = (x: unknown) => x === null || typeof x !== "object";
export const absentOr = (x: unknown, is: (x: unknown) => boolean) => x === undefined || x === null || is(x);
const isString = (x: unknown) => typeof x === "string";

const drawableIssue = (x: unknown) => x !== null && (!record(x) || ([x.title, x.ref, x.status, x.type, x.priority].every(shown)
  && absentOr(x.labels, Array.isArray) && absentOr(x.assignees, Array.isArray) && absentOr(x.body, isString)
  && (x.provider !== "github" || !x.status || isString(x.status))));

/** Whether project-issues.json, parsed, can be drawn. `ids`: the projects of now, whose records alone count; without it, all do. */
export function isProjectIssues(data: unknown, ids?: string[]): data is ProjectIssues {
  if (!record(data) || !Array.isArray(data.projects) || !Array.isArray(data.units)) return false;
  const projects: unknown[] = data.projects, units: unknown[] = data.units;
  if (!projects.every((p) => p !== null)) return false;
  const now = new Set<unknown>(ids);
  const records = projects.filter(record).filter((p) => !ids || now.has(p.id));
  if (!records.every((p) => absentOr(p.units, Array.isArray))) return false;
  // A unit that none of them names is never drawn.
  const named = new Set(records.flatMap((p): unknown[] => (Array.isArray(p.units) ? p.units : [])));
  return units.every((u) => u !== null && (!record(u) || !named.has(u.id) || (typeof u.name === "string"
    // Nor are the issues of a provider that no project has sources of.
    && ((u.provider !== "github" && u.provider !== "jira") || (Array.isArray(u.issues) && u.issues.every(drawableIssue))))));
}

/** Whether what `issues.mjs --comments` answered can be drawn. */
export const isComments = (answer: unknown): answer is Comments => record(answer) && Array.isArray(answer.comments)
  && answer.comments.every((c: unknown) => c !== null && (!record(c) || (shown(c.author) && absentOr(c.body, isString))));

// ---------- the list ----------

const sameList = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const recordOf = (data: ProjectIssues | null | undefined, project: Sources) => data?.projects.find((p) => p.id === project.id) ?? null;

/** Whether the file was made for the sources the project has now. */
export function known(data: ProjectIssues | null | undefined, project: Sources) {
  const record = recordOf(data, project);
  return !!record && sameList(record.github, project.github) && sameList(record.jira, project.jira);
}

export const sourced = (project: Sources) => project.github.length + project.jira.length > 0;

/** The project's units, without those of a source that was removed since the fetch. */
export function unitsOf(data: ProjectIssues | null | undefined, project: Sources) {
  const byId = new Map(data?.units.map((u): [string, Unit] => [u.id, u]));
  // Only the source lists: another provider has none, whatever else the project has under its name.
  const names = (u: Unit) => ((u.provider === "github" || u.provider === "jira" ? project[u.provider] : null) ?? []).map((n) => n.toLowerCase());
  return (recordOf(data, project)?.units ?? []).map((id) => byId.get(id)).filter((u): u is Unit => !!u && names(u).includes(u.name.toLowerCase()));
}

/** One issue once, also when two units brought it. */
export const issuesOf = (units: Unit[]) => [...new Map(units.flatMap((u) => u.issues).map((x): [string, Issue] => [x.key, x])).values()];

/** A Map of project id → its number of open issues. A project of which nothing was fetched has none. */
export function counts(data: ProjectIssues | null | undefined, projects: Sources[]) {
  const all = new Map<string, number | string>(); // an id can be "constructor"
  for (const project of projects) {
    const units = unitsOf(data, project);
    if (units.some((u) => u.fetched)) all.set(project.id, issuesOf(units).length + (units.some((u) => u.truncated) ? "+" : ""));
  }
  return all;
}

/** `provider`: "github", "jira" or null for both. `words`: every one of them has to be there. */
export function matches(issues: Issue[], { provider = null, mine = false, words = "" }: { provider?: Provider | null; mine?: boolean; words?: string }) {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return issues.filter((x) => {
    if (provider && x.provider !== provider) return false;
    if (mine && x.assignedToMe !== true) return false;
    const text = [x.title, x.ref, x.status, x.type, x.priority, ...(x.labels ?? []), ...(x.assignees ?? [])].join(" ").toLowerCase();
    return wanted.every((w) => text.includes(w));
  });
}

/** The trackers that didn't say who is asking: "Assigned to me" leaves their issues out. */
export const unknownMe = (issues: Issue[]) => [...new Set(issues.filter((x) => typeof x.assignedToMe !== "boolean").map((x) => PROVIDERS[x.provider]))];

/** `by`: "recent", or "status": doing, then todo, then the rest; one status together. */
export function ordered(issues: Issue[], by: string) {
  const recent = (a: Issue, b: Issue) => (b.updated ?? 0) - (a.updated ?? 0);
  const status = (a: Issue, b: Issue) => (RANK[a.category] ?? 2) - (RANK[b.category] ?? 2) || String(a.status).localeCompare(String(b.status));
  return [...issues].sort(by === "status" ? (a, b) => status(a, b) || recent(a, b) : recent);
}

/** The status to show, or null: GitHub's "Open" tells nothing in a list of open issues. */
export const statusOf = (x: Issue) => (!x.status || (x.provider === "github" && x.status.toLowerCase() === "open") ? null : x.status);

/** What a fetch was made for. */
export const signature = (projects: Sources[]) => JSON.stringify(projects.map((p) => [p.id, p.github, p.jira]));

/**
 * Whether to fetch now. `tried`: when this screen last did, 0 for never, so a failing helper isn't
 * started at every tick. `triedFor`: the signature it did it for.
 */
export function stale(data: ProjectIssues | null | undefined, projects: Sources[], { now, tried, triedFor }: { now: number; tried: number; triedFor: string }) {
  if (!projects.some(sourced)) return false;
  if (now - Math.max(data?.generated ?? 0, tried) > STALE_MS) return true;
  // A login made since the screen opened doesn't rewrite the file: look once.
  if (tried === 0 && data?.units.some((u) => u.error?.kind === "login")) return true;
  return signature(projects) !== triedFor && projects.some((p) => !known(data, p));
}

export function age(t: number, now = Date.now()) {
  const s = (now - t) / 1000;
  return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago";
}

/** The sources that failed or were cut off: [{ unit, text, reconnect }]. */
export function problems(units: Unit[], now = Date.now()) {
  return units.flatMap((unit) => {
    const name = `${PROVIDERS[unit.provider]} ${unit.name}`;
    const older = unit.fetched ? ` (showing issues from ${age(unit.fetched, now)})` : "";
    return [
      unit.error && { unit, text: `${name}: ${unit.error.text}${older}`, reconnect: unit.error.kind === "login" },
      unit.truncated && { unit, text: `${name}: the list was cut off, not every open issue is here. Its "limit" in connectors.json is ${unit.limit}.`, reconnect: false, cut: true },
    ].filter((p) => !!p);
  });
}

/**
 * Whether to fetch an issue's comments. `entry`: what is kept of it, { updated: the issue's when its
 * comments came, tried: the issue's at the last fetch }. `opened`: it was just selected. Otherwise the
 * list may have changed, and a failure isn't retried for the same `updated`.
 */
/** What is kept of an issue's comments. */
export type Kept = { tried?: number | null; updated?: number | null; total?: number; comments?: Comment[]; error: string };

export const wantsComments = (entry: Pick<Kept, "tried" | "updated" | "comments"> | undefined, updated: number | null, opened: boolean) => !entry || (opened ? !entry.comments || entry.updated !== updated : entry.tried !== updated);

export const commentsTitle = (total: number) => (total === 0 ? "No comments." : total === 1 ? "1 comment" : `${total} comments`);

/** The line for the comments that aren't shown, or "". */
export function leftOut(total: number, shown: number) {
  const n = total - shown;
  return n > 0 ? `${n} older ${n === 1 ? "comment isn't" : "comments aren't"} shown.` : "";
}

/** Why the list has no rows. A project without a source has its own words in the view. */
export function emptyText({ loaded, refreshing, fetched, failed, total }: { loaded: boolean; refreshing: boolean; fetched: boolean; failed: boolean; total: number }) {
  if (!loaded) return "Loading…";
  if (total) return "Nothing matches.";
  if (refreshing && !fetched) return "Asking your issue trackers…";
  if (failed) return "No issues to show: an issue source failed.";
  return fetched ? "No open issues." : "Not fetched yet.";
}

/** Only web addresses: an issue's text can name any other handler of the desktop. */
export const isWeb = (url: string | null | undefined) => /^https?:\/\//i.test(url ?? "");
