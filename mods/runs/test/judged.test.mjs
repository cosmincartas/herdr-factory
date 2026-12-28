// node --test mods/runs/test/judged.test.mjs   A run with a flow, through report, gate and the run's own progress
// script. Real git and processes in temp folders; no Herdr, hc or agents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { append } from "../helper/log.mjs";
import { parseRunbook } from "../helper/runbooks.mjs";
import { answer, gate, listRuns, paths, report, stageWords, start, stop } from "../helper/runs.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const STAGES = ["prepare", "scope", "design", "build", "review", "verify", "deliver"];
const HEADER = `needs: review < build, verify < build, deliver < review + verify
optional: design
retry: build 1
evidence: scope criteria.md, build commit, review reviewer after commit, verify tester after build + check, deliver report.md + clean + current review + current verify`;
const FLOW = parseRunbook(`---\nname: x\nstages: ${STAGES.join(", ")}\n${HEADER}\n---\n${STAGES.map((s) => `## ${s}\n`).join("\n")}`).flow;
const ISSUE = { key: "gh:Acme/Shop#7", ref: "Acme/Shop#7", title: "Checkout fails", url: "https://github.com/Acme/Shop/issues/7", status: "Open", type: null, priority: null, labels: [], body: "x" };

async function world(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "judged-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin"), repo = join(dir, "work", "Shop");
  await mkdir(origin); git(origin, "init", "-q", "-b", "trunk"); git(origin, "commit", "-q", "--allow-empty", "-m", "one");
  await mkdir(join(dir, "work")); git(dir, "clone", "-q", origin, repo);
  const at = paths(join(dir, "state")); await mkdir(at.state);
  await writeFile(at.projectIssues, JSON.stringify({ version: 1, units: [{ id: "u", issues: [ISSUE] }] }));
  const deps = { at, config: join(dir, "factory.json"), gates: join(dir, "gates.json"), trees: join(dir, "trees"), check: async () => [], open: async () => ({ terminal: "t1", space: "sp1" }), alive: async () => true, end: async () => [] };
  return { dir, repo, at, deps };
}

/** A run with the flow above, as if its runbook declared it, and what a test does with one. */
async function flowing(t, { gates, handedOver } = {}) {
  const w = await world(t);
  if (gates) await writeFile(w.deps.gates, JSON.stringify({ version: 1, gates: { feature: gates } }));
  const run = await start(handedOver ? { goal: "Fix it", runbook: "feature", worktree: w.repo, space: "sp", existing: "keep", onDefault: true }
    : { key: ISSUE.key, runbook: "feature", root: w.repo }, w.deps);
  const dir = join(w.at.runs, run.id), made = join(dir, "run.json");
  await writeFile(made, JSON.stringify({ ...JSON.parse(await readFile(made, "utf8")), flow: FLOW }));
  const { id, worktree } = run;
  const log = () => readFile(join(dir, "events.jsonl"), "utf8").catch(() => "");
  const events = async () => (await log()).trimEnd().split("\n").map((l) => JSON.parse(l));
  const progress = (...args) => execFileSync(join(dir, "progress"), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  /** The command fails with `re`, and writes nothing. */
  const refused = async (re, ...args) => {
    const before = await log();
    assert.throws(() => progress(...args), (e) => { assert.match(e.stderr, re); return true; });
    assert.equal(await log(), before);
  };
  const stage = (name, state = "done", ...more) => progress("stage", name, state, "ok", ...more);
  const file = (name, text = "x\n") => writeFile(join(dir, name), text);
  /** An agent's result, written `after` seconds from now: after every commit and report of the test. */
  const result = async (agent, text = "Fine.\n", after = 60) => {
    await mkdir(join(dir, "agents", agent), { recursive: true });
    const path = join(dir, "agents", agent, "result.md"), when = new Date(Date.now() + after * 1000);
    await writeFile(path, text); await utimes(path, when, when);
    return `agents/${agent}/result.md`;
  };
  let commits = 0;
  const commit = async () => { await writeFile(join(worktree, `f${++commits}`), "x\n"); git(worktree, "add", "."); git(worktree, "commit", "-q", "-m", "f"); return git(worktree, "rev-parse", "HEAD"); };
  /** What the check script will write. */
  const passed = () => append(dir, { type: "check", command: ["npm", "test"], code: 0, commit: git(worktree, "rev-parse", "HEAD"), output: "checks/check-1.log" });
  const listed = async () => (await listRuns(w.at))[0];
  const states = async () => Object.fromEntries((await listed()).stages.map((s) => [s.id, s.state]));
  const ask = (...options) => /Question (q\w+) recorded/.exec(progress("finish", "needs-you", "Go on?", ...options))[1];
  const built = async () => { stage("prepare"); await file("criteria.md"); stage("scope"); progress("stage", "design", "skipped"); await commit(); stage("build"); };
  const reviewed = async () => stage("review", "done", "--result", await result("reviewer-1"));
  const verified = async () => { await passed(); stage("verify", "done", "--result", await result("tester-1")); };
  return { ...w, id, dir, worktree, log, events, progress, refused, stage, file, result, commit, passed, listed, states, ask, built, reviewed, verified };
}

test("order: no stage before what it needs; review and verify side by side; finish done needs them all", async (t) => {
  const w = await flowing(t);
  await w.refused(/^deliver needs review and verify: both are waiting\. Next: prepare working\n$/, "stage", "deliver", "done", "x");
  await w.built();
  assert.equal(w.progress("stage", "review", "working"), "review working. Open now: review, verify.\n");
  w.stage("verify", "working");
  await w.refused(/deliver needs review and verify/, "stage", "deliver", "working");
  await w.refused(/finish done needs every stage done or skipped: review is working, verify is working, deliver is waiting/, "finish", "done");
  await w.reviewed();
  await w.refused(/deliver needs verify: it is working/, "stage", "deliver", "done", "x");
  await w.verified();
  await w.file("report.md", "Done.\n");
  assert.match(w.stage("deliver"), /^deliver done at [0-9a-f]{7} \(1 commit since the base\)\. Every stage is done or skipped: finish done\.\n$/);
  assert.equal(w.progress("finish", "done", "All", "of", "it"), "The run is finished.\n");
  assert.deepEqual([(await w.listed()).status, (await w.listed()).text], ["done", "All of it"]);
});

test("reopen: after a failed verify, build starts again and what builds on it waits", async (t) => {
  const w = await flowing(t);
  await w.built(); await w.reviewed();
  w.stage("verify", "failed");
  w.stage("build", "working");
  assert.deepEqual(await w.states(), { prepare: "done", scope: "done", design: "skipped", build: "working", review: "waiting", verify: "waiting", deliver: "waiting" });
  await w.commit(); w.stage("build");
  await w.refused(/deliver needs review and verify: both are waiting/, "stage", "deliver", "done", "x");
});

test("evidence: results that don't count, a commit after the review, and what an accepted done records", async (t) => {
  const w = await flowing(t);
  await w.built();
  await w.refused(/^review needs a reviewer's result written after the last commit [0-9a-f]{7} \(\d\d:\d\d:\d\d\): none is named\. Next: review done --result agents\/<name>\/<file>/, "stage", "review", "done", "x");
  await w.file("notes.md");
  for (const [given, why] of [[await w.result("scout-1"), /is a scout's/], [await w.result("reviewer-2", " \n"), /is empty/], [await w.result("reviewer-3", "Fine.\n", -3600), /is from/], ["notes.md", /isn't a file under agents/]]) {
    await w.refused(why, "stage", "review", "done", "x", "--result", given);
  }
  await w.reviewed(); await w.verified();
  const before = git(w.worktree, "rev-parse", "HEAD"), head = await w.commit(), [was, now] = [before.slice(0, 7), head.slice(0, 7)];
  await w.file("report.md");
  await w.refused(new RegExp(`review was for ${was}, the last commit is ${now}; verify was for ${was}.*Next: review working, verify working`), "stage", "deliver", "done", "x");
  assert.deepEqual([(await w.states()).review, (await w.states()).verify], ["done", "done"]);
  const done = (await w.events()).filter((e) => e.type === "stage" && e.state === "done");
  assert.deepEqual(done.map((e) => [e.stage, e.commit.length, e.evidence.map((x) => x.kind)]), [["prepare", 40, []], ["scope", 40, ["file"]], ["build", 40, ["commit"]], ["review", 40, ["result"]], ["verify", 40, ["result", "check"]]]);
  assert.deepEqual([done[3].commit, done[3].evidence[0].role, done[3].evidence[0].file, done[3].results], [before, "reviewer", "agents/reviewer-1/result.md", undefined]);
  const listed = await w.listed();
  assert.ok(!("flow" in listed) && listed.events.every((e) => !("evidence" in e)));
  assert.equal(listed.events.find((e) => e.type === "check").command, "npm test");
});

test("retry and exception: one more return on a recorded answer, once; report.md has to name it", async (t) => {
  const w = await flowing(t);
  await w.built();
  w.stage("build", "working"); w.stage("build");
  await w.refused(/^build can't start again: it went back 1 time, and this runbook allows 1\. Next: finish needs-you/, "stage", "build", "working");
  const q = w.ask();
  await w.refused(new RegExp(`^No stage moves while question ${q} has no answer\\. Next: wait for the person, then question-answer`), "stage", "build", "working", "--exception", q);
  assert.equal(w.progress("question-answer", "Yes,", "once"), `Answer to question ${q} recorded. A rejected move can name it: --exception ${q}.\n`);
  assert.equal(w.progress("question-answer", "No"), `Question ${q} has an answer already: "Yes, once". A rejected move can name it: --exception ${q}.\n`);
  assert.match(w.progress("stage", "build", "working", `--exception=${q}`), new RegExp(`^build working, as an exception on answer ${q} \\("Yes, once"\\)\\. Name ${q} in report\\.md: deliver needs it\\. Open now: build\\.`));
  w.stage("build");
  await w.refused(new RegExp(`The exception ${q} doesn't count: its answer was used for build already`), "stage", "build", "working", "--exception", q);
  const e = (await w.listed()).events.find((x) => x.exception);
  assert.deepEqual([e.exception, e.answer], [q, "Yes, once"]);
  await w.reviewed(); await w.verified();
  await w.file("report.md", "Done.\n");
  await w.refused(new RegExp(`deliver needs report\\.md to name the exception ${q}`), "stage", "deliver", "done", "x");
  await w.file("report.md", `Done, with exception ${q}.\n`);
  w.stage("deliver");
});

test("question: a button answer opens the run again; failed doesn't drop an unanswered one", async (t) => {
  const w = await flowing(t);
  w.stage("prepare", "working");
  const said = w.progress("finish", "needs-you", "Which?", "--option", "A");
  const q = /Question (q\w+) recorded/.exec(said)[1];
  assert.equal(said, `Question ${q} recorded. A button answer arrives as "Answer to question ${q}…". If the person answers here, record it before you go on: question-answer '<their words>'.\n`);
  await w.refused(/No stage moves while question/, "stage", "prepare", "done", "x");
  await w.refused(/The run can't finish done while question/, "finish", "done");
  const hc = async (cmd, args) => ({ ok: true, code: 0, out: args[0] === "ls" ? JSON.stringify({ terminals: [{ address: "t1", state: "live", status: "idle" }] }) : "" });
  await answer(w.id, { asked: parseInt(q.slice(1), 36), option: 0 }, w.at, hc);
  assert.equal((await w.events()).at(-1).via, "button");
  assert.equal((await w.listed()).answered.via, "button");
  w.stage("prepare");
  w.ask();
  w.progress("finish", "failed", "stuck");
  await w.refused(/No stage moves while question/, "stage", "scope", "working");
  w.progress("question-answer", "go on");
  w.stage("scope", "working");
  await w.refused(/No question is open/, "question-answer", "again");
});

test("question-answer: nothing open, an open review, and a button answer on its way", async (t) => {
  const w = await flowing(t, { gates: { specs: true } });
  await w.refused(/No question is open/, "question-answer", "yes");
  await w.refused(/the answer is empty/, "question-answer", " ");
  w.stage("prepare"); await w.file("criteria.md");
  w.progress("gate", "specs");
  await w.refused(/specs-1 waits for approval: record its answer with gate-answer/, "question-answer", "yes");
  w.progress("gate-answer", "specs", "approved");
  const q = w.ask();
  await w.file(`answer-${q}.json`, JSON.stringify({ option: 0, text: "A", at: Date.now(), via: "button" }));
  await w.refused(new RegExp(`An answer from Herdr to question ${q} is being sent`), "question-answer", "no");
  // What the person chose, but that may not have arrived, gives way to what they say in the terminal.
  await append(w.dir, { type: "answer", asked: parseInt(q.slice(1), 36), option: 0, text: "A", delivered: false, via: "button" });
  w.progress("question-answer", "B");
  assert.deepEqual([(await w.listed()).answered.text, (await w.listed()).answered.via], ["B", "terminal"]);
});

test("a button answer that is typed but not recorded yet is waited for, not refused", async (t) => {
  const w = await flowing(t);
  const q = w.ask(), asked = parseInt(q.slice(1), 36);
  await w.file(`answer-${q}.json`, JSON.stringify({ option: 0, text: "A", at: Date.now(), via: "button" }));
  const move = () => report(w.id, { type: "stage", stage: "prepare", state: "working" }, w.at);
  await assert.rejects(move(), new RegExp(`An answer from Herdr to ${q} is on its way but isn't recorded yet: run this again`));
  setTimeout(() => append(w.dir, { type: "answer", asked, option: 0, text: "A", delivered: true, via: "button" }), 300);
  assert.equal((await move()).reply, "prepare working. Open now: prepare.");
});

test("gates: nothing past an approval that is missing, and a gated stage is not skipped", async (t) => {
  const w = await flowing(t, { gates: { specs: true, plan: true } });
  await w.file("criteria.md");
  await assert.rejects(gate(w.id, "specs", "", w.at), /gate specs needs prepare: it is waiting/);
  assert.ok(!(await w.log()).includes('"gate"'));
  w.stage("prepare");
  await w.refused(/scope needs the approval of Specs: it hasn't been reported\. Next: gate specs/, "stage", "scope", "done", "x");
  w.progress("gate", "specs");
  for (const s of ["design", "build"]) await w.refused(/No stage moves while specs-1 waits for approval/, "stage", s, "working");
  w.progress("gate-answer", "specs", "comment", "shorter");
  for (const s of ["design", "build"]) await w.refused(new RegExp(`${s} needs`), "stage", s, "working");
  await w.refused(/scope needs the approval of Specs: specs-1 has a comment\. Next: scope working, then gate specs/, "stage", "scope", "done", "x");
  w.progress("gate", "specs"); w.progress("gate-answer", "specs", "approved"); w.stage("scope");
  await w.refused(/design can't be skipped: it has the approval gate/, "stage", "design", "skipped");
  const q = w.ask(); w.progress("question-answer", "skip it");
  await w.refused(/design can't be skipped: it has the approval gate/, "stage", "design", "skipped", "x", "--exception", q);
  await w.refused(/build needs design: it is waiting/, "stage", "build", "working");
  await w.file("plan.md"); w.progress("gate", "plan"); w.progress("gate-answer", "plan", "approved"); w.stage("design"); w.stage("build", "working");
  w.progress("gate", "specs");
  assert.deepEqual(await w.states(), { prepare: "done", scope: "working", design: "waiting", build: "waiting", review: "waiting", verify: "waiting", deliver: "waiting" });
});

test("a leftover lock holds back moves, and nothing that gets a run out", async (t) => {
  const w = await flowing(t);
  const lock = join(w.dir, "events.lock");
  await writeFile(lock, "");
  await w.refused(/The run's log is locked: try again.*delete .*events\.lock/, "stage", "prepare", "working");
  w.progress("note", "still here");
  w.ask();
  w.progress("question-answer", "stop");
  w.progress("finish", "failed", "locked");
  const hc = async () => ({ ok: true, code: 0, out: JSON.stringify({ terminals: [] }) });
  await stop(w.id, w.at, hc, 0);
  assert.deepEqual((await w.events()).slice(-5).map((e) => e.type), ["note", "finish", "answer", "finish", "stop"]);
});

test("two reports at once that can't both be right: exactly one is accepted", async (t) => {
  const w = await flowing(t), lock = join(w.dir, "events.lock");
  const one = () => promisify(execFile)(join(w.dir, "progress"), ["stage", "prepare", "done", "x"]).then(() => "ok", (e) => e.stderr);
  const lines = async () => (await w.log()).split("\n").filter((l) => l.includes('"stage"')).length;
  const only = (out) => out.map((x) => (x === "ok" ? x : /prepare is done already/.test(x) ? "refused" : x)).sort();
  await writeFile(lock, ""); // both have read what they are judged by and wait here
  const both = [one(), one()];
  await new Promise((go) => setTimeout(go, 600));
  await rm(lock);
  assert.deepEqual([only(await Promise.all(both)), await lines()], [["ok", "refused"], 1]);
  for (let round = 0; round < 5; round++) {
    await writeFile(join(w.dir, "events.jsonl"), "");
    assert.deepEqual([only(await Promise.all(Array.from({ length: 8 }, one))), await lines()], [["ok", ...Array(7).fill("refused")], 1]);
  }
});

test("a handed-over space: uncommitted files don't block, and are named", async (t) => {
  const w = await flowing(t, { handedOver: true });
  await w.built(); await w.reviewed(); await w.verified();
  await writeFile(join(w.worktree, "theirs.txt"), "x\n");
  await w.file("report.md");
  assert.match(w.stage("deliver"), /Uncommitted in this handed-over space, left as it is: theirs\.txt\./);
  const clean = (await w.events()).at(-1).evidence.find((x) => x.kind === "clean");
  assert.deepEqual([clean.changed, clean.files], [1, ["theirs.txt"]]);
});

test("a run without a flow: every word is text, any order, and it prints what it did", async (t) => {
  const w = await world(t), { id } = await start({ key: ISSUE.key, runbook: "feature", root: w.repo }, w.deps), dir = join(w.at.runs, id);
  const progress = (...args) => execFileSync(join(dir, "progress"), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(progress("stage", "deliver", "done", "--result", "x"), "");
  assert.equal((await listRuns(w.at))[0].stages.at(-1).text, "--result x");
  assert.match(progress("finish", "needs-you", "Q?", "--option", "A"), /^Question q\w+ recorded\. A button answer arrives as "Answer to question q\w+…"\.\n$/);
  assert.equal(progress("finish", "needs-you", "Q?"), "");
  assert.equal(progress("finish", "done"), "");
});

test("start: run.json keeps the flow of the runbook as it was", async (t) => {
  const w = await world(t), copy = join(w.dir, "copy");
  await cp(new URL("../helper", import.meta.url), join(copy, "mods/runs/helper"), { recursive: true });
  await cp(new URL("../../../runbooks", import.meta.url), join(copy, "runbooks"), { recursive: true });
  const book = join(copy, "runbooks/feature.md");
  const text = (await readFile(book, "utf8")).replace(/^(needs|optional|retry|evidence):.*\n/gm, "");
  await writeFile(book, text.replace(/^stages:.*\n/m, (stages) => stages + HEADER + "\n"));
  const theirs = await import(pathToFileURL(join(copy, "mods/runs/helper/runs.mjs")));
  const { id } = await theirs.start({ key: ISSUE.key, runbook: "feature", root: w.repo }, w.deps);
  await writeFile(book, text);
  assert.deepEqual(JSON.parse(await readFile(join(w.at.runs, id, "run.json"), "utf8")).flow, FLOW);
  await assert.rejects(theirs.report(id, { type: "stage", stage: "deliver", state: "done", text: "x" }, w.at), /deliver needs/);
});

test("stageWords: --result and --exception are taken out of the words", () => {
  assert.deepEqual(stageWords(["all", "good", "--result", "agents/a/x", "--result=agents/b/y", "--exception", "q1"]), { text: "all good", results: ["agents/a/x", "agents/b/y"], exception: "q1" });
  assert.deepEqual(stageWords(["a", "--", "--result", "b"]), { text: "a --result b", results: [], exception: undefined });
  assert.throws(() => stageWords(["--result"]), /--result needs a file/);
  assert.throws(() => stageWords(["--exception="]), /--exception needs a question id/);
  assert.throws(() => stageWords(["--exception", "a", "--exception", "b"]), /one --exception/);
});
