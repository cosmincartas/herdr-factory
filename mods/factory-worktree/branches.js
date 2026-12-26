// Which existing branches the dialog offers to check out, and git's arguments for one. Pure, tested
// by node (mods/issues/test/branches.test.mjs).

/** `git for-each-ref` lines "<full ref>\t<short>\t<unix time>" → { ref, label, kind, branch, at }. */
export function readRefs(out) {
  return out.split("\n").flatMap((line) => {
    const [full, short, at] = line.split("\t");
    if (!full || full.endsWith("/HEAD")) return []; // origin/HEAD only repeats another branch
    const remote = full.startsWith("refs/remotes/");
    // The name without its remote: "refs/remotes/origin/fix/a" is fix/a.
    return [{ ref: short, label: short, kind: remote ? "remote" : "local", branch: remote ? full.split("/").slice(3).join("/") : short, at: Number(at) || 0 }];
  });
}

/** The branches to check out: the local ones, and the remote ones that have no local one yet. */
export function existingBranches(bases) {
  const local = new Set(bases.filter((b) => b.kind === "local").map((b) => b.branch));
  return bases.filter((b) => b.kind === "local" || (b.kind === "remote" && !local.has(b.branch)));
}

/** git's arguments that check one out in a new folder. A remote one gets a local branch that follows it. */
export const checkoutArgs = (b, path) => (b.kind === "remote" ? ["worktree", "add", "--track", "-b", b.branch, path, b.ref] : ["worktree", "add", path, b.ref]);
