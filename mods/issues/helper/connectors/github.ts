// GitHub issues (github.com or Enterprise Server) through the search API.
// Without "repos": open issues assigned to you. With them: every open issue in each.
// "query" replaces those filters with your own search terms.

import { COMMENTS, baseUrl, fields, issue, list as items, required, run, sourceToken, spread, string, strings, text, word } from "./shared.ts";
import type { Asks, Fields, Listed, Source } from "./shared.ts";
import type { Comments, Issue } from "../../../../shared/issues/contract.ts";

const PAGE = 100;
// No part may be "." or "..": a URL would resolve it away.
const REF = /^(?!\.\.?\/)([\w.-]+)\/(?!\.\.?#)([\w.-]+)#([1-9]\d*)$/;

export function validate(source: Fields): void {
  baseUrl(source.host ?? "https://github.com", "host");
  for (const r of strings(source.repos, "repos")) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`"${r}" is not an owner/repo name`);
  if (source.query != null && typeof source.query !== "string") throw new Error('"query" must be text');
}

export const host = (source: Source) => new URL(source.host ?? "https://github.com").host;

export async function token(source: Source): Promise<string> {
  const host = new URL(source.host ?? "https://github.com").host;
  // Only github.com's token may come from the shared variables: they aren't meant for another host.
  const t = await sourceToken(source, host === "github.com" ? ["GH_TOKEN", "GITHUB_TOKEN"] : ["GH_ENTERPRISE_TOKEN"]);
  if (t) return t;
  const ask = async (gh: string) => (await run(gh, ["auth", "token", "--hostname", host])).stdout;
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
export function queries(source: Source): string[] {
  const base = "is:issue " + (source.query ?? (source.repos?.length ? "is:open" : "is:open archived:false assignee:@me"));
  return source.repos?.length ? source.repos.map((r) => `${base} repo:${r}`) : [base];
}

export function toIssue(source: Source, answer: unknown, me?: string | null): Issue {
  const x = required(answer);
  const repo = string(x.repository_url ?? "").split("/").slice(-2).join("/");
  const logins = items(x.assignees ?? []).map((a) => required(a).login);
  return issue(source, {
    provider: "github",
    ref: `${repo}#${x.number}`,
    project: repo,
    title: text(x.title),
    url: text(x.html_url),
    status: x.state === "closed" ? "Closed" : "Open",
    category: x.state === "closed" ? "done" : "todo",
    type: text(fields(x.type).name),
    assignees: logins.map(word),
    labels: items(x.labels ?? []).map((l) => word(typeof l === "string" ? l : required(l).name)),
    updated: text(x.updated_at),
    body: text(x.body),
    assignedToMe: me == null ? me : !!me && logins.some((login) => string(login).toLowerCase() === me.toLowerCase()),
  });
}

function endpoint(source: Source, token: string) {
  const host = baseUrl(source.host ?? "https://github.com", "host");
  const api = host === "https://github.com" ? "https://api.github.com" : host + "/api/v3";
  return { api, headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" } };
}

export async function whoami(source: Source, { token, get }: Asks): Promise<string | null> {
  const { api, headers } = endpoint(source, token);
  return text(required((await get(api + "/user", {}, headers)).json).login) || null;
}

/** The page number of a Link header's rel="last", or null. Only the number is read: the address is never asked. */
function lastPage(link: string | null): number | null {
  const url = /<([^>]*)>\s*;\s*rel="last"/.exec(link ?? "")?.[1];
  return url ? Number(new URL(url).searchParams.get("page")) || null : null;
}

/** GitHub lists them oldest first only: the first page says where the last one is. 3 requests at most. */
export async function comments(source: Source, ref: string, { token, get }: Asks): Promise<Comments> {
  const [, owner, repo, number] = REF.exec(ref) ?? [];
  if (!number) throw new Error(`"${ref}" isn't a GitHub issue reference`);
  const { api, headers } = endpoint(source, token);
  const url = `${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}/comments`;
  const page = (n: number) => get(url, { per_page: PAGE, page: n }, headers, { redirect: "manual" });
  const first = await page(1);
  const last = lastPage(first.headers.get("link")) ?? 1;
  let found: unknown[], total: number;
  if (last > 1) {
    required(first.json);
    const { json } = await page(last);
    // A text was taken too, when short enough to be added to the page before.
    found = items(typeof json === "string" && json.length < COMMENTS ? [] : json);
    total = (last - 1) * PAGE + found.length;
    if (found.length < COMMENTS) found = [...spread((last === 2 ? first : await page(last - 1)).json), ...found];
  } else {
    found = items(first.json);
    total = found.length;
  }
  return {
    total,
    // "ghost" is what GitHub shows for a deleted account.
    comments: found.slice(-COMMENTS).map(required).map((x) => ({
      author: text(fields(x.user).login) ?? "ghost", created: Date.parse(word(x.created_at)) || null, body: word(x.body),
    })),
  };
}

export async function list(source: Source, { token, get, me }: Asks & { me?: string | null }): Promise<Listed> {
  const { api, headers } = endpoint(source, token);
  let truncated = false;
  const search = async (q: string) => {
    const found: unknown[] = [];
    for (let page = 1; ; page++) {
      const { json } = await get(api + "/search/issues", { q, sort: "updated", order: "desc", per_page: Math.min(PAGE, source.limit), page }, headers);
      const answer = required(json);
      const more = spread(answer.items ?? []);
      found.push(...more);
      if (answer.incomplete_results) truncated = true;
      if (!more.length || found.length >= Number(answer.total_count)) return found;
      if (found.length >= source.limit) { truncated = true; return found; }
    }
  };
  const all = (await Promise.all(queries(source).map(search))).flat();
  return { issues: all.map((x) => toIssue(source, x, me)), truncated };
}