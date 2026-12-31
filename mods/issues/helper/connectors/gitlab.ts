// GitLab issues (gitlab.com or self-managed). Without "projects": open issues
// assigned to you. With them: every open issue in each. "params" adds or replaces
// API filters, for example { "labels": "bug", "milestone": "v2" }.

import { baseUrl, issue, sourceToken, strings } from "./shared.mjs";

export function validate(source) {
  baseUrl(source.host ?? "https://gitlab.com", "host");
  strings(source.projects, "projects");
  if (source.params != null && (typeof source.params !== "object" || Array.isArray(source.params))) throw new Error('"params" must be an object');
}

export const host = (source) => new URL(source.host ?? "https://gitlab.com").host;

export async function token(source) {
  const host = baseUrl(source.host ?? "https://gitlab.com", "host");
  const t = await sourceToken(source, host === "https://gitlab.com" ? ["GITLAB_TOKEN"] : []);
  if (!t) throw new Error("not connected: use Connect, or set tokenCommand (a personal access token with read_api)");
  return t;
}

export function toIssue(source, x) {
  const ref = x.references?.full ?? "#" + x.iid;
  return issue(source, {
    ref,
    project: ref.split("#")[0] || null,
    title: x.title,
    url: x.web_url,
    status: x.state === "closed" ? "Closed" : "Open",
    category: x.state === "closed" ? "done" : "todo",
    type: x.issue_type && x.issue_type !== "issue" ? x.issue_type : null,
    assignees: (x.assignees ?? []).map((a) => a.username),
    labels: (x.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
    updated: x.updated_at,
    body: x.description,
  });
}

export async function list(source, { token, get }) {
  const api = baseUrl(source.host ?? "https://gitlab.com", "host") + "/api/v4";
  const headers = { Authorization: "Bearer " + token };
  const paths = source.projects?.length ? source.projects.map((p) => `/projects/${encodeURIComponent(p)}/issues`) : ["/issues"];
  const scope = source.projects?.length ? "all" : "assigned_to_me";
  let truncated = false;
  const fetchAll = async (path) => {
    const found = [];
    for (let page = 1; ; ) {
      const params = { scope, state: "opened", order_by: "updated_at", sort: "desc", ...source.params, per_page: Math.min(100, source.limit), page };
      const r = await get(api + path, params, headers);
      found.push(...r.json);
      const next = Number(r.headers.get("x-next-page"));
      if (!next || !r.json.length) return found;
      if (found.length >= source.limit) { truncated = true; return found; }
      page = next;
    }
  };
  const items = (await Promise.all(paths.map(fetchAll))).flat();
  return { issues: items.map((x) => toIssue(source, x)), truncated };
}
