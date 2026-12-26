// GitHub issues (github.com or Enterprise Server) through the search API.
// Without "repos": open issues assigned to you. With them: every open issue in each.
// "query" replaces those filters with your own search terms.
// `source.here` (owner/repo, set by issues.mjs --repo) adds every open issue of that repo.

import { COMMENTS, baseUrl, issue, message, run, sourceToken, strings } from "./shared.mjs";

const PAGE = 100;
// No part may be "." or "..": a URL would resolve it away.
const REF = /^(?!\.\.?\/)([\w.-]+)\/(?!\.\.?#)([\w.-]+)#([1-9]\d*)$/;

export function validate(source) {
  baseUrl(source.host ?? "https://github.com", "host");
  for (const r of strings(source.repos, "repos")) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`"${r}" is not an owner/repo name`);
  if (source.query != null && typeof source.query !== "string") throw new Error('"query" must be text');
}

export const host = (source) => new URL(source.host ?? "https://github.com").host;

export async function token(source) {
  const host = new URL(source.host ?? "https://github.com").host;
  // Only github.com's token may come from the shared variables: they aren't meant for another host.
  const t = await sourceToken(source, host === "github.com" ? ["GH_TOKEN", "GITHUB_TOKEN"] : ["GH_ENTERPRISE_TOKEN"]);
  if (t) return t;
  const ask = async (gh) => (await run(gh, ["auth", "token", "--hostname", host])).stdout;
  let found = await ask("gh");
  // gh may not be on Herdr's PATH (mise, Homebrew): ask a login shell once.
  for (const sh of ["/bin/zsh", "/bin/bash"]) {
    if (found) break;
    const path = (await run(sh, ["-lic", "command -v gh"])).stdout.split("\n").pop();
    if (path?.startsWith("/")) found = await ask(path);
  }
  if (!found) throw Object.assign(new Error(`not connected: use Connect, or gh auth login --hostname ${host}`), { kind: "login" });
  return found;
}

/** One search per repo: how several repo: terms combine differs between GitHub's search versions. */
export function queries(source) {
  const base = "is:issue " + (source.query ?? (source.repos?.length ? "is:open" : "is:open archived:false assignee:@me"));
  return source.repos?.length ? source.repos.map((r) => `${base} repo:${r}`) : [base];
}

export function toIssue(source, x, me) {
  const repo = (x.repository_url ?? "").split("/").slice(-2).join("/");
  return issue(source, {
    ref: `${repo}#${x.number}`,
    project: repo,
    title: x.title,
    url: x.html_url,
    status: x.state === "closed" ? "Closed" : "Open",
    category: x.state === "closed" ? "done" : "todo",
    type: x.type?.name,
    assignees: (x.assignees ?? []).map((a) => a.login),
    labels: (x.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
    updated: x.updated_at,
    body: x.body,
    assignedToMe: me && (x.assignees ?? []).some((a) => a.login.toLowerCase() === me.toLowerCase()),
  });
}

function endpoint(source, token) {
  const host = baseUrl(source.host ?? "https://github.com", "host");
  const api = host === "https://github.com" ? "https://api.github.com" : host + "/api/v3";
  return { api, headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" } };
}

export async function whoami(source, { token, get }) {
  const { api, headers } = endpoint(source, token);
  return (await get(api + "/user", {}, headers)).json.login || null;
}

/** The page number of a Link header's rel="last", or null. Only the number is read: the address is never asked. */
function lastPage(link) {
  const url = /<([^>]*)>\s*;\s*rel="last"/.exec(link ?? "")?.[1];
  return url ? Number(new URL(url).searchParams.get("page")) || null : null;
}

/** GitHub lists them oldest first only: the first page says where the last one is. 3 requests at most. */
export async function comments(source, ref, { token, get }) {
  const [, owner, repo, number] = REF.exec(ref) ?? [];
  if (!number) throw new Error(`"${ref}" isn't a GitHub issue reference`);
  const { api, headers } = endpoint(source, token);
  const url = `${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}/comments`;
  const page = (n) => get(url, { per_page: PAGE, page: n }, headers, { redirect: "manual" });
  const first = await page(1);
  const last = lastPage(first.headers.get("link"));
  let found = first.json, total = found.length;
  if (last > 1) {
    found = (await page(last)).json;
    total = (last - 1) * PAGE + found.length;
    if (found.length < COMMENTS) found = [...(last === 2 ? first : await page(last - 1)).json, ...found];
  }
  return {
    total,
    // "ghost" is what GitHub shows for a deleted account.
    comments: found.slice(-COMMENTS).map((x) => ({ author: x.user?.login ?? "ghost", created: Date.parse(x.created_at) || null, body: x.body ?? "" })),
  };
}

export async function list(source, { token, get, me }) {
  const { api, headers } = endpoint(source, token);
  let truncated = false;
  const search = async (q) => {
    const found = [];
    for (let page = 1; ; page++) {
      const { json } = await get(api + "/search/issues", { q, sort: "updated", order: "desc", per_page: Math.min(PAGE, source.limit), page }, headers);
      const items = json.items ?? [];
      found.push(...items);
      if (json.incomplete_results) truncated = true;
      if (!items.length || found.length >= json.total_count) return found;
      if (found.length >= source.limit) { truncated = true; return found; }
    }
  };
  // The login may not reach this repo: that must not take the other issues with it.
  let warning = null;
  const here = source.here ? search(`is:issue is:open repo:${source.here}`).catch((e) => { warning = `${source.here}: ${e?.status === 422 ? "not found, or this login can't read it" : message(e)}`; return []; }) : [];
  const items = (await Promise.all([...queries(source).map(search), here])).flat();
  return { issues: items.map((x) => toIssue(source, x, me)), truncated, warning };
}
