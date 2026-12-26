// The New space dialog and the worktree dialog it hands over to, drawn from the exported views.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, fakeCx, resetHost, says, settle } from "../../runs/test/fakes.mjs";

const { default: NewSpace } = await import("../main.js");
const { default: Worktree } = await import("../../factory-worktree/main.js");
const { madeSpace } = await import("../acp-space.js");

const AGENTS = [{ key: "claude", name: "Claude", run: ["claude"], installed: true }, { key: "pi", name: "Pi", run: ["pi"], installed: false }];
const ISSUE = { key: "gh:a/shop#7", source: "github", provider: "github", ref: "a/shop#7", project: "a/shop", title: "Checkout fails", url: "https://example.com/7", status: "Open", category: "todo", type: null, priority: null, assignees: [], labels: ["bug"], updated: 1, body: "<b>x</b>" };
const RUN = { id: "r1", created: 5, status: "running", space: "s9", worktree: "/trees/run", issue: { key: ISSUE.key, ref: ISSUE.ref, title: ISSUE.title }, stages: [], events: [] };
const OPTIONS = { issue: { key: ISSUE.key, ref: ISSUE.ref, title: ISSUE.title }, repos: ["/w/shop"], missing: [], going: null, suggested: "bug", runbooks: [{ name: "bug", title: "Bug", description: "Fix it", stages: ["fix"] }, { name: "bad", error: "no header" }] };

/** A window: `git` maps "machine:folder" to its main checkout, null outside git; a folder it lacks doesn't exist. */
async function world(props, { noGit = false, windows = false, git = { ":/trees/fix": "/w/shop", ":/w/api": "/w/api", ":/notes": null }, spaces = [["s1", "/trees/fix"], ["s2", "/w/api"], ["s3", "/notes"]], active = "s1", machines = [], runs = [], options = OPTIONS, view = NewSpace } = {}) {
  const w = { noGit, windows, slow: null, log: [], execs: [], machines, runs, options, made: '{"space":"s5","tab":"b","terminal":"t"}', startFails: "", picks: null, shared: {}, cx: fakeCx() };
  resetHost({
    props: () => ({ overlay: "o1", ...props }),
    spaces: () => spaces.map(([id, folder, machine = null]) => ({ id, folder, machine, active: id === active, tabs: [], name: id })),
    focused: () => null, readTextFile: async (path) => (path.endsWith("issues.json") ? JSON.stringify({ generated: Date.now(), sources: [{ id: "github", name: "GitHub", count: 1 }], issues: [ISSUE] }) : null),
    run: (name, args) => { w.log.push([name, args]); }, closeOverlay: (id) => { w.log.push(["close", id]); }, openOverlay: (o) => { w.log.push(["open", o.mod, o.props]); return "o2"; },
    hc: async (args) => { w.execs.push(["hc", args]); return { code: 0, stdout: JSON.stringify({ machines: w.machines }), stderr: "" }; },
    knownAgents: async () => AGENTS, shared: (k) => w.shared[k], setShared: (k, v) => { w.shared[k] = v; }, pickFolder: async () => w.picks,
    exec: async (cmd, args, o = {}) => {
      w.execs.push([cmd, args, o]);
      const ok = (stdout) => ({ code: 0, stdout, stderr: "" }), key = `${o.on ?? ""}:${o.cwd}`;
      if (cmd === "/bin/sh") return ok("/bin/node\n");
      if (cmd === "/bin/node") {
        if (args[1] === "start" && w.startFails) return { code: 1, stdout: "", stderr: w.startFails };
        return ok(args[1] === "list" ? JSON.stringify({ runs: w.runs }) : args[1] === "options" ? JSON.stringify(w.options) : "{}");
      }
      if (cmd === "herdr-app") return ok(w.made);
      if (w.windows ? ["sh", "test", "printenv"].includes(cmd) : cmd === "powershell.exe") throw new Error("not installed");
      if (cmd === "git" && w.noGit) throw new Error("couldn't start git");
      if (cmd === "git") await w.slow;
      if (cmd === (w.windows ? "powershell.exe" : "sh")) {
        if (o.cwd && !(key in git)) throw new Error("no such folder");
        return ok(/HOME/.test(args.at(-1)) ? (w.windows ? "C:\\Users\\them" : "/home/them") : "");
      }
      if (args[0] === "rev-parse" && args.includes("--git-common-dir")) {
        if (!(key in git)) throw new Error("couldn't start git");
        if (!git[key]) return { code: 128, stdout: "", stderr: "not a git repository" };
        return ok(args.includes("--show-toplevel") ? `${o.cwd}\n${git[key]}/.git\n` : `${git[key]}/.git\n`);
      }
      if (args[0] === "rev-parse") return ok(o.cwd + "\n");
      if (args[0] === "for-each-ref") return ok("refs/heads/mine\tmine\t5\nrefs/remotes/origin/theirs\torigin/theirs\t4");
      return ok("");
    },
  });
  const v = new view(); v.init(null, w.cx); await settle();
  w.view = v;
  w.draw = () => v.render(w.cx);
  w.see = async () => { w.draw(); await settle(); return w.draw(); };
  w.click = async (id) => { const el = byId(w.draw(), id); assert.ok(el, `${id} is there`); called(el, "on_click")[0]({}, w.cx); await settle(); return w.draw(); };
  w.press = async (key, modifiers = {}) => { called(all(w.draw()).find((x) => called(x, "on_key_down")), "on_key_down")[0]({ key, modifiers }, w.cx); await settle(); return w.draw(); };
  return w;
}
const has = (el, ...texts) => { for (const x of texts) assert.ok(says(el).includes(x), `says "${x}":\n${says(el)}`); };
const lacks = (el, ...texts) => { for (const x of texts) assert.ok(!says(el).includes(x), `doesn't say "${x}"`); };
const gitOn = (w, on) => w.execs.filter(([, , o]) => o?.on === on);

test("plain: opens on the shown space's project, and Enter opens its folder", async () => {
  const w = await world({}), el = await w.see();
  has(el, "This computer", "shop", "api", "Other folder…", "New worktree…", "Claude (ACP)", "Claude"); lacks(el, "Pi", "Checkout fails");
  assert.equal(w.execs.some(([c, a]) => c === "/bin/node" && a[0].includes("issues.mjs")), false); // issues wait for their tab
  await w.press("enter");
  assert.deepEqual(w.log, [["space.new", { folder: "/w/shop", machine: "" }], ["close", "o1"]]);
});

test("plain: a new worktree and an existing branch hand over, this dialog closing first", async () => {
  for (const [where, more] of [["worktree", {}], ["branch", { existing: true }]]) {
    const w = await world({}); await w.see();
    await w.click("project--/w/api"); await w.click("where-" + where); await w.click("what-agent:claude"); await w.click("create");
    assert.deepEqual(w.log, [["close", "o1"], ["open", "factory-worktree", { folder: "/w/api", machine: null, action: "new", argv: ["claude"], ...more }]]);
  }
});

test("plain: Claude (ACP) gets a space first, then its tab there, and only then the dialog closes", async () => {
  const w = await world({}); await w.see();
  await w.click("what-acp"); await w.click("create");
  assert.deepEqual(w.execs.at(-1).slice(0, 2), ["herdr-app", ["do", "space.new", '{"folder":"/w/shop","machine":"","focus":true}']]);
  assert.deepEqual(w.log.map(([name]) => name), ["tab.new", "close"]);
  const { props, ...tab } = w.log[0][1];
  assert.deepEqual([tab, props.cwd, props.adoptTab], [{ name: "Claude (ACP)", space: "s5", mod: "acp-view" }, "/w/shop", true]);

  const bad = await world({}); await bad.see(); bad.made = '{"error":"no window"}';
  await bad.click("what-acp"); has(await bad.click("create"), "Couldn't open the space: no window");
  assert.deepEqual(bad.log, []);
  assert.throws(() => madeSpace({ code: 1, stdout: "", stderr: "x" }), /x/);
  assert.throws(() => madeSpace({ code: 0, stdout: "{}", stderr: "" }), /didn't say/);
});

test("plain: a folder outside git is only opened as it is", async () => {
  const w = await world({}, { active: "s3" }), el = await w.see();
  has(el, "/notes", "Git finds no repository");
  assert.equal(called(byId(el, "where-worktree"), "on_click"), undefined);
  await w.click("create");
  assert.deepEqual(w.log[0], ["space.new", { folder: "/notes", machine: "" }]);
});

test("plain: Other folder… on this computer asks the system", async () => {
  const w = await world({}, { git: { ":/trees/fix": "/w/shop", ":/w/api": "/w/api", ":/notes": null, ":/x/it's": "/x/it's" } }); await w.see();
  w.picks = "/x/it's"; has(await w.click("other-"), "/x/it's");
  await w.click("where-worktree"); await w.click("create");
  assert.deepEqual(w.log[1], ["open", "factory-worktree", { folder: "/x/it's", machine: null, action: "new" }]);
  const none = await world({}); await none.see(); // cancelled: nothing changes
  await none.click("other-"); await none.click("create");
  assert.equal(none.log[0][1].folder, "/w/shop");
});

test("plain: a computer without git still opens folders as they are", async () => {
  const w = await world({}, { noGit: true }); has(await w.see(), "/trees/fix", "Git finds no repository");
  await w.press("enter");
  assert.deepEqual(w.log[0], ["space.new", { folder: "/trees/fix", machine: "" }]);
});

test("the tabs don't switch while a space or a run is being made", async () => {
  const w = await world({}); await w.see();
  w.view.plain.busy = true; await w.press("tab"); await w.press("escape");
  assert.deepEqual([w.view.tab, w.log], ["plain", []]);
});

const VPS = { machines: [{ name: "vps", state: "connected" }], git: { ":/trees/fix": "/w/shop", ":/w/api": "/w/api", ":/notes": null, "vps:/home/them": null, "vps:/srv/a b": "/srv/a b" } };
test("plain: another machine's folder is typed and looked at there, without a shell", async () => {
  const w = await world({ machine: "vps" }, VPS), el = await w.see();
  has(el, "Folder on vps", "this computer only");
  await w.press("enter"); // its home folder, as the + of a machine did
  assert.deepEqual(w.log[0], ["space.new", { folder: "/home/them", machine: "vps" }]);
  assert.deepEqual(gitOn(w, "vps").map(([cmd]) => cmd), ["sh", "git"]);

  const typed = await world({ machine: "vps" }, VPS); await typed.see();
  typed.view.plain.path.set_value("/srv/a b"); await typed.click("where-worktree"); await typed.click("create");
  assert.deepEqual(typed.log, []); // looked at; the next Enter opens the worktree dialog
  await typed.press("enter");
  assert.deepEqual(typed.log[1], ["open", "factory-worktree", { folder: "/srv/a b", machine: "vps", action: "new" }]);

  const wrong = await world({ machine: "vps" }, VPS); await wrong.see();
  wrong.view.plain.path.set_value("/nope"); has(await wrong.click("create"), "There is no such folder.");
  wrong.view.plain.path.set_value("srv"); has(await wrong.click("create"), "Type the whole path");
  assert.deepEqual(wrong.log, []);
});

test("plain: a path that was typed on while it was looked at opens nothing", async () => {
  for (const where of ["folder", "worktree"]) {
    const w = await world({ machine: "vps" }, { ...VPS, git: { ...VPS.git, "vps:/srv/other": "/srv/other" } }); await w.see();
    let go; w.slow = new Promise((done) => { go = done; });
    const path = w.view.plain.path;
    path.set_value("/srv/a b"); await w.click("where-" + where); await w.click("create");
    path.set_value("/srv/other"); go(); await settle();
    assert.deepEqual(w.log, []);
    assert.equal(w.view.plain.choice().folder, null); // nor is the old result kept for the next Enter
    w.slow = null; await w.press("enter"); await w.press("enter");
    const { folder } = where === "folder" ? w.log[0][1] : w.log[1][2];
    assert.equal(folder, "/srv/other");
  }
});

test("plain: a folder chosen here while the one before is looked at", async () => {
  const w = await world({}, { git: { ":/trees/fix": "/w/shop", ":/w/api": "/w/api", ":/notes": null, ":/x/a": "/x/a", ":/x/b": null } }); await w.see();
  let go; w.slow = new Promise((done) => { go = done; });
  w.picks = "/x/a"; await w.click("other-"); w.slow = null; w.picks = "/x/b"; await w.click("other-");
  go(); await settle(); await w.click("create");
  assert.deepEqual(w.log[0], ["space.new", { folder: "/x/b", machine: "" }]);
});

test("plain: Windows without git and without Unix programs", async () => {
  const here = await world({}, { noGit: true, windows: true }); await here.see();
  here.picks = "C:\\work"; here.execs.length = 0; await here.click("other-");
  assert.deepEqual(here.execs.map(([cmd]) => cmd), ["git"]); // the system's picker chose it: nothing else to test
  await here.click("create");
  assert.deepEqual(here.log[0], ["space.new", { folder: "C:\\work", machine: "" }]);

  const git = { ...VPS.git, "vps:C:/Users/them": null, "vps:D:\\it's $(x)": null };
  const far = async () => { const w = await world({ machine: "vps" }, { ...VPS, git, noGit: true, windows: true }); await w.see(); return w; };
  const home = await far(); await home.press("enter");
  assert.deepEqual(home.log[0], ["space.new", { folder: "C:/Users/them", machine: "vps" }]);
  const typed = await far(); typed.view.plain.path.set_value("D:\\it's $(x)"); await typed.click("create");
  assert.deepEqual(typed.log[0], ["space.new", { folder: "D:\\it's $(x)", machine: "vps" }]);
  assert.ok(gitOn(typed, "vps").every(([, args]) => !args.join(" ").includes("it's"))); // only ever a folder to start in
  const gone = await far(); gone.view.plain.path.set_value("D:\\gone"); has(await gone.click("create"), "There is no such folder.");
});

test("plain: a machine that is away is grey, and Try again only asks", async () => {
  const w = await world({ machine: "vps" }, { ...VPS, machines: [{ name: "vps", state: "unreachable", why: "no route" }], spaces: [["s1", "/trees/fix"], ["s4", "/srv/a b", "vps"]] });
  let el = await w.see();
  has(el, "can't be reached now: no route", "Choose a project on a machine"); assert.equal(byId(el, "create"), null); assert.equal(byId(el, "other-vps"), null);
  assert.equal(gitOn(w, "vps").length, 0);
  w.machines = [{ name: "vps", state: "connected" }];
  el = await w.click("again-vps");
  has(el, "a b"); assert.ok(byId(el, "create"));
  assert.ok(w.execs.filter(([c]) => c === "hc").every(([, a]) => a.join(" ") === "machine ls --json"));
});

test("plain: the arrow keys choose in each list, Tab goes to the issues, Escape closes", async () => {
  const w = await world({}); await w.see();
  await w.press("up"); // api, above shop
  await w.press("right"); await w.press("down"); // New worktree…
  await w.press("right"); await w.press("down"); await w.press("down"); // past Claude (ACP): Claude
  await w.press("enter");
  assert.deepEqual(w.log[1], ["open", "factory-worktree", { folder: "/w/api", machine: null, action: "new", argv: ["claude"] }]);
  const tabs = await world({}); await tabs.see();
  has(await tabs.press("tab"), "Checkout fails", "Past runs…");
  lacks(await tabs.press("tab"), "Checkout fails");
  await tabs.press("escape");
  assert.deepEqual(tabs.log, [["close", "o1"]]);
});

test("issues: read, filter, open in the browser and start work with a runbook and a repository", async () => {
  const w = await world({ tab: "issue" }); let el = await w.see();
  has(el, "GitHub 1", "Connect…", "Refresh");
  await w.press("/"); w.view.issue.filter.set_value("nothing like it");
  has(w.draw(), "Nothing matches.");
  await w.press("escape"); assert.deepEqual([w.log, w.view.issue.filter.value()], [[], ""]);
  w.view.issue.filter.tell("blur");
  el = await w.press("j"); has(el, "Start work…", "<b>x</b>"); lacks(el, "Go to its space");
  await w.press("o"); assert.deepEqual(w.execs.at(-1).slice(0, 2), ["xdg-open", ["https://example.com/7"]]);
  el = await w.press("s"); has(el, "Fix it", "suggested", "/w/shop", "Can't be used: no header");
  await w.press("escape"); assert.equal(w.view.issue.form, null); // back to the issue
  await w.press("s"); w.startFails = "no worktree"; has(await w.press("enter"), "no worktree");
  w.startFails = ""; await w.press("enter");
  assert.deepEqual(w.execs.at(-1)[1].slice(1), ["start", "--issue", ISSUE.key, "--runbook", "bug", "--repo", "/w/shop"]);
  assert.deepEqual(w.log, [["close", "o1"]]);
});

test("issues: one with a run going offers its space first, another run second", async () => {
  const more = { runs: [RUN], options: { ...OPTIONS, going: "r1" } }, w = await world({ tab: "issue" }, more);
  await w.see(); const el = await w.press("j");
  has(el, "Run r1 is already working", "Start another…");
  await w.click("go");
  assert.deepEqual(w.log, [["space.new", { folder: "/trees/run", machine: "" }], ["close", "o1"]]);
  const open = await world({ tab: "issue" }, { ...more, spaces: [["s1", "/trees/fix"], ["s9", "/trees/run"]] });
  await open.see(); await open.press("j"); await open.press("g");
  assert.deepEqual(open.log[0], ["space.select", { id: "s9" }]);
  const again = await world({ tab: "issue" }, more); await again.see(); await again.press("j"); await again.press("s");
  has(again.draw(), "Starting makes a second one"); await again.click("start");
  assert.ok(again.execs.at(-1)[1].includes("--again"));
});

test("issues: Past runs… closes this dialog, then opens the other", async () => {
  const w = await world({ tab: "issue" }); await w.see(); await w.click("past");
  assert.deepEqual(w.log, [["close", "o1"], ["open", "runs", { part: "list" }]]);
});

test("worktree dialog: Existing branch lists branches and checks one out, with what to open", async () => {
  const w = await world({ folder: "/w/api", machine: null, action: "new", existing: true, argv: ["claude"] }, { view: Worktree });
  const el = await w.see(); has(el, "Existing branch of api", "mine", "origin/theirs"); lacks(el, "HEAD");
  await w.press("down"); w.view.baseInput.tell("submit"); await settle();
  const add = w.execs.find(([, a]) => a[0] === "worktree")[1];
  assert.deepEqual([add.slice(0, 5), add[6]], [["worktree", "add", "--track", "-b", "theirs"], "origin/theirs"]);
  assert.deepEqual(w.log, [["space.new", { folder: add[5], machine: "", tab: undefined, argv: ["claude"] }], ["close", "o1"]]);
});

test("worktree dialog: a new branch that opens with Claude (ACP)", async () => {
  const w = await world({ folder: "/w/api", machine: null, action: "new", acp: true }, { view: Worktree });
  await w.see(); w.view.input.set_value("feat/x"); w.view.input.tell("submit"); await settle();
  assert.deepEqual(w.log.map(([name, a]) => [name, a.props?.cwd]), [["tab.new", "/home/me/.herdr/worktrees/api/feat-x"], ["close", undefined]]);
});
