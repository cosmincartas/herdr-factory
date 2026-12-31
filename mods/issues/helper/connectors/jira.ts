// Jira Cloud issues through JQL search. Without "jql": unfinished issues assigned to you.
// Login is OAuth, or your Atlassian "email" plus an API token. OAuth and tokens with
// scopes only work through Atlassian's gateway, which needs the site's cloud ID: OAuth
// brings it, for a token with scopes set "cloudId".

import { adfToMarkdown } from "./adf.mjs";
import { COMMENTS, HttpError, baseUrl, issue, sourceToken } from "./shared.mjs";

export const DEFAULT_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
const FIELDS = "summary,status,issuetype,priority,assignee,labels,project,updated,description";
const REF = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;
const CATEGORY = { new: "todo", undefined: "todo", indeterminate: "doing", done: "done" };

export function validate(source) {
  if (!source.site) throw new Error('"site" is missing, for example https://acme.atlassian.net');
  baseUrl(source.site, "site");
  if (source.jql != null && typeof source.jql !== "string") throw new Error('"jql" must be text');
  if (source.cloudId != null && !/^[\w-]+$/.test(source.cloudId)) throw new Error('"cloudId" is not valid');
}

export const host = (source) => new URL(source.site).host;

export async function token(source) {
  const t = await sourceToken(source, ["JIRA_API_TOKEN"]);
  if (!t) throw Object.assign(new Error("not connected: use Connect, or set email and tokenCommand (an Atlassian API token)"), { kind: "login" });
  if (!source.email) throw new Error('"email" is missing: the Atlassian account the token belongs to');
  return t;
}

export function toIssue(source, x, me) {
  const f = x.fields ?? {};
  return issue(source, {
    ref: x.key,
    project: f.project?.name ?? x.key.split("-")[0],
    title: f.summary,
    url: baseUrl(source.site, "site") + "/browse/" + x.key,
    status: f.status?.name,
    category: CATEGORY[f.status?.statusCategory?.key] ?? "todo",
    type: f.issuetype?.name,
    priority: f.priority?.name,
    assignees: f.assignee ? [f.assignee.displayName] : [],
    labels: f.labels,
    updated: f.updated,
    body: adfToMarkdown(f.description),
    // "" is a login that has nothing assigned: false for every issue, not unknown.
    assignedToMe: me == null ? me : f.assignee?.accountId === me,
  });
}

function endpoint(source, { token, oauth, email = source.email, cloudId = source.cloudId }) {
  const base = cloudId ? "https://api.atlassian.com/ex/jira/" + cloudId : baseUrl(source.site, "site");
  return { base, headers: { Authorization: oauth ? "Bearer " + token : "Basic " + Buffer.from(email + ":" + token).toString("base64") } };
}

// Jira answers a bad Basic login 200 with nothing in it; only this header tells.
function rejected(oauth, headers) {
  if (!oauth && headers?.get("x-seraph-loginreason")?.includes("AUTHENTICATED_FAILED")) throw new HttpError(401);
}

/** The accountId, read from an issue assigned to this login: /myself would need another scope. */
export async function whoami(source, login) {
  const { base, headers } = endpoint(source, login);
  const [x] = (await login.get(base + "/rest/api/3/search/jql", { jql: "assignee = currentUser()", maxResults: 1, fields: "assignee" }, headers, { redirect: "manual" })).json.issues ?? [];
  return x ? x.fields?.assignee?.accountId ?? null : "";
}

/** Whether this login can see the project. */
export async function hasProject(source, key, login) {
  const { base, headers } = endpoint(source, login);
  try { await login.get(base + "/rest/api/3/project/" + key, {}, headers, { redirect: "manual" }); }
  catch (e) {
    if (e?.status === 404) return false;
    throw e;
  }
  return true;
}

/** Asked newest first, so that only the newest are read; a server may answer fewer than asked. */
export async function comments(source, ref, login) {
  if (!REF.test(ref)) throw new Error(`"${ref}" isn't a Jira issue reference`);
  const { base, headers } = endpoint(source, login);
  const url = base + "/rest/api/3/issue/" + encodeURIComponent(ref) + "/comment";
  const found = [];
  let total, page;
  do {
    const { json, headers: answer } = await login.get(url, { orderBy: "-created", maxResults: COMMENTS, startAt: found.length }, headers, { redirect: "manual" });
    rejected(login.oauth, answer);
    page = json.comments ?? [];
    found.push(...page);
    total = json.total ?? found.length;
  } while (page.length && found.length < Math.min(total, COMMENTS));
  return {
    total,
    comments: found.slice(0, COMMENTS).reverse().map((x) => ({ author: x.author?.displayName ?? "Anonymous", created: Date.parse(x.created) || null, body: adfToMarkdown(x.body) })),
  };
}

export async function list(source, login) {
  const { get, me, oauth } = login;
  const { base, headers } = endpoint(source, login);
  const found = [];
  const seen = new Set();
  let truncated = false;
  for (let next; ; ) {
    const { json, headers: answer } = await get(base + "/rest/api/3/search/jql",
      { jql: source.jql ?? DEFAULT_JQL, fields: FIELDS, maxResults: Math.min(100, source.limit), nextPageToken: next }, headers, { redirect: "manual" });
    rejected(oauth, answer);
    found.push(...(json.issues ?? []));
    next = json.nextPageToken;
    // Jira has returned the same token twice and never set isLast: stop on a token already used.
    if (json.isLast || !next || seen.has(next)) break;
    if (found.length >= source.limit) { truncated = true; break; }
    seen.add(next);
  }
  return { issues: found.map((x) => toIssue(source, x, me)), truncated };
}
