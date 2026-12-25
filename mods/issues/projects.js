// Which project an issue belongs to, and which projects the current folder is about. Pure, tested by node.

/** "owner/repo" for GitHub and GitLab, the project's key (APP) for Jira. */
export const projectKey = (x) => (x.provider === "jira" ? x.ref.split("-")[0] : x.project ?? x.ref);

/** "git@github.com:Owner/Repo.git" → "owner/repo". */
export const slugOf = (url) => /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec((url ?? "").trim())?.[1].toLowerCase() ?? null;

/**
 * "git@github.com:Owner/Repo.git" → "github.com/owner/repo", for an address with exactly an owner
 * and a name; else null. A login in the address is left out.
 */
export function repoOf(url) {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]*@)?([\w.-]+)(?::\d+)?\/|(?:[\w.-]+@)?([\w.-]+):)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec((url ?? "").trim());
  if (!m) return null;
  // ssh.github.com is GitHub over port 443; "github.com-work" is the usual alias for a second account.
  const host = (m[1] ?? m[2]).toLowerCase().replace(/^(?:ssh\.github\.com|github\.com-.+)$/, "github.com");
  return host + "/" + m[3].toLowerCase();
}

/**
 * The projects of these issues with their count, the biggest first: [{ key, label, count }].
 * `repo` ("owner/repo") is listed even without issues.
 */
export function projectsOf(issues, repo = null) {
  const all = new Map();
  for (const x of issues) {
    const key = projectKey(x);
    const p = all.get(key) ?? { key, label: x.provider === "jira" ? x.project ?? key : key.split("/").pop(), count: 0 };
    p.count++;
    all.set(key, p);
  }
  if (repo && ![...all.keys()].some((k) => k.toLowerCase() === repo)) all.set(repo, { key: repo, label: repo.split("/").pop(), count: 0 });
  const list = [...all.values()], seen = (l) => list.filter((p) => p.label === l).length;
  const twice = new Set(list.filter((p) => seen(p.label) > 1).map((p) => p.key));
  for (const p of list) if (twice.has(p.key)) p.label = p.key; // same name, different owner
  return list.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Project keys for a checkout: its remote, and those factory.json keeps in it (Jira projects). */
export function projectsHere(remote, checkout, repos) {
  const slug = slugOf(remote);
  return [...(slug ? [slug] : []), ...Object.entries(repos ?? {}).filter(([, folder]) => checkout && folder === checkout).map(([key]) => key)];
}

/**
 * The project keys to show, or null for all. `picked` is the person's choice (null: all), or
 * undefined before any: then the current folder's projects, if they have issues.
 */
export function shownProjects(picked, here, projects) {
  const wanted = (picked === undefined ? here : picked ?? []).map((k) => k.toLowerCase());
  const keys = projects.map((p) => p.key).filter((k) => wanted.includes(k.toLowerCase()));
  return keys.length ? keys : null;
}
