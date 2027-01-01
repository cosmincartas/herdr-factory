// Jira Cloud issues through JQL search. Without "jql": unfinished issues assigned to you.
// Login is OAuth, or your Atlassian "email" plus an API token. OAuth and tokens with
// scopes only work through Atlassian's gateway, which needs the site's cloud ID: OAuth
// brings it, for a token with scopes set "cloudId".

import { adfToMarkdown } from "./adf.ts";
import { COMMENTS, HttpError, baseUrl, fields, issue, list as items, number, required, sourceToken, spread, string, text, word } from "./shared.ts";
import type { Asks, Fields, Listed, Login, Source } from "./shared.ts";
import type { Category, Comments, Issue } from "../../../../shared/issues/contract.ts";

export const DEFAULT_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
const FIELDS = "summary,status,issuetype,priority,assignee,labels,project,updated,description";
const REF = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;
const CATEGORY: Record<string, Category> = { new: "todo", indeterminate: "doing", done: "done" };

export function validate(source: Fields): void {
  if (!source.site) throw new Error('"site" is missing, for example https://acme.atlassian.net');
  baseUrl(source.site, "site");
  if (source.jql != null && typeof source.jql !== "string") throw new Error('"jql" must be text');
  if (source.cloudId != null && !/^[\w-]+$/.test(String(source.cloudId))) throw new Error('"cloudId" is not valid');
}

export const host = (source: Source) => new URL(String(source.site)).host;

export async function token(source: Source): Promise<string> {
  const t = await sourceToken(source, ["JIRA_API_TOKEN"]);
  if (!t) throw Object.assign(new Error("not connected: use Connect, or set email and tokenCommand (an Atlassian API token)"), { kind: "login" });
  if (!source.email) throw new Error('"email" is missing: the Atlassian account the token belongs to');
  return t;
}

export function toIssue(source: Source, answer: unknown, me?: string | null): Issue {
  const x = required(answer), f = fields(x.fields);
  const project = fields(f.project).name, assignee = fields(f.assignee);
  const category = word(fields(fields(f.status).statusCategory).key);
  return issue(source, {
    provider: "jira",
    ref: String(x.key),
    project: project == null ? string(x.key).split("-")[0] : text(project),
    title: text(f.summary),
    url: baseUrl(source.site, "site") + "/browse/" + String(x.key),
    status: text(fields(f.status).name),
    category: Object.hasOwn(CATEGORY, category) ? CATEGORY[category] : "todo",
    type: text(fields(f.issuetype).name),
    priority: text(fields(f.priority).name),
    assignees: f.assignee ? [word(assignee.displayName)] : [],
    labels: Array.isArray(f.labels) ? f.labels.map(word) : [],
    updated: text(f.updated),
    body: adfToMarkdown(f.description),
    // "" is a login that has nothing assigned: false for every issue, not unknown.
    assignedToMe: me == null ? me : text(assignee.accountId) === me,
  });
}

function endpoint(source: Source, { token, oauth, email = source.email, cloudId = source.cloudId }: Login) {
  const base = cloudId ? "https://api.atlassian.com/ex/jira/" + cloudId : baseUrl(source.site, "site");
  return { base, headers: { Authorization: oauth ? "Bearer " + token : "Basic " + Buffer.from(email + ":" + token).toString("base64") } };
}

// Jira answers a bad Basic login 200 with nothing in it; only this header tells.
function rejected(oauth: boolean | undefined, headers: Headers) {
  if (!oauth && headers?.get("x-seraph-loginreason")?.includes("AUTHENTICATED_FAILED")) throw new HttpError(401);
}

/** The accountId, read from an issue assigned to this login: /myself would need another scope. */
export async function whoami(source: Source, login: Asks): Promise<string | null> {
  const { base, headers } = endpoint(source, login);
  const { json } = await login.get(base + "/rest/api/3/search/jql", { jql: "assignee = currentUser()", maxResults: 1, fields: "assignee" }, headers, { redirect: "manual" });
  const [x] = spread(required(json).issues ?? []);
  return x ? text(fields(fields(fields(x).fields).assignee).accountId) : "";
}

/** Whether this login can see the project. */
export async function hasProject(source: Source, key: string, login: Asks): Promise<boolean> {
  const { base, headers } = endpoint(source, login);
  try { await login.get(base + "/rest/api/3/project/" + key, {}, headers, { redirect: "manual" }); }
  catch (e) {
    if (fields(e).status === 404) return false;
    throw e;
  }
  return true;
}

/** Asked newest first, so that only the newest are read; a server may answer fewer than asked. */
export async function comments(source: Source, ref: string, login: Asks): Promise<Comments> {
  if (!REF.test(ref)) throw new Error(`"${ref}" isn't a Jira issue reference`);
  const { base, headers } = endpoint(source, login);
  const url = base + "/rest/api/3/issue/" + encodeURIComponent(ref) + "/comment";
  const found: unknown[] = [];
  let total: number, page: unknown[];
  do {
    const { json, headers: answer } = await login.get(url, { orderBy: "-created", maxResults: COMMENTS, startAt: found.length }, headers, { redirect: "manual" });
    rejected(login.oauth, answer);
    const body = required(json);
    page = spread(body.comments ?? []);
    found.push(...page);
    total = number(body.total) ?? found.length;
  } while (page.length && found.length < Math.min(total, COMMENTS));
  return {
    total,
    comments: found.slice(0, COMMENTS).reverse().map(required).map((x) => ({
      author: text(fields(x.author).displayName) ?? "Anonymous", created: Date.parse(word(x.created)) || null, body: adfToMarkdown(x.body),
    })),
  };
}

export async function list(source: Source, login: Asks & { me?: string | null }): Promise<Listed> {
  const { get, me, oauth } = login;
  const { base, headers } = endpoint(source, login);
  const found: unknown[] = [];
  const seen = new Set<unknown>();
  let truncated = false;
  for (let next: unknown; ; ) {
    const { json, headers: answer } = await get(base + "/rest/api/3/search/jql",
      { jql: source.jql ?? DEFAULT_JQL, fields: FIELDS, maxResults: Math.min(100, source.limit), nextPageToken: next }, headers, { redirect: "manual" });
    rejected(oauth, answer);
    const body = required(json);
    found.push(...items(body.issues === "" ? [] : body.issues ?? []));
    next = body.nextPageToken;
    // Jira has returned the same token twice and never set isLast: stop on a token already used.
    if (body.isLast || !next || seen.has(next)) break;
    if (found.length >= source.limit) { truncated = true; break; }
    seen.add(next);
  }
  return { issues: found.map((x) => toIssue(source, x, me)), truncated };
}