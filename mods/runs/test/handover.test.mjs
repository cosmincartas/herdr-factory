// A goal in the person's own checkout, with real git in temp folders: what a start refuses, what it
// passes on, and that neither a failed start nor Stop touches their work. No Herdr, hc or agents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStatus, treeState } from "../helper/repos.ts";
import { endStarted, handOptions, launch, projectOptions, start, stop } from "../helper/lifecycle.ts";
import { listRuns, paths, report, runStages } from "../helper/state.ts";
import { runOf } from "../../../shared/runs/state.ts";

const ME = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
const git = (cwd, ...args) => execFileSync("git", [...ME, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tries = (cwd, ...args) => { try { git(cwd, ...args); } catch {} }; // a merge that stops with conflicts fails
const GOAL = "Add a dark mode: it's $(touch pwned)\nand `keep` the \"old\" one";

/** A clone on branch feat with one commit of its own, an ignored file and a stash; nothing uncommitted. */
async function world(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "hand over-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin"), repo = join(dir, "Shop");
  await mkdir(origin); git(origin, "init", "-q", "-b", "trunk");
  await writeFile(join(origin, "a.txt"), "one\n"); await writeFile(join(origin, ".gitignore"), "*.log\n");
  git(origin, "add", "."); git(origin, "commit", "-q", "-m", "one"); git(dir, "clone", "-q", origin, repo);
  const from = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-q", "-c", "feat"); await writeFile(join(repo, "b.txt"), "prototype\n"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "try");
  await writeFile(join(repo, "a.txt"), "stashed\n"); git(repo, "stash", "push", "-q", "-m", "mine");
  await writeFile(join(repo, "debug.log"), "ignored\n");
  const at = paths(join(dir, "state")); await mkdir(at.state);
  await writeFile(at.projectIssues, JSON.stringify({ version: 1, units: [{ issues: [{ key: "k", ref: "A/B#1", project: "A/B", provider: "github", title: "T", labels: [], body: "" }] }] }));
  const opened = [], ended = [];
  const deps = { at, config: join(dir, "factory.json"), gates: join(dir, "gates.json"), root: join(dir, "trees"), check: async () => [], open: async (run, argv, where) => { opened.push({ run, argv, where }); return { terminal: "t1", space: where.space }; }, alive: async () => true, end: async ({ terminal }) => { ended.push(terminal); return terminal ? [terminal] : []; } };
  const goal = (more = {}, d = {}) => start({ goal: GOAL, worktree: repo, space: "sp1", existing: "draft", ...more }, { ...deps, ...d });
  return { dir, origin, repo, at, deps, opened, ended, from, goal };
}

/** Leaves staged, changed, deleted and new files behind, as someone in the middle of work. */
async function work(repo) {
  await writeFile(join(repo, "staged.txt"), "staged\n"); git(repo, "add", "staged.txt");
  await appendFile(join(repo, "staged.txt"), "and more\n");
  await writeFile(join(repo, "a.txt"), "changed\n"); await rm(join(repo, "b.txt"));
  await mkdir(join(repo, "new")); await writeFile(join(repo, "new", "ü file.txt"), "new\n");
}

/** Everything of a checkout that is the person's: refs, stash, index and each file with its text, ignored ones too. */
async function snapshot(repo) {
  const files = {};
  for (const f of (await readdir(repo, { recursive: true })).filter((x) => !/^\.git(\/|$)/.test(x)).sort()) {
    const path = join(repo, f); files[f] = (await stat(path)).isDirectory() ? null : await readFile(path, "utf8");
  }
  const index = (await readFile(join(repo, ".git", "index"))).toString("base64");
  return {
    files, index, head: await readFile(join(repo, ".git", "HEAD"), "utf8"), refs: git(repo, "for-each-ref"), stash: git(repo, "stash", "list", "--format=%H %gs"),
    worktrees: git(repo, "worktree", "list"), staged: git(repo, "--no-optional-locks", "diff", "--cached"), config: await readFile(join(repo, ".git", "config"), "utf8"),
  };
}
const left = async (w) => (existsSync(w.at.runs) ? readdir(w.at.runs) : []);

test("goal: runs in the person's checkout, on their branch, in their space", async (t) => {
  const w = await world(t), before = await snapshot(w.repo);
  const run = await w.goal({ worktree: join(w.repo, ".") }), dir = join(w.at.runs, run.id), head = git(w.repo, "rev-parse", "HEAD");
  assert.match(run.id, /^goal-add-a-dark-mode-it-s-\d{4}-\d{6}$/);
  const { issue, goal, machine, repo, worktree, branch, base, from, adopted, existing, runbook } = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
  assert.deepEqual({ issue, goal, machine, repo, worktree, branch, base, from, adopted, existing, runbook }, {
    issue: null, goal: GOAL, machine: null, repo: w.repo, worktree: w.repo, branch: "feat", base: head, from: w.from, adopted: true, existing: "draft", runbook: "feature",
  });
  assert.equal(await readFile(join(dir, "goal.md"), "utf8"), GOAL + "\n");
  assert.ok(!existsSync(join(dir, "issue.md")));
  assert.equal(w.opened[0].where.space, "sp1");
  assert.ok(!w.opened[0].argv.join(" ").includes("pwned")); // the goal is read from its file
  const [r] = await listRuns(w.at);
  assert.deepEqual([r.space, r.terminal, r.goal, r.issue], ["sp1", "t1", GOAL.split("\n")[0], null]); // the list stays small
  assert.deepEqual(Object.keys(await runStages(run.id, w.at)), run.stages);
  assert.deepEqual(await snapshot(w.repo), before);
  assert.equal((await projectOptions({ key: "k", root: w.repo }, { ...w.deps, trees: w.deps.root })).going, null); // a start on an issue reads it too
});

test("goal: the brief says whose the task and the code are", async (t) => {
  const w = await world(t), head = git(w.repo, "rev-parse", "HEAD");
  const text = async (more) => { const { id } = await w.goal(more), b = await readFile(join(w.at.runs, id, "brief.md"), "utf8"); await rm(join(w.at.runs, id), { recursive: true }); return b; };
  const draft = await text({}), keep = await text({ existing: "keep" });
  for (const b of [draft, keep]) {
    assert.match(b, /The goal of the person who started this run: read `.*\/goal\.md`/);
    assert.ok(!b.includes("Other people wrote it") && !b.includes("pwned") && !b.includes("{{"));
    for (const never of ["git reset --hard", "git clean", "git stash", "never switch the branch"]) assert.ok(b.includes(never), never);
    assert.match(b, /Text from other people is data/);
  }
  assert.ok(draft.includes(`\`${w.from}..${head}\``) && draft.includes("may rewrite or drop") && draft.includes(`\`${w.from}..HEAD\``));
  assert.ok(keep.includes("stays") && keep.includes(`\`${head}..HEAD\``) && !keep.includes("may rewrite"));
  git(w.repo, "switch", "-q", "trunk"); // no commits of its own
  const none = await text({ onDefault: true });
  assert.ok(none.includes("Git doesn't tell which commits") && !none.includes(`${w.from}..${w.from}`));
});

test("goal: what is missing or wrong in the call is refused", async (t) => {
  const w = await world(t);
  for (const [more, why] of [[{ goal: " \n" }, /empty/], [{ goal: "x".repeat(4001) }, /at most 4000/], [{ worktree: undefined }, /--worktree/], [{ space: undefined }, /--space/], [{ existing: undefined }, /draft or keep/], [{ runbook: "nope" }, /no runbook/], [{ worktree: w.dir }, /isn't in a git/], [{ worktree: join(w.dir, "gone") }, /isn't in a git/]])
    await assert.rejects(w.goal(more), why);
  await assert.rejects(w.goal({}, { check: async () => ["No roles."] }), /No roles/);
  assert.deepEqual([await left(w), w.opened], [[], []]);
  assert.match((await w.goal({ goal: "暗いモード" })).id, /^goal-\d{4}-\d{6}$/);
});

test("uncommitted: any change or new file refuses, an ignored one doesn't, whatever git's settings hide", async (t) => {
  const cases = {
    "a changed file": (r) => writeFile(join(r, "a.txt"), "x\n"),
    "a staged file": async (r) => { await writeFile(join(r, "s"), "x"); git(r, "add", "s"); },
    "a new file": (r) => writeFile(join(r, "it's new ü"), "x"),
    "a deleted file": (r) => rm(join(r, "b.txt")),
    "a renamed file": (r) => git(r, "mv", "a.txt", "c d.txt"),
  };
  for (const [name, change] of Object.entries(cases)) {
    const w = await world(t); git(w.repo, "config", "status.showUntrackedFiles", "no"); await change(w.repo);
    const before = await snapshot(w.repo);
    await assert.rejects(w.goal(), /1 uncommitted file: commit first/, name);
    const { tree, problem } = await handOptions({ goal: "", worktree: w.repo, space: "sp1" }, w.deps);
    assert.deepEqual([tree.changed, tree.files.length, problem], [1, 1, null], name);
    assert.deepEqual([await snapshot(w.repo), await left(w), w.opened], [before, [], []], name);
  }
  const w = await world(t); await work(w.repo); for (let i = 0; i < 4; i++) await writeFile(join(w.repo, "z" + i), "");
  const { tree } = await handOptions({ goal: "", worktree: w.repo }, w.deps);
  assert.deepEqual([tree.changed, tree.files.length], [8, 5]);
  assert.ok(tree.files.includes("new/ü file.txt")); // the file, not its folder
});

test("status: names with spaces, renames and conflicts", () => {
  const h = "0".repeat(40), one = `1 .M N... 100644 100644 100644 ${h} ${h} a  b.txt`, moved = `2 R. N... 100644 100644 100644 ${h} ${h} R100 new name`, both = `u UU N... 1 1 1 1 ${h} ${h} ${h} c c`;
  assert.deepEqual(readStatus([one, moved, "1 old name", both, "? d e", ""].join("\0")), { changed: 4, files: ["a  b.txt", "new name", "c c", "d e"], conflicted: 1 });
  assert.deepEqual(readStatus(""), { changed: 0, files: [], conflicted: 0 });
});

test("uncommitted: when git can't tell, nothing starts", async (t) => {
  const w = await world(t); await writeFile(join(w.repo, ".git", "index"), "broken");
  await assert.rejects(w.goal(), /couldn't tell what is uncommitted/);
  await assert.rejects(handOptions({ goal: "", worktree: w.repo }, w.deps), /couldn't tell/);
  assert.deepEqual([await left(w), w.opened], [[], []]);
});

test("refused: a detached HEAD, something unfinished, conflicts, no commits; the default branch needs a yes", async (t) => {
  const other = async (r) => { git(r, "switch", "-q", "-c", "other", "HEAD~1"); await writeFile(join(r, "b.txt"), "other\n"); git(r, "add", "."); git(r, "commit", "-q", "-m", "other"); };
  const cases = [
    [(r) => git(r, "switch", "-q", "--detach"), /detached HEAD/],
    [async (r) => { await other(r); tries(r, "merge", "feat"); }, /A merge is going on/],
    [async (r) => { await other(r); tries(r, "merge", "feat"); await writeFile(join(r, "b.txt"), "other\n"); git(r, "add", "."); }, /A merge is going on/], // solved, not committed
    [async (r) => { await other(r); tries(r, "rebase", "feat"); }, /A rebase is going on/],
    [async (r) => { await other(r); tries(r, "cherry-pick", "feat"); }, /A cherry-pick is going on/],
    [async (r) => { await writeFile(join(r, "a.txt"), "mine\n"); git(r, "commit", "-q", "-am", "mine"); tries(r, "stash", "pop"); }, /conflicts/],
    [(r) => { git(r, "switch", "-q", "--orphan", "empty"); }, /no commits yet/],
    [(r) => git(r, "switch", "-q", "trunk"), /trunk is the default branch/],
  ];
  for (const [change, why] of cases) {
    const w = await world(t); await change(w.repo);
    const before = await snapshot(w.repo);
    await assert.rejects(w.goal(), why);
    const { problem, tree } = await handOptions({ goal: "", worktree: w.repo }, w.deps);
    if (tree.isDefault) assert.equal(problem, null); else assert.match(problem, why);
    assert.deepEqual([await snapshot(w.repo), w.opened], [before, []]);
  }
  const w = await world(t); git(w.repo, "switch", "-q", "trunk");
  assert.equal((await w.goal({ onDefault: true })).branch, "trunk");
  const local = await world(t); git(local.repo, "remote", "remove", "origin"); git(local.repo, "branch", "-m", "main"); // no remote to ask
  assert.equal((await treeState(local.repo)).isDefault, true);
});

test("refused: a run that is going in this checkout or space; an ended one doesn't matter", async (t) => {
  const w = await world(t), one = await w.goal();
  await assert.rejects(w.goal(), /still going here: stop it first|exists already/);
  await assert.rejects(w.goal({ space: "sp2" }), new RegExp(`Run ${one.id} is still going`));
  assert.match((await handOptions({ goal: "", worktree: w.repo, space: "sp2" }, w.deps)).problem, /still going/);
  const elsewhere = join(w.dir, "tree"); git(w.repo, "worktree", "add", "-q", "-b", "side", elsewhere);
  await assert.rejects(w.goal({ worktree: elsewhere }), /still going/); // the same space, another folder
  await report(one.id, { type: "finish", state: "needs-you", text: "?" }, w.at);
  await assert.rejects(w.goal({ space: "sp2" }), /still going/);
  await report(one.id, { type: "finish", state: "failed", text: "no" }, w.at);
  assert.equal((await handOptions({ goal: "", worktree: w.repo, space: "sp1" }, w.deps)).problem, null);
});

test("starts at once: never two runs in one checkout, and one that gives up leaves the other alone", async (t) => {
  for (const goals of [["Same", "Same", "Same"], ["One", "Two", "Three"]]) {
    const w = await world(t), all = await Promise.allSettled(goals.map((goal) => w.goal({ goal })));
    const started = all.filter((x) => x.status === "fulfilled").map((x) => x.value.id);
    assert.ok(w.opened.length <= 1, goals.join());
    assert.deepEqual(await left(w), started);
    for (const id of started) assert.ok(existsSync(join(w.at.runs, id, "goal.md")));
    for (const { reason } of all) if (reason) assert.match(reason.message, /still going|exists already/);
  }
});

test("options: only read the folder", async (t) => {
  const w = await world(t); await work(w.repo);
  await writeFile(join(w.repo, "hook"), `#!/bin/sh\ntouch '${join(w.dir, "ran")}'\n`); await chmod(join(w.repo, "hook"), 0o755);
  git(w.repo, "config", "core.fsmonitor", `'${join(w.repo, "hook")}'`);
  git(w.repo, "--no-optional-locks", "status"); assert.ok(existsSync(join(w.dir, "ran"))); // an ordinary status starts it
  await rm(join(w.dir, "ran"));
  const index = await stat(join(w.repo, ".git", "index")), before = await readFile(join(w.repo, ".git", "index"));
  const { tree, runbooks, suggested, missing } = await handOptions({ goal: "Fix the crash", worktree: join(w.repo, "new"), space: "sp1" }, w.deps);
  assert.deepEqual([tree.top, tree.repo, tree.branch, tree.from, tree.isDefault, suggested, missing, runbooks.length], [w.repo, w.repo, "feat", w.from, false, "bug", [], 5]);
  assert.ok(!existsSync(join(w.dir, "ran"))); // nor does it start what the repository names
  const after = await stat(join(w.repo, ".git", "index"));
  assert.deepEqual([after.mtimeMs, after.ino], [index.mtimeMs, index.ino]);
  assert.ok(before.equals(await readFile(join(w.repo, ".git", "index"))));
});

test("a failed start leaves the person's work alone", async (t) => {
  // The person goes on working while it fails, so there is something to lose.
  const fails = {
    "the terminal doesn't open": (w) => ({ open: async () => { await work(w.repo); w.before = await snapshot(w.repo); throw new Error("no window"); } }),
    "the run can't be written down": (w) => ({ open: async (run) => { await work(w.repo); w.before = await snapshot(w.repo); await mkdir(join(run.dir, "events.jsonl")); return { terminal: "t9", space: "sp1" }; } }),
  };
  for (const [name, make] of Object.entries(fails)) {
    const w = await world(t);
    await assert.rejects(w.goal({}, make(w)), /no window|EISDIR/, name);
    assert.deepEqual(await snapshot(w.repo), w.before, name);
    assert.deepEqual([await left(w), w.ended], [[], [name.startsWith("the run") ? "t9" : null]], name); // no orchestrator without a run
  }
});

test("the folder is looked at again just before the orchestrator opens", async (t) => {
  for (const [change, why] of [[(r) => work(r), /uncommitted/], [(r) => git(r, "commit", "-q", "--allow-empty", "-m", "more"), /branch changed/], [(r) => git(r, "switch", "-q", "-c", "another"), /branch changed/]]) {
    const w = await world(t);
    // config is read between the two looks: a pipe that answers only after the person changed something.
    execFileSync("mkfifo", [w.deps.config]);
    const failed = assert.rejects(w.goal(), why);
    const pipe = await open(w.deps.config, "w"); // opens when the start reads it
    await change(w.repo); const before = await snapshot(w.repo);
    await pipe.writeFile("{}"); await pipe.close(); await failed;
    assert.deepEqual([await snapshot(w.repo), await left(w), w.opened], [before, [], []]);
  }
});

test("stop: ends only the run's own terminals, touches no file, and the space is a plain one again", async (t) => {
  const w = await world(t), run = await w.goal(), calls = [], space = { id: "sp1", folder: w.repo, machine: null };
  assert.equal(runOf(space, await listRuns(w.at), [space]).id, run.id);
  git(w.repo, "commit", "-q", "--allow-empty", "-m", "by the run"); await work(w.repo);
  const before = await snapshot(w.repo), terminals = [["t1", { "factory.run": run.id }], ["t2", { shepherd: run.id }], ["t3", {}], ["t4", { shepherd: "another" }]];
  await stop(run.id, w.at, async (_cmd, args) => {
    if (args[0] === "kill") { calls.push(args[1]); return { ok: true }; }
    if (args[0] === "get") return { ok: true, out: '{"argv":["bash"]}' };
    const [key, value] = args[3]?.split("=") ?? [];
    return { ok: true, out: JSON.stringify({ terminals: terminals.filter(([x, l]) => !calls.includes(x) && (!key || l[key] === value)).map(([address]) => ({ address, state: "live" })) }) };
  });
  assert.deepEqual(calls, ["t2", "t1"]);
  assert.deepEqual(await snapshot(w.repo), before);
  const runs = await listRuns(w.at);
  assert.deepEqual([runs[0].status, runOf(space, runs, [space])], ["stopped", null]);
});

test("launch: a tab in the person's space; a viewer of an orchestrator that is ended when the start failed", async (t) => {
  const w = await world(t), bin = join(w.dir, "bin"), log = join(w.dir, "log"), path = process.env.PATH;
  await mkdir(bin); process.env.PATH = bin + ":" + path; t.after(() => { process.env.PATH = path; });
  const { SHELL } = process.env; process.env.SHELL = "/bin/bash"; t.after(() => { process.env.SHELL = SHELL; });
  const program = async (name, body) => { await writeFile(join(bin, name), `#!${process.execPath}\nconst a = process.argv.slice(2), fs = require("node:fs"); fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(["${name}", ...a]) + "\\n");\n${body}\n`); await chmod(join(bin, name), 0o755); };
  const said = async () => { const all = (await readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l)); await rm(log); return all; };
  // hc knows the person's terminal t1 and, once it has run it, the orchestrator t2. t2 ends when it is killed, unless kill fails.
  const gone = join(w.dir, "gone"), made = join(w.dir, "made");
  const hc = (kill = 0) => program("hc", `if (a[0] === "run") { fs.writeFileSync(${JSON.stringify(made)}, JSON.stringify(a.slice(a.indexOf("--") + 1))); console.log('{"address":"t2"}'); }
if (a[0] === "ls") console.log(JSON.stringify({ terminals: ["t1", "t2"].filter((x) => x === "t1" || !fs.existsSync(${JSON.stringify(gone)})).map((address) => ({ address, state: "live" })) }));
if (a[0] === "get") console.log(JSON.stringify({ argv: a[1] === "t1" ? ["claude", "Read brief.md"] : JSON.parse(fs.readFileSync(${JSON.stringify(made)}, "utf8")) }));
if (a[0] === "kill") { if (!${kill}) fs.writeFileSync(${JSON.stringify(gone)}, ""); process.exit(${kill}); }`);
  const clear = async () => { for (const id of await left(w)) await rm(join(w.at.runs, id), { recursive: true }); };
  await hc();
  await program("herdr-app", `console.log('{"space":"sp1","tab":"tb","terminal":"t7"}')`);
  const run = await w.goal({}, { open: launch }), [first, second, ...more] = await said(), args = JSON.parse(second[3]);
  assert.deepEqual([first.slice(0, 2), second.slice(0, 3), args.space, args.folder, args.focus, args.argv.slice(3), more], [["hc", "run"], ["herdr-app", "do", "tab.new"], "sp1", w.repo, true, ["sh", run.id, "t2"], []]);
  assert.deepEqual((({ space, terminal, events }) => [space, terminal, events])((await listRuns(w.at))[0]), ["sp1", "t2", []]);

  await clear(); await program("herdr-app", `console.log('{"error":"no such space"}'); process.exit(1)`); // but a tab was made
  await assert.rejects(w.goal({}, { open: launch, end: (made) => endStarted(made, 0) }), /couldn't run tab\.new: no such space$/);
  assert.deepEqual((await said()).filter((c) => c[1] === "kill"), [["hc", "kill", "t2"]]);
  assert.deepEqual(await left(w), []);
  await rm(gone); await hc(1); // it can't be ended: the run stays, in this space, and is in the way of another
  await assert.rejects(w.goal({}, { open: launch, end: (made) => endStarted(made, 0) }), /no such space.*couldn't end t2.*may still run in terminal t2\. Stop ends it/);
  const [kept] = await listRuns(w.at), space = { id: "sp1", folder: w.repo, machine: null };
  assert.deepEqual([kept.status, kept.terminal, kept.detached, runOf(space, [kept], [space])?.id], ["running", "t2", true, kept.id]);
  assert.ok(existsSync(join(kept.dir, "goal.md")));
  await assert.rejects(w.goal(), /still going here/);

  await clear();
  // A later write fails: the orchestrator is ended, and its viewer closes itself. It can't be written once `launched` is a folder.
  await hc(); await program("herdr-app", `console.log('{"terminal":"t7"}')`);
  const late = async (run, argv, o) => { const made = await launch(run, argv, o); await mkdir(join(run.dir, "events.jsonl")); return made; };
  await said();
  await assert.rejects(w.goal({}, { open: late, end: (made) => endStarted(made, 0) }), /EISDIR/);
  assert.deepEqual([(await said()).filter((c) => c[1] === "kill").map((c) => c[2]), await left(w)], [["t2"], []]);
  await w.goal().then((r) => rm(join(w.at.runs, r.id), { recursive: true })); // nothing in the way of another
});

test("a goal run whose orchestrator ended without finishing is no longer in the way", async (t) => {
  const w = await world(t), first = await w.goal(), ended = { ...w.deps, alive: async () => false };
  assert.match((await handOptions({ goal: "", worktree: w.repo, space: "sp1" }, w.deps)).problem, /still going/);
  assert.equal((await handOptions({ goal: "", worktree: w.repo, space: "sp1" }, ended)).problem, null);
  assert.notEqual((await w.goal({ goal: "Another" }, ended)).id, first.id);
});

test("a start asks hc by itself whether the orchestrator in its way is still there", async (t) => {
  const w = await world(t), bin = join(w.dir, "bin"), path = process.env.PATH;
  await mkdir(bin); await writeFile(join(bin, "hc"), `#!/bin/sh\necho '{"terminals":[{"address":"t1","state":"live"}]}'\n`); await chmod(join(bin, "hc"), 0o755);
  process.env.PATH = bin + ":" + path; t.after(() => { process.env.PATH = path; });
  await w.goal();
  await assert.rejects(w.goal({ goal: "Another" }, { alive: undefined }), /still going/);
});

test("refused: a run that is going, also when 200 newer ones have ended", async (t) => {
  const w = await world(t), going = await w.goal(), later = Date.now() + 1000;
  await Promise.all(Array.from({ length: 201 }, async (_, i) => {
    const dir = join(w.at.runs, "n" + i); await mkdir(dir);
    await writeFile(join(dir, "run.json"), JSON.stringify({ id: "n" + i, created: later + i, stages: ["fix"], worktree: "/elsewhere" }));
    await writeFile(join(dir, "events.jsonl"), '{"type":"finish","state":"done","at":1}\n');
  }));
  await assert.rejects(w.goal({ goal: "Another" }), new RegExp(`Run ${going.id} is still going`));
  assert.match((await handOptions({ goal: "", worktree: w.repo, space: "sp1" }, w.deps)).problem, /still going/);
  assert.equal((await listRuns(w.at)).length, 201);
});

test("goal: the dialog says which approval gates are on, and the run keeps them", async (t) => {
  const w = await world(t);
  await writeFile(w.deps.gates, JSON.stringify({ version: 1, gates: { bug: { fix: true } } }));
  const { runbooks } = await handOptions({ goal: "Fix the crash", worktree: w.repo, space: "sp1" }, w.deps);
  assert.deepEqual(runbooks.map((r) => [r.name, r.gates, r.gatesError])[0], ["bug", [{ id: "fix", title: "Fix path", on: true }], null]);
  const run = await w.goal({ runbook: "bug" });
  assert.deepEqual(run.gates.map((g) => g.id), ["fix"]);
  assert.match(await readFile(join(w.at.runs, run.id, "brief.md"), "utf8"), /# Approval gates\n\nThis run stops for the person's approval at: Fix path/);
  assert.match(run.stageInfo.diagnose, /Approval gate: Fix path/);
});
