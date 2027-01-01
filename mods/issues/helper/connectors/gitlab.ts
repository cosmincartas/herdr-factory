// GitLab issues (gitlab.com or self-managed). Without "projects": open issues
// assigned to you. With them: every open issue in each. "params" adds or replaces
// API filters, for example { "labels": "bug", "milestone": "v2" }.

import { baseUrl, fields, issue, list as items, required, sourceToken, spread, string, strings, text, word } from "./shared.ts";
import type { Asks, Fields, Listed, Source } from "./shared.ts";
import type { Issue } from "../../../../shared/issues/contract.ts";

export function validate(source: Fields): void {
  baseUrl(source.host ?? "https://gitlab.com", "host");
  strings(source.projects, "projects");
  if (source.params != null && (typeof source.params !== "object" || Array.isArray(source.params))) throw new Error('"params" must be an object');
}

export const host = (source: Source) => new URL(source.host ?? "https://gitlab.com").host;

export async function token(source: Source): Promise<string> {
  const host = baseUrl(source.host ?? "https://gitlab.com", "host");
  const t = await sourceToken(source, host === "https://gitlab.com" ? ["GITLAB_TOKEN"] : []);
  if (!t) throw new Error("not connected: use Connect, or set tokenCommand (a personal access token with read_api)");
  return t;
}

export const whoami = null, comments = null;

export function toIssue(source: Source, answer: unknown): Issue {
  const x = required(answer);
  const ref = string(fields(x.references).full ?? `#${x.iid}`);
  const type = text(x.issue_type);
  return issue(source, {
    provider: "gitlab",
    ref,
    project: ref.split("#")[0] || null,
    title: text(x.title),
    url: text(x.web_url),
    status: x.state === "closed" ? "Closed" : "Open",
    category: x.state === "closed" ? "done" : "todo",
    type: type && type !== "issue" ? type : null,
    assignees: items(x.assignees ?? []).map((a) => word(required(a).username)),
    labels: items(x.labels ?? []).map((l) => word(typeof l === "string" ? l : required(l).name)),
    updated: text(x.updated_at),
    body: text(x.description),
  });
}

export async function list(source: Source, { token, get }: Asks): Promise<Listed> {
  const api = baseUrl(source.host ?? "https://gitlab.com", "host") + "/api/v4";
  const headers = { Authorization: "Bearer " + token };
  const paths = source.projects?.length ? source.projects.map((p) => `/projects/${encodeURIComponent(p)}/issues`) : ["/issues"];
  const scope = source.projects?.length ? "all" : "assigned_to_me";
  let truncated = false;
  const fetchAll = async (path: string) => {
    const found: unknown[] = [];
    for (let page = 1; ; ) {
      const params = { scope, state: "opened", order_by: "updated_at", sort: "desc", ...source.params, per_page: Math.min(100, source.limit), page };
      const r = await get(api + path, params, headers);
      const more = spread(r.json);
      found.push(...more);
      const next = Number(r.headers.get("x-next-page"));
      if (!next || !more.length) return found;
      if (found.length >= source.limit) { truncated = true; return found; }
      page = next;
    }
  };
  const all = (await Promise.all(paths.map(fetchAll))).flat();
  return { issues: all.map((x) => toIssue(source, x)), truncated };
}