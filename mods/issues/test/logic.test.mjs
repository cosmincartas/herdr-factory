// What the New space dialog offers and what Create does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentsIn, at, away, firstPick, groupProjects, machinesIn, placeOf, plan, repoFrom, typedPath, usable, whatChoices, whereChoices } from "../logic/space.ts";

const repo = (folder, name = folder.split("/").pop()) => ({ key: folder + "/.git", folder, name });
const ODD = `/w/it's "ünï" $(x) \`y\``;

test("placeOf: the first terminal's live folder, else where the space was made", () => {
  const space = { folder: "/made", tabs: [{ id: "a" }] };
  assert.equal(placeOf(space, [{ tab: "b", cwd: "/no" }, { tab: "a", cwd: null }, { tab: "a", cwd: ODD }]), ODD);
  assert.equal(placeOf(space, []), "/made");
  assert.equal(placeOf({ folder: "" }, []), null);
});

test("repoFrom: a worktree counts as its main checkout; a bare one is stood for by its worktree", () => {
  assert.deepEqual(repoFrom(`/trees/fix\n${ODD}/.git\n`), { key: ODD + "/.git", folder: ODD, name: ODD.slice(3) });
  assert.deepEqual(repoFrom("/p/main\n/p/.bare\n"), { key: "/p/.bare", folder: "/p/main", name: "p" });
  assert.deepEqual(repoFrom("C:/w/shop\r\nC:/w/shop/.git\r\n"), { key: "C:/w/shop/.git", folder: "C:/w/shop", name: "shop" });
  assert.deepEqual(repoFrom("/w/a/sub\n/w/a/.git/modules/sub\n").folder, "/w/a/sub");
  assert.equal(repoFrom(""), null);
});

test("projects: per machine, this computer first, each repository once", () => {
  const places = [[null, "/w/shop"], [null, "/trees/fix"], [null, "/notes"], [null, "/w/api"], [null, "/slow"], ["vps", "/w/shop"], ["tmp", "/x"]].map(([machine, folder]) => ({ machine, folder }));
  const repos = new Map([[at(null, "/w/shop"), repo("/w/shop")], [at(null, "/trees/fix"), repo("/w/shop")], [at(null, "/notes"), null], [at(null, "/w/api"), repo("/w/api")], [at("vps", "/w/shop"), repo("/w/shop")]]);
  const core = [{ name: "vps", state: "connected" }, { name: "alpha", state: "unreachable", why: "no route" }, { name: "gone", state: "connected", temporary: true }];
  const groups = groupProjects({ places, repos, core });
  assert.deepEqual(groups.map((g) => [g.machine, g.projects.map((p) => p.folder), Boolean(g.away)]), [[null, ["/w/api", "/w/shop"], false], ["alpha", [], true], ["tmp", [], false], ["vps", ["/w/shop"], false]]);
  assert.deepEqual(groupProjects({ places: [], repos: new Map(), core: null }), [{ machine: null, away: null, projects: [] }]);
});

test("away: what a machine that can't be used says", () => {
  assert.equal(away(null, undefined), null);
  assert.equal(away("vps", { state: "connected" }), null);
  assert.equal(away("vps", undefined), null); // hc didn't answer: don't lock it
  assert.match(away("vps", { state: "unreachable", why: "no route" }), /can't be reached now: no route/);
  assert.match(away("vps", { state: "needs_login" }), /hc machine login vps/);
  assert.match(away("vps", { state: "unreachable", why: 'a different core answers there ("x")' }), /Connect beside it in the sidebar/);
});

test("firstPick: the folder's project, else the first, else Other folder…", () => {
  const groups = [{ machine: null, away: null, projects: [repo("/w/api"), repo("/w/shop")] }, { machine: "vps", away: null, projects: [] }, { machine: "off", away: "x", projects: [repo("/w/z")] }];
  const repos = new Map([[at(null, "/trees/fix"), repo("/w/shop")], [at(null, "/notes"), null]]);
  const pick = (machine, folder, settled = true) => firstPick({ groups, repos, machine, folder, settled });
  assert.deepEqual(pick(null, "/trees/fix", false), { machine: null, folder: "/w/shop" });
  assert.deepEqual(pick(null, "/notes", false), { machine: null, folder: null });
  assert.equal(pick(null, "/unread"), null);
  assert.deepEqual(pick(null, null), { machine: null, folder: "/w/api" });
  assert.equal(pick(null, null, false), null); // another first project may still come
  assert.deepEqual(pick("vps", null), { machine: "vps", folder: null });
  assert.equal(pick("off", null), null);
  assert.equal(pick("unknown", null), null);
});

test("typedPath: whole paths, ~ is that machine's home", () => {
  assert.deepEqual(typedPath(` ${ODD} `, null), { path: ODD });
  assert.deepEqual(typedPath("C:\\work", null), { path: "C:\\work" });
  assert.deepEqual([typedPath("", "/home/me/"), typedPath("~/a b", "/home/me"), typedPath("~", "/")], [{ path: "/home/me" }, { path: "/home/me/a b" }, { path: "/" }]);
  for (const [text, home] of [["shop", "/h"], ["~other/x", "/h"], ["-x", "/h"], ["~", null]]) assert.ok(typedPath(text, home).error, text);
});

test("choices: outside git only the folder itself; Claude (ACP) and installed agents", () => {
  const on = (list) => list.filter((x) => !x.off).map((x) => x.id);
  assert.deepEqual([on(whereChoices(true)), on(whereChoices(false))], [["folder", "worktree", "branch"], ["folder"]]);
  assert.match(whereChoices(false)[1].off, /no repository/);
  const agents = [{ key: "claude", name: "Claude", run: ["claude"], installed: true }, { key: "x", name: "X", run: ["x"], installed: false }];
  assert.deepEqual(on(whatChoices(agents)), ["terminal", "acp", "agent:claude"]);
  assert.equal(usable(whatChoices([]), "agent:claude").id, "terminal");
  assert.equal(usable(whereChoices(false), "branch").id, "folder");
});

test("plan: what Create does", () => {
  const go = (machine, where, what) => plan({ machine, folder: ODD, where: { id: where }, what: { id: what, ...(what === "agent:pi" ? { argv: ["pi", "--x y"] } : {}) } });
  assert.deepEqual(go(null, "folder", "terminal"), { command: "space.new", args: { folder: ODD, machine: "" } });
  assert.deepEqual(go("vps", "folder", "agent:pi"), { command: "space.new", args: { folder: ODD, machine: "vps", argv: ["pi", "--x y"] } });
  assert.deepEqual(go(null, "folder", "acp"), { acp: [ODD, null] });
  assert.deepEqual(go("vps", "folder", "acp"), { acp: [ODD, "vps"] });
  const props = (...a) => { const { overlay } = go(...a); assert.deepEqual([overlay.mod, overlay.kind], ["factory-worktree", "dialog"]); return overlay.props; };
  assert.deepEqual(props("vps", "worktree", "agent:pi"), { folder: ODD, machine: "vps", action: "new", argv: ["pi", "--x y"] });
  assert.deepEqual(props(null, "worktree", "acp"), { folder: ODD, machine: null, action: "new", acp: true });
  assert.deepEqual(props(null, "branch", "terminal"), { folder: ODD, machine: null, action: "new", existing: true });
});

test("what hc and the shared list hold: entries without what the dialog names them by are left out", () => {
  assert.deepEqual(machinesIn({ machines: [{ name: "vps", state: "connected", more: 1 }, { state: "connected" }, null] }), [{ name: "vps", state: "connected", more: 1 }]);
  assert.deepEqual([machinesIn({}), machinesIn(null)], [[], null]);
  const pi = { key: "pi", name: "Pi", run: ["pi"], installed: true };
  assert.deepEqual(agentsIn({ "": [pi, { key: "x" }], vps: "no list" }, null), [pi]);
  assert.deepEqual([agentsIn({ vps: "no list" }, "vps"), agentsIn(undefined, null)], [[], []]);
});
