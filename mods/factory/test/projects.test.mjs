// The rules of the projects: the file, the changes and their refusals, the warning, the suggestions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { add, addSource, COLORS, fillOf, githubOf, mainGithub, mismatch, parse, remotesFrom, remove, removeSource, rename, repoFrom, serialize, setRoot, suggestions } from "../projects.js";

const repo = (folder, remotes = [], common = folder + "/.git") => ({ key: common, folder, name: folder.split("/").pop(), remotes });
const at = (url, name = "origin") => ({ name, url });
const project = (id, more) => ({ id, name: id, root: "/code/" + id, color: "ansi6", github: [], jira: [], ...more });
const data = (...projects) => ({ version: 1, projects });
const keyOf = (root) => root + "/.git";

test("file: only a missing file means no projects", () => {
  assert.deepEqual(parse(null).data.projects, []);
  for (const text of ["", "  \n"]) assert.ok(parse(text).error, "an empty or blank file is broken");
});

test("file: anything else than version 1 with whole projects is broken", () => {
  const bad = ["{", "[]", "null", '{"projects":[]}', '{"version":2,"projects":[]}', '{"version":1}', '{"version":1,"projects":[{}]}',
    JSON.stringify(data(project("a", { github: "a/b" }))), JSON.stringify(data(project("a", { jira: [1] }))), JSON.stringify(data(project("a"), project("a")))];
  for (const text of bad) assert.ok(parse(text).error, text);
});

test("file: missing sources are empty, and unknown fields survive a change", () => {
  const read = parse('{"version":1,"mine":true,"projects":[{"id":"a","name":"A","root":"/a","extra":7}]}').data;
  assert.deepEqual([read.projects[0].github, read.projects[0].jira], [[], []]);
  const next = JSON.parse(serialize(rename("a", " B ")(read).data));
  assert.equal(next.mine, true);
  assert.deepEqual(next.projects[0], { id: "a", name: "B", root: "/a", extra: 7, github: [], jira: [] });
});

test("git: a worktree counts as its main checkout; a bare repository is its worktree", () => {
  assert.deepEqual(repoFrom("/code/app-wt\n/code/app/.git\n"), { key: "/code/app/.git", folder: "/code/app", name: "app" });
  assert.deepEqual(repoFrom("/code/proj/main\n/code/proj/.bare\n"), { key: "/code/proj/.bare", folder: "/code/proj/main", name: "proj" });
  assert.equal(repoFrom(""), null);
});

test("git: remotes and the GitHub repository of an address", () => {
  assert.deepEqual(remotesFrom("origin\thttps://me:token@github.com/A/B.git (fetch)\norigin\tx (push)\nup\tgit@host:c/d (fetch) [blob:none]\n"),
    [at("https://github.com/A/B.git"), at("git@host:c/d", "up")]);
  for (const url of ["git@github.com:Own/Repo.git", "https://github.com/Own/Repo", "ssh://git@ssh.github.com:443/Own/Repo.git", "git@github.com-work:Own/Repo.git"])
    assert.equal(githubOf(url), "Own/Repo", url);
  for (const url of ["git@gitlab.com:o/r.git", "/srv/git/r.git", "https://github.com.evil.test/o/r"]) assert.equal(githubOf(url), null, url);
  assert.equal(mainGithub([at("git@github.com:o/up", "up"), at("git@github.com:o/own")]), "o/own", "origin first");
  assert.equal(mainGithub([at("git@gitlab.com:o/r"), at("git@github.com:o/up", "up")]), "o/up", "else the first on GitHub");
});

test("warning: any remote counts, without case or host; no GitHub source, no warning", () => {
  const remotes = [at("git@gitlab.com:x/y"), at("git@work-alias:Own/Repo.git", "up")];
  assert.equal(mismatch(["own/repo"], remotes), false);
  assert.equal(mismatch(["other/thing"], remotes), true);
  assert.equal(mismatch(["own/repo"], []), true);
  assert.equal(mismatch([], []), false);
});

test("add: the folder's name, a slug that doesn't clash, and the least used color", () => {
  const first = add({ repo: repo("/code/My App"), github: ["o/a"], jira: [] })(data(), keyOf);
  assert.deepEqual(first.data.projects, [{ id: "my-app", name: "My App", root: "/code/My App", color: "ansi6", github: ["o/a"], jira: [] }]);
  const second = add({ repo: repo("/elsewhere/My App"), github: ["o/a"], jira: [] })(first.data, keyOf);
  assert.deepEqual([second.id, second.data.projects[1].color], ["my-app-2", "ansi3"]);
  assert.equal(add({ repo: repo("/x/__"), github: [], jira: [] })(data(), keyOf).id, "project");
});

test("add and change root: a taken repository is refused and names the other project", () => {
  const all = data(project("a"), project("b"));
  const wanted = repo("/code/a-main", [], "/code/a/.git"); // the same repository, seen from elsewhere
  for (const op of [add({ repo: wanted, github: [], jira: [] }), setRoot("b", wanted)]) assert.match(op(all, keyOf).error, /"a" already has/);
  assert.equal(setRoot("a", wanted)(all, keyOf).data.projects[0].root, "/code/a-main", "its own repository is no clash");
  assert.match(add({ repo: repo("/gone"), github: [], jira: [] })(data(project("g", { root: "/gone" })), () => null).error, /"g"/);
});

test("rename, remove and a project removed meanwhile", () => {
  assert.match(rename("a", "  ")(data(project("a"))).error, /needs a name/);
  assert.match(rename("z", "x")(data(project("a"))).error, /removed/);
  assert.deepEqual(remove("a")(data(project("a"), project("b"))).data.projects.map((p) => p.id), ["b"]);
});

test("sources: added, removed, and refused with the reason", () => {
  let all = data(project("a"));
  all = addSource("a", "github", " Own/Repo ")(all).data;
  all = addSource("a", "jira", "app")(all).data;
  assert.deepEqual([all.projects[0].github, all.projects[0].jira], [["Own/Repo"], ["APP"]]);
  for (const [kind, text, why] of [["github", "repo", /owner\/repo/], ["github", "https://github.com/a/b", /owner\/repo/], ["github", "own/repo", /already/],
    ["jira", "1AB", /Jira project key/], ["jira", "A", /Jira project key/], ["jira", "A-1", /Jira project key/], ["jira", " ", /Type a name/]])
    assert.match(addSource("a", kind, text)(all).error, why, text);
  assert.deepEqual(removeSource("a", "github", "Own/Repo")(all).data.projects[0].github, []);
});

test("a project's own field named error isn't a failure", () => {
  const all = data(project("a", { error: "import note", github: ["o/a"] }));
  for (const op of [rename("a", "B"), setRoot("a", repo("/code/x")), addSource("a", "jira", "APP"), removeSource("a", "github", "o/a")]) {
    const done = op(all, keyOf);
    assert.equal(done.error, undefined);
    assert.equal(done.data.projects[0].error, "import note");
  }
});

test("color: the stored one, else one that the id picks", () => {
  assert.equal(fillOf(project("a")), COLORS.ansi6);
  assert.ok(Object.values(COLORS).includes(fillOf(project("a", { color: undefined }))));
});

test("suggestions: open repositories on GitHub and factory.json's folders, once each, without projects", () => {
  const app = repo("/code/app", [at("git@github.com:o/app")]), lab = repo("/code/lab", [at("git@gitlab.com:o/lab")]);
  const used = repo("/code/used", [at("git@github.com:o/used")]);
  const found = suggestions([project("used")], keyOf, [app, app, lab, used, null], [{ key: "app", repo: app }, { key: "o/lab", repo: lab }, { key: "USED", repo: used }, { key: "X", repo: undefined }]);
  assert.deepEqual(found, [{ repo: app, github: ["o/app"], jira: ["APP"] }, { repo: lab, github: [], jira: [] }]);
  assert.deepEqual(suggestions([], keyOf, [lab], []), [], "an open repository without GitHub isn't suggested");
});
