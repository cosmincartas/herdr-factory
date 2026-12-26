// Jira Cloud issues through JQL search. Without "jql": unfinished issues assigned to you.
// Login is OAuth, or your Atlassian "email" plus an API token. OAuth and tokens with
// scopes only work through Atlassian's gateway, which needs the site's cloud ID: OAuth
// brings it, for a token with scopes set "cloudId".

import { adfToMarkdown } from "./adf.mjs";
import { HttpError, baseUrl, issue, sourceToken } from "./shared.mjs";

export const DEFAULT_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
const FIELDS = "summary,status,issuetype,priority,assignee,labels,project,updated,description";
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
  if (!t) throw new Error("not connected: use Connect, or set email and tokenCommand (an Atlassian API token)");
  if (!source.email) throw new Error('"email" is missing: the Atlassian account the token belongs to');
  return t;
}

export function toIssue(source, x) {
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
  });
}

export async function list(source, { token, oauth, email = source.email, cloudId = source.cloudId, get }) {
  const base = cloudId ? "https://api.atlassian.com/ex/jira/" + cloudId : baseUrl(source.site, "site");
  const headers = { Authorization: oauth ? "Bearer " + token : "Basic " + Buffer.from(email + ":" + token).toString("base64") };
  const found = [];
  const seen = new Set();
  let truncated = false;
  for (let next; ; ) {
    const { json, headers: answer } = await get(base + "/rest/api/3/search/jql",
      { jql: source.jql ?? DEFAULT_JQL, fields: FIELDS, maxResults: Math.min(100, source.limit), nextPageToken: next }, headers, { redirect: "manual" });
    // Jira answers a bad Basic login 200 with no issues; only this header tells.
    if (!oauth && answer?.get("x-seraph-loginreason")?.includes("AUTHENTICATED_FAILED")) throw new HttpError(401);
    found.push(...(json.issues ?? []));
    next = json.nextPageToken;
    // Jira has returned the same token twice and never set isLast: stop on a token already used.
    if (json.isLast || !next || seen.has(next)) break;
    if (found.length >= source.limit) { truncated = true; break; }
    seen.add(next);
  }
  return { issues: found.map((x) => toIssue(source, x)), truncated };
}
