// node --test mods/runs/test/judged.test.mjs   A run with a flow, through report, gate and the run's own progress
// script. Real git and processes in temp folders; no Herdr, hc or agents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { append } from "../helper/log.ts";
import { loadRunbooks } from "../helper/runbooks.ts";
import { answer, questionAnswer } from "../helper/answers.ts";
import { gate } from "../helper/reviews.ts";
import { listRuns, report, runStages } from "../helper/state.ts";
import { start, stop } from "../helper/lifecycle.ts";
import { stageWords } from "../helper/runs.ts";
import { ISSUE, flowing, git, world } from "./flowing.mjs";

const STAGES = ["prepare", "scope", "design", "build", "review", "verify", "deliver"];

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
  // As a run by a runbook without one, or one from before there were flows.
  const { flow, ...made } = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
  await writeFile(join(dir, "run.json"), JSON.stringify(made));
  const progress = (...args) => execFileSync(join(dir, "progress"), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const all = progress("instructions");
  assert.deepEqual([...all.matchAll(/^## (.+)$/gm)].map((m) => m[1]), STAGES);
  assert.equal(progress("stage", "deliver", "done", "--result", "x"), "");
  assert.equal((await listRuns(w.at))[0].stages.at(-1).text, "--result x");
  assert.match(progress("finish", "needs-you", "Q?", "--option", "A"), /^Question q\w+ recorded\. A button answer arrives as "Answer to question q\w+…"\.\n$/);
  assert.equal(progress("finish", "needs-you", "Q?"), "");
  assert.equal(progress("finish", "done"), "");
});

test("start: run.json keeps the flow of the runbook as it was", async (t) => {
  const w = await world(t), copy = join(w.dir, "copy");
  await cp(new URL("../helper", import.meta.url), join(copy, "mods/runs/helper"), { recursive: true });
  for (const part of ["mods/runs/brief", "skills/runbooks"]) await cp(new URL(`../../../${part}`, import.meta.url), join(copy, part), { recursive: true });
  const theirs = Object.assign({}, ...await Promise.all(["lifecycle", "state"].map((name) => import(pathToFileURL(join(copy, `mods/runs/helper/${name}.ts`))))));
  const { id } = await theirs.start({ key: ISSUE.key, runbook: "feature", root: w.repo }, w.deps), book = join(copy, "skills/runbooks/feature.md");
  await writeFile(book, (await readFile(book, "utf8")).replace(/^(needs|optional|retry|evidence):.*\n/gm, ""));
  const feature = (await loadRunbooks()).find((r) => r.name === "feature");
  assert.deepEqual(JSON.parse(await readFile(join(w.at.runs, id, "run.json"), "utf8")).flow, feature.flow);
  await assert.rejects(theirs.report(id, { type: "stage", stage: "deliver", state: "done", text: "x" }, w.at), /deliver needs/);
});

const headings = (out) => [...out.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

test("next stages: a report prints the text of what it unlocks, also again after a return", async (t) => {
  const w = await flowing(t, { gates: { specs: true } }), texts = await runStages(w.id, w.at);
  // The Run tab has every stage's text from the start.
  assert.deepEqual(Object.keys(texts), STAGES);
  assert.ok(Object.values(texts).every(Boolean));
  const says = (...args) => headings(w.progress("stage", ...args));
  assert.deepEqual(says("prepare", "working", "x"), []);
  const out = w.stage("prepare");
  assert.equal(out.slice(out.indexOf("\n") + 1), `\n## scope\n\n${texts.scope}\n`);
  assert.ok(texts.scope.includes("**Approval gate: Specs.**"));
  await w.file("criteria.md");
  assert.equal(w.progress("gate", "specs").includes("##"), false);
  w.progress("gate-answer", "specs", "approved");
  assert.deepEqual(says("scope", "done", "ok"), ["design"]);
  assert.deepEqual(says("design", "skipped"), ["build"]);
  assert.deepEqual(says("build", "working", "x"), []);
  assert.deepEqual(says("build", "working", "still"), []);
  assert.deepEqual(says("build", "failed", "x"), []); // it was open already
  await w.commit();
  assert.deepEqual(says("build", "done", "ok"), ["review", "verify"]);
  assert.deepEqual(says("review", "working", "x"), []);
  assert.deepEqual(says("build", "working", "again"), []);
  await w.commit();
  assert.deepEqual(says("build", "done", "ok"), ["review", "verify"]);
});

test("instructions: the open stages' texts again, in every state of the run", async (t) => {
  const w = await flowing(t), texts = await runStages(w.id, w.at), now = () => w.progress("instructions");
  assert.equal(now(), `## prepare\n\n${texts.prepare}\n`);
  await w.built();
  assert.deepEqual(headings(now()), ["review", "verify"]);
  w.stage("review", "working");
  w.ask();
  assert.equal(now(), `## review\n\n${texts.review}\n\n## verify\n\n${texts.verify}\n`);
  w.progress("question-answer", "go");
  await w.reviewed(); await w.verified(); await w.file("report.md"); w.stage("deliver");
  assert.equal(now(), "No stage is open: every one is done or skipped.\n");
  w.progress("finish", "done");
  assert.equal(now(), "No stage is open: every one is done or skipped.\n");
});

test("stageWords: --result and --exception are taken out of the words", () => {
  assert.deepEqual(stageWords(["all", "good", "--result", "agents/a/x", "--result=agents/b/y", "--exception", "q1"]), { text: "all good", results: ["agents/a/x", "agents/b/y"], exception: "q1" });
  assert.deepEqual(stageWords(["a", "--", "--result", "b"]), { text: "a --result b", results: [], exception: undefined });
  assert.throws(() => stageWords(["--result"]), /--result needs a file/);
  assert.throws(() => stageWords(["--exception="]), /--exception needs a question id/);
  assert.throws(() => stageWords(["--exception", "a", "--exception", "b"]), /one --exception/);
});

test("question-answer: past a leftover lock two answers at once give the one that counts", async (t) => {
  const w = await flowing(t);
  w.ask();
  await writeFile(join(w.dir, "events.lock"), "");
  const [a, b] = await Promise.all(["yes", "no"].map((words) => questionAnswer(w.id, words, w.at)));
  const first = (await w.events()).find((e) => e.type === "answer").text;
  assert.deepEqual([a.text, b.text, a.already, b.already], [first, first, first !== "yes", first !== "no"]);
});

test("a stage's result is one line in a run with a flow", async (t) => {
  const w = await flowing(t);
  w.progress("stage", "prepare", "done", "one\ntwo\r\nthree");
  assert.equal((await w.events()).at(-1).text, "one two three");
});

test("a gate reported again waits for the answer to the question that is open, not for the review behind it", async (t) => {
  const w = await flowing(t, { gates: { specs: true } });
  w.stage("prepare"); await w.file("criteria.md");
  w.progress("gate", "specs");
  const q = w.ask(), asked = parseInt(q.slice(1), 36);
  await w.file(`answer-${q}.json`, JSON.stringify({ option: 0, text: "A", at: Date.now(), via: "button" }));
  setTimeout(() => append(w.dir, { type: "answer", asked, option: 0, text: "A", delivered: true, via: "button" }), 300);
  assert.equal(await gate(w.id, "specs", "", w.at), "specs-2");
});
