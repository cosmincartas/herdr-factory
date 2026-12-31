// node --test mods/runs/test/flow.test.mjs   The flow of a runbook: its header, and which move is accepted next.
import { test } from "node:test";
import assert from "node:assert/strict";
import { begin, judge, nextMoves, open, questionId, step } from "../helper/flow.mjs";
import { loadRunbooks, parseRunbook } from "../helper/runbooks.mjs";
import { fold } from "../helper/runs.mjs";

const HEADS = {
  feature: `stages: prepare, scope, design, build, review, verify, deliver
needs: review < build, verify < build, deliver < review + verify
optional: design
retry: build 1
evidence: scope criteria.md, build commit, review reviewer after commit, verify tester after build + check, deliver report.md + clean + current review + current verify`,
  bug: `stages: prepare, reproduce, diagnose, fix, review, verify, deliver
needs: review < fix, verify < fix, deliver < review + verify
retry: fix 1
evidence: reproduce tester, fix commit, review reviewer after commit, verify tester after fix + check, deliver report.md + clean + current review + current verify`,
  docs: `stages: prepare, research, write, review, deliver
evidence: research scout, write commit, review reviewer after commit, deliver report.md + clean + current review`,
  hunt: `stages: prepare, map, draw, explore, confirm, report
optional: confirm
retry: draw 2
evidence: map scout + charter.md, draw sparks.md, explore tester after draw, confirm tester after explore, report report.md + clean + no-commit`,
  investigate: `stages: prepare, gather, analyze, report
optional: analyze
evidence: gather agent, analyze oracle, report report.md + clean + no-commit`,
};
const GATES = { specs: { id: "specs", title: "Specs", stage: "scope", file: "criteria.md" }, plan: { id: "plan", title: "Implementation plan", stage: "design", file: "plan.md" }, fix: { id: "fix", title: "Fix path", stage: "diagnose", file: "fix.md" } };

const stagesOf = (head) => /^stages: (.*)$/m.exec(head)[1].split(", ");
const book = (head, stages = stagesOf(head)) => parseRunbook(`---\nname: x\n${head}\n---\n${stages.map((s) => `## ${s}\n\ndo ${s}\n`).join("\n")}`);

const H1 = "1a2b3c4" + "0".repeat(33), H2 = "5d6e7f8" + "0".repeat(33);
const T0 = 1_000_000_000_000, LATER = 2_000_000_000_000;
const role = (r, mtime = LATER) => ({ file: `agents/${r}-1/result.md`, role: r, mtime });
/** Facts with every piece of evidence there. */
const facts = (more = {}) => ({
  head: H1, headTime: T0 / 1000 - 100, since: 1, changed: 0, files: [], adopted: false, error: null,
  docs: { "criteria.md": { size: 9, mentions: [] }, "report.md": { size: 9, mentions: [] } },
  results: ["scout", "oracle", "worker", "reviewer", "tester"].map((r) => role(r)), ...more,
});
const report = (mentions) => ({ "report.md": { size: 9, mentions } });

test("the runbooks declare these flows", async () => {
  const all = await loadRunbooks();
  assert.deepEqual(all.map((r) => r.name).sort(), Object.keys(HEADS).sort());
  for (const r of all) assert.deepEqual([r.name, r.flow, r.stages], [r.name, book(HEADS[r.name]).flow, stagesOf(HEADS[r.name])]);
});

/** A run of one of the runbooks, its view from today's `fold` and its state from `step`. */
function run(name, gates = []) {
  const stages = stagesOf(HEADS[name]), { flow } = book(HEADS[name]), on = gates.map((g) => GATES[g]);
  const st = begin(flow, stages, on), events = [];
  let at = T0;
  const view = () => fold({ id: "r", stages, gates: on }, events);
  const add = (e) => { const event = { at: (at += 1000), ...e }; events.push(event); step(flow, st, event); return event; };
  const r = {
    flow, st, view, add,
    try: (move, f = facts()) => judge(flow, view(), st, move, f),
    move(move, f = facts()) {
      const got = r.try(move, f);
      assert.ok(got.ok, `${JSON.stringify(move)}: ${got.why}`);
      add({ ...move, ...got.extra });
      return got;
    },
    check: (more = {}) => add({ type: "check", command: ["npm", "test"], code: 0, commit: H1, output: "checks/check-1.log", ...more }),
    working: (stage, f) => r.move({ type: "stage", stage, state: "working" }, f),
    done: (stage, f, more) => r.move({ type: "stage", stage, state: "done", text: "ok", ...more }, f),
    /** Every stage before `stage`, finished. */
    upTo(stage, f) {
      r.check({ commit: (f ?? facts()).head });
      for (const s of stages.slice(0, stages.indexOf(stage))) r.done(s, f);
    },
    ask: () => questionId(add({ type: "finish", state: "needs-you", text: "?" }).at),
    answer: (id, more = {}) => add({ type: "answer", asked: parseInt(id.slice(1), 36), option: null, text: "go on", delivered: true, via: "terminal", ...more }),
    gate: (id) => r.move({ type: "gate", gate: id }),
    review: (id, answer = "approved") => add({ type: "review", review: id, gate: id.replace(/-\d+$/, ""), answer, delivered: true, via: "terminal" }),
    state: () => Object.fromEntries(stages.map((s) => [s, st.stages[s].state])),
  };
  return r;
}
const stageMove = (stage, state, more) => ({ type: "stage", stage, state, text: "ok", ...more });
const refused = (got, why, next) => {
  assert.equal(got.ok, false, "accepted");
  assert.equal(got.why, why);
  if (next) assert.deepEqual(got.next, next);
};

test("flow header: without a flow key there is none, and every default is filled in", () => {
  assert.equal(book("stages: a, b").flow, null);
  assert.deepEqual(book("stages: a, b, c\nneeds:").flow, { version: 1, needs: { a: [], b: ["a"], c: ["b"] }, optional: [], retry: {}, evidence: {} });
  const feature = book(HEADS.feature).flow;
  assert.deepEqual(feature.needs, { prepare: [], scope: ["prepare"], design: ["scope"], build: ["design"], review: ["build"], verify: ["build"], deliver: ["review", "verify"] });
  assert.deepEqual([feature.optional, feature.retry], [["design"], { build: 1 }]);
  assert.deepEqual(feature.evidence.scope, [{ kind: "file", file: "criteria.md" }]);
  assert.deepEqual(feature.evidence.review, [{ kind: "result", role: "reviewer", after: { commit: true } }]);
  assert.deepEqual(feature.evidence.verify, [{ kind: "result", role: "tester", after: { stage: "build" } }, { kind: "check" }]);
  assert.deepEqual(feature.evidence.deliver, [{ kind: "file", file: "report.md" }, { kind: "clean" }, { kind: "current", stage: "review" }, { kind: "current", stage: "verify" }]);
  assert.deepEqual(book(HEADS.investigate).flow.evidence.gather, [{ kind: "result", role: "agent" }]);
  assert.deepEqual(book(HEADS.investigate).flow.evidence.report.at(-1), { kind: "no-commit" });
  for (const name of ["bug", "docs"]) assert.equal(book(HEADS[name]).flow.version, 1);
});

test("flow header: each mistake makes the runbook unusable and says why", () => {
  const items = "a file like criteria.md, commit, no-commit, clean, check, current <stage>, or scout, oracle, worker, reviewer, tester, agent [after commit | after <stage>]";
  for (const [line, why] of [
    ["needs: b", '"needs" must be like "review < build, deliver < review + verify": "b"'],
    ["needs: b < a +", '"needs" must be like "review < build, deliver < review + verify": "b < a +"'],
    ["needs: b < z", '"needs" names "z", which isn\'t a stage'],
    ["needs: z < a", '"needs" names "z", which isn\'t a stage'],
    ["needs: b < a, b < a", '"needs" has "b" twice'],
    ["needs: c < a + a", '"needs" has "a" twice'],
    ["needs: a < b", '"needs" has a cycle: a < b < a'],
    ["needs: b < b", '"needs" has a cycle: b < b'],
    ["optional: z", '"optional" names "z", which isn\'t a stage'],
    ["optional: b, b", '"optional" has "b" twice'],
    ["optional: b,", '"optional" has an empty entry: a comma too many, or a line that goes on below'],
    ["retry: b", '"retry" must be like "build 1", with a number from 0 to 9: "b"'],
    ["retry: b 10", '"retry" must be like "build 1", with a number from 0 to 9: "b 10"'],
    ["retry: z 1", '"retry" names "z", which isn\'t a stage'],
    ["retry: b 1, b 2", '"retry" has "b" twice'],
    ["evidence: b", '"evidence" must be like "verify tester after build + check": "b"'],
    ["evidence: b commit +", '"evidence" must be like "verify tester after build + check": "b commit +"'],
    ["evidence: z commit", '"evidence" names "z", which isn\'t a stage'],
    ["evidence: b commit, b clean", '"evidence" has "b" twice'],
    ["evidence: b comit", `"evidence": "comit" isn't evidence: ${items}`],
    ["evidence: b boss after commit", `"evidence": "boss after commit" isn't evidence: ${items}`],
    ["evidence: b current z", '"evidence" names "z", which isn\'t a stage'],
    ["evidence: c tester after z", '"evidence" names "z", which isn\'t a stage'],
    ["evidence: b tester after c", '"evidence": b can\'t use "after c": b doesn\'t need c'],
    ["evidence: b current b", '"evidence": b can\'t use "current b": b doesn\'t need b'],
    ["needs: b < a\nneeds: c < b", '"needs" is in the header twice'],
    ["Retry: b 1", '"Retry" must be written "retry"'],
    ["retry b 1", 'the header line "retry b 1" has no colon (a key and its value are one line)'],
    ["evidence: b commit\n  + clean", 'the header line "+ clean" has no colon (a key and its value are one line)'],
  ]) assert.throws(() => book(`stages: a, b, c\n${line}`, ["a", "b", "c"]), { message: why }, line);
  assert.equal(book("stages: a\na stray line").flow, null); // without a flow the header is read as before
});

test("flow: a first move out of order is refused (criterion 1)", () => {
  const r = run("feature");
  refused(r.try(stageMove("deliver", "done")), "deliver needs review and verify: both are waiting", ["prepare working"]);
  refused(r.try(stageMove("build", "working")), "build needs design: it is waiting");
  assert.deepEqual(open(r.flow, r.st), { working: [], startable: ["prepare"] });
  assert.deepEqual(nextMoves(r.flow, r.view(), r.st), ["prepare working"]);
});

test("flow: verify starts while review works, deliver only after both (criterion 2)", () => {
  const r = run("feature");
  r.upTo("review");
  r.working("review");
  r.working("verify");
  refused(r.try(stageMove("deliver", "working")), "deliver needs review and verify: both are working", ["review done", "verify done"]);
  r.done("review");
  refused(r.try(stageMove("deliver", "working")), "deliver needs verify: it is working");
  r.done("verify");
  assert.deepEqual(open(r.flow, r.st), { working: [], startable: ["deliver"] });
});

test("flow: going back to build takes back what builds on it (criterion 3)", () => {
  const r = run("feature");
  r.upTo("verify");
  r.working("verify");
  r.move(stageMove("verify", "failed"));
  r.working("build");
  assert.deepEqual(r.state(), { prepare: "done", scope: "done", design: "done", build: "working", review: "waiting", verify: "waiting", deliver: "waiting" });
  r.done("build");
  refused(r.try(stageMove("deliver", "done")), "deliver needs review and verify: both are waiting", ["review working", "verify working"]);
});

test("flow: finish done names the stages that aren't done (criterion 4)", () => {
  const r = run("feature");
  r.upTo("review");
  r.working("review");
  refused(r.try({ type: "finish", state: "done" }), "finish done needs every stage done or skipped: review is working, verify is waiting, deliver is waiting", ["review done", "verify working"]);
  r.done("review");
  r.done("verify");
  r.done("deliver");
  r.move({ type: "finish", state: "done" });
  assert.ok(r.try({ type: "finish", state: "failed" }).ok);
  assert.deepEqual(nextMoves(r.flow, r.view(), r.st), ["finish done"]);
});

test("flow: the retry limit, and an exception that pays for one move (criterion 5)", () => {
  const r = run("bug");
  r.upTo("review");
  r.working("fix");
  r.done("fix");
  const over = "fix can't start again: it went back 1 time, and this runbook allows 1";
  refused(r.try(stageMove("fix", "working")), over, ['finish needs-you "<your question>"; with the answer recorded, stage fix working --exception <question id>', "review working", "verify working"]);
  const id = r.ask();
  refused(r.try(stageMove("fix", "working", { exception: id })), `No stage moves while question ${id} has no answer`, ["wait for the person, then question-answer '<their words>'"]);
  r.answer(id);
  refused(r.try(stageMove("fix", "working", { exception: "qnone" })), `${over}. The exception qnone doesn't count: there is no recorded answer to it`);
  const got = r.move(stageMove("fix", "working", { exception: id }));
  assert.deepEqual([got.used, got.extra], [id, { exception: id, answer: "go on" }]);
  r.done("fix");
  refused(r.try(stageMove("fix", "working", { exception: id })), `fix can't start again: it went back 2 times, and this runbook allows 1. The exception ${id} doesn't count: its answer was used for fix already`);
  const next = r.ask();
  r.answer(next);
  const third = r.ask();
  r.answer(third);
  refused(r.try(stageMove("fix", "working", { exception: next })), `fix can't start again: it went back 2 times, and this runbook allows 1. The exception ${next} doesn't count: only the answer to the last question, ${third}, can be named`);
  // A move that is accepted anyway leaves the answer unused.
  assert.equal(r.move(stageMove("review", "working", { exception: third })).used, null);
  assert.equal(r.st.used.has(third), false);
});

test("flow: a return after a reopened earlier stage or after finish done doesn't count (criterion 5)", () => {
  const r = run("bug");
  r.upTo("review");
  r.working("fix");
  r.done("fix");
  r.working("diagnose"); // takes fix back to waiting
  r.done("diagnose");
  r.working("fix");
  assert.equal(r.st.returns.fix, 1);
  r.done("fix");
  for (const s of ["review", "verify", "deliver"]) r.done(s);
  r.move({ type: "finish", state: "done" });
  r.working("fix");
  r.done("fix");
  r.working("fix"); // one more is allowed
  r.done("fix");
  assert.equal(r.try(stageMove("fix", "working")).ok, false);
});

/** Each line of the evidence table: the stage, facts with the evidence, facts without it and what is said. */
const committed = new Date(T0 - 100_000).toTimeString().slice(0, 8);
const afterCommit = `a reviewer's result written after the last commit 1a2b3c4 (${committed})`;
for (const [name, stage, without, why, moreThere] of [
  ["feature", "scope", { docs: {} }, "scope needs criteria.md: it isn't in the run folder, or is empty"],
  ["feature", "build", { since: 0 }, "build needs a commit: there is no commit since the base"],
  ["feature", "review", { results: [role("scout")] }, `review needs ${afterCommit}: agents/scout-1/result.md is a scout's`],
  ["feature", "review", { results: [role("reviewer", T0 - 100_000 + 500)] }, `review needs ${afterCommit}: agents/reviewer-1/result.md is from ${committed}`],
  ["feature", "review", { results: [{ file: "x.md", error: "x.md isn't a file under agents/<name>/ of this run" }] }, `review needs ${afterCommit}: x.md isn't a file under agents/<name>/ of this run`],
  ["feature", "verify", { results: [] }, null],
  ["feature", "deliver", { docs: {} }, "deliver needs report.md: it isn't in the run folder, or is empty"],
  ["feature", "deliver", { changed: 7, files: ["a", "b", "c", "d", "e"] }, "deliver needs a clean worktree: 7 files are uncommitted (a, b, c, d, e and 2 more)"],
  ["feature", "deliver", { head: H2 }, "deliver needs review and verify: review was for 1a2b3c4, the last commit is 5d6e7f8; verify was for 1a2b3c4, the last commit is 5d6e7f8"],
  ["bug", "reproduce", { results: [] }, "reproduce needs a tester's result: none is named"],
  ["bug", "fix", { since: 0 }, "fix needs a commit: there is no commit since the base"],
  ["bug", "review", { results: [] }, `review needs ${afterCommit}: none is named`],
  ["bug", "verify", { results: [] }, null],
  ["bug", "deliver", { head: H2 }, null],
  ["docs", "research", { results: [role("worker")] }, "research needs a scout's result: agents/worker-1/result.md is a worker's"],
  ["docs", "write", { since: 0 }, "write needs a commit: there is no commit since the base"],
  ["docs", "review", { results: [] }, `review needs ${afterCommit}: none is named`],
  ["docs", "deliver", { changed: 1, files: ["a"] }, "deliver needs a clean worktree: 1 file is uncommitted (a)"],
  ["investigate", "gather", { results: [] }, "gather needs an agent's result: none is named"],
  ["investigate", "analyze", { results: [role("scout")] }, "analyze needs an oracle's result: agents/scout-1/result.md is a scout's"],
  ["investigate", "report", { since: 2 }, "report needs no commits since the base: there are 2 commits since the base", { since: 0 }],
]) test(`flow evidence: ${name} ${stage} without ${JSON.stringify(without).slice(0, 60)} (criterion 6)`, () => {
  const r = run(name), there = name === "investigate" ? { since: 0 } : {};
  r.upTo(stage, facts(there));
  const got = r.try(stageMove(stage, "done"), facts({ ...there, ...without }));
  assert.equal(got.ok, false, "accepted");
  if (why) assert.equal(got.why, why);
  const ok = r.try(stageMove(stage, "done"), facts({ ...there, ...moreThere }));
  assert.ok(ok.ok, ok.why);
  assert.equal(ok.extra.commit, H1);
  // "agent" records each result it was given.
  assert.deepEqual([...new Set(ok.extra.evidence.map((e) => e.kind))], [...new Set(r.flow.evidence[stage].map((i) => i.kind))]);
});

test("flow evidence: what is recorded, and what is said for several gaps", () => {
  const r = run("feature");
  r.upTo("verify");
  refused(r.try(stageMove("verify", "done"), facts({ head: H2, results: [] })),
    `verify needs a tester's result written after build was done (${new Date(r.st.stages.build.doneAt).toTimeString().slice(0, 8)}) and a passed check at the last commit 5d6e7f8: none is named; none has run there; the last one that passed was at 1a2b3c4`,
    ["verify done --result agents/<name>/<file>", "run check <command> in the run folder again after a fix, then verify done; or finish needs-you"]);
  // A tester's result from before build was done doesn't count.
  refused(r.try(stageMove("verify", "done"), facts({ results: [role("tester", T0)] })),
    `verify needs a tester's result written after build was done (${new Date(r.st.stages.build.doneAt).toTimeString().slice(0, 8)}): agents/tester-1/result.md is from ${new Date(T0).toTimeString().slice(0, 8)}`);
  const got = r.done("verify");
  assert.deepEqual(got.extra.evidence, [{ kind: "result", role: "tester", file: "agents/tester-1/result.md", mtime: LATER }, { kind: "check", command: ["npm", "test"], at: r.st.checks[0].at, output: "checks/check-1.log" }]);
});

test("flow evidence: the newest run of a command at the last commit decides for check", () => {
  const r = run("bug");
  r.upTo("verify");
  const verify = () => r.try(stageMove("verify", "done"), facts({ head: H2 }));
  const why = (said) => `verify needs a passed check at the last commit 5d6e7f8: ${said}`;
  r.check({ commit: H2 });
  r.check({ commit: H2, code: 1 });
  refused(verify(), why('"npm test" failed there (exit 1, checks/check-1.log)'));
  r.check({ commit: H2, signal: "SIGINT", code: null });
  refused(verify(), why('"npm test" was ended there by SIGINT (checks/check-1.log)'));
  r.check({ commit: H2, moved: true });
  refused(verify(), why('"npm test" doesn\'t count, as the commit or the files changed while it ran'));
  r.check({ commit: H2 });
  r.check({ commit: H2, command: ["npm", "run", "lnt"], code: 1 });
  const got = verify();
  assert.ok(got.ok);
  assert.deepEqual(got.notes, ['Not needed, but look: "npm run lnt" failed there (exit 1, checks/check-1.log).']);
});

test("flow evidence: a commit after review leaves it done and stops deliver (criterion 7)", () => {
  const r = run("feature");
  r.upTo("deliver");
  r.working("verify");
  r.check({ commit: H2 });
  r.done("verify", facts({ head: H2 }));
  assert.equal(r.st.stages.review.state, "done");
  refused(r.try(stageMove("deliver", "done"), facts({ head: H2 })), "deliver needs review: it was for 1a2b3c4, the last commit is 5d6e7f8", ["review working"]);
  r.working("review");
  r.done("review", facts({ head: H2 }));
  refused(r.try(stageMove("deliver", "done"), facts()), "deliver needs review and verify: review was for 5d6e7f8, the last commit is 1a2b3c4; verify was for 5d6e7f8, the last commit is 1a2b3c4");
  r.done("deliver", facts({ head: H2 }));
});

test("flow evidence: a handed-over space names its uncommitted files and isn't stopped by them", () => {
  const r = run("docs");
  r.upTo("deliver");
  const got = r.done("deliver", facts({ adopted: true, changed: 2, files: ["a", "b"] }));
  assert.deepEqual(got.extra.evidence[1], { kind: "clean", changed: 2, files: ["a", "b"] });
  assert.deepEqual(got.notes, ["Uncommitted in this handed-over space, left as it is: a, b."]);
});

test("flow: only working moves a finished stage, skipped needs optional, done needs a text", () => {
  const r = run("feature");
  refused(r.try({ type: "stage", stage: "prepare", state: "done", text: "  " }), "prepare done needs its result in one line");
  r.done("prepare");
  for (const state of ["done", "skipped", "failed"]) refused(r.try(stageMove("prepare", state)), "prepare is done already: only working moves a finished stage", ["prepare working", "scope working"]);
  refused(r.try(stageMove("scope", "skipped")), "scope can't be skipped: this runbook doesn't make it optional");
  r.done("scope");
  r.move(stageMove("design", "skipped"));
  refused(r.try(stageMove("design", "done")), "design is skipped already: only working moves a finished stage");
  r.working("design"); // a skipped stage that starts is reopened
  r.working("design");
  refused(r.try(stageMove("build", "working")), "build needs design: it is working", ["design done"]);
  refused(r.try(stageMove("design", "done"), facts({ error: "The worktree /w can't be read: no" })), "The worktree /w can't be read: no");
});

test("flow gates: nothing builds on a gated stage before the approval (criterion 9)", () => {
  for (const [name, gate, stage, later] of [["feature", "specs", "scope", ["design", "build"]], ["feature", "plan", "design", ["build", "review"]], ["bug", "fix", "diagnose", ["fix", "verify"]]]) {
    const r = run(name, [gate]), title = GATES[gate].title;
    r.upTo(stage);
    const held = () => { for (const s of later) assert.equal(r.try(stageMove(s, "working")).ok, false, s); };
    refused(r.try(stageMove(stage, "done")), `${stage} needs the approval of ${title}: it hasn't been reported`, [`gate ${gate}`]);
    refused(r.try(stageMove(stage, "skipped")), `${stage} can't be skipped: it has the approval gate ${title}`);
    refused(r.try(stageMove(stage, "skipped", { exception: "q1" })), `${stage} can't be skipped: it has the approval gate ${title}`);
    r.gate(gate);
    refused(r.try(stageMove(stage, "done")), `No stage moves while ${gate}-1 waits for approval`, [`wait for the person, then gate-answer ${gate} approved|comment '<their words>'`]);
    assert.equal(r.try({ type: "finish", state: "done" }).ok, false);
    r.gate(gate); // the gate itself may be reported again
    held();
    r.review(`${gate}-2`, "comment");
    held();
    refused(r.try(stageMove(stage, "done")), `${stage} needs the approval of ${title}: ${gate}-2 has a comment`, [`${stage} working, then gate ${gate}`]);
    r.working(stage);
    r.gate(gate);
    r.review(`${gate}-3`);
    held();
    r.done(stage);
    r.working(later[0]);
  }
});

test("flow gates: an earlier gate reported again sets its stage back and those after it waiting (criterion 9)", () => {
  const r = run("feature", ["specs", "plan"]);
  r.done("prepare");
  refused(r.try({ type: "gate", gate: "plan" }), "gate plan needs scope: it is waiting", ["scope working"]);
  r.gate("specs");
  r.review("specs-1");
  r.done("scope");
  r.gate("plan");
  r.review("plan-1");
  r.done("design");
  r.working("build");
  r.gate("specs");
  assert.deepEqual(r.state(), { prepare: "done", scope: "working", design: "waiting", build: "waiting", review: "waiting", verify: "waiting", deliver: "waiting" });
  assert.equal(r.st.returns.scope, 0);
  refused(r.try({ type: "gate", gate: "plan" }), "No other gate is reported while specs-2 waits for approval");
});

test("flow: an unanswered question holds every stage and gate, also after finish failed (criterion 10)", () => {
  const r = run("feature", ["specs"]);
  r.done("prepare");
  const id = r.ask();
  refused(r.try(stageMove("scope", "working")), `No stage moves while question ${id} has no answer`, ["wait for the person, then question-answer '<their words>'"]);
  refused(r.try({ type: "gate", gate: "specs" }), `No gate is reported while question ${id} has no answer`);
  refused(r.try({ type: "finish", state: "done" }), `The run can't finish done while question ${id} has no answer`);
  r.add({ type: "finish", state: "failed" });
  assert.equal(r.try(stageMove("scope", "working")).ok, false);
  r.answer(id, { via: "button", option: "yes", text: "yes" });
  assert.ok(r.try(stageMove("scope", "working")).ok);
  r.add({ type: "stop" });
  refused(r.try(stageMove("scope", "working")), "The run is stopped", []);
});

test("flow answers: the first sure one counts, and the terminal's replaces an unsure button one", () => {
  const r = run("docs"), id = r.ask();
  r.answer(id, { via: "button", delivered: false, text: "button" });
  r.answer(id, { text: "terminal" });
  r.answer(id, { via: "button", text: "late" });
  assert.equal(r.st.answers.get(id).text, "terminal");
});

test("flow: an exception passes missing evidence and report.md has to name it (criterion 15)", () => {
  const r = run("feature");
  r.upTo("verify");
  const id = r.ask();
  r.answer(id, { text: "Go on without tests" });
  const got = r.done("verify", facts({ results: [], head: H2 }), { exception: id });
  assert.deepEqual([got.used, got.extra.exception, got.extra.answer, got.extra.commit], [id, id, "Go on without tests", H2]);
  assert.deepEqual(got.extra.evidence.map((e) => [e.kind, typeof e.missing]), [["result", "string"], ["check", "string"]]);
  assert.match(got.notes.join(" "), new RegExp(`^Missing: a tester's result .* and a passed check .*\\. Name ${id} in report\\.md: deliver needs it\\.$`));
  r.working("review");
  r.done("review", facts({ head: H2 }));
  refused(r.try(stageMove("deliver", "done"), facts({ head: H2 })), `deliver needs report.md to name the exception ${id}`, [`write it into report.md, then deliver done`]);
  r.done("deliver", facts({ head: H2, docs: report([id]) }));
});

test("flow: an exception on deliver itself must be in report.md already", () => {
  const r = run("docs");
  r.upTo("deliver");
  const id = r.ask();
  r.answer(id);
  const dirty = { changed: 1, files: ["a"] };
  refused(r.try(stageMove("deliver", "done", { exception: id }), facts(dirty)), `deliver needs report.md to name the exception ${id}`);
  assert.equal(r.done("deliver", facts({ ...dirty, docs: report([id]) }), { exception: id }).used, id);
});

test("flow gates: a finish after a gate report doesn't drop the unanswered review", () => {
  for (const state of ["needs-you", "failed"]) {
    const r = run("feature", ["specs"]);
    r.done("prepare");
    r.gate("specs");
    r.add({ type: "finish", state, text: "?" });
    if (state === "needs-you") {
      // The open question is answered first.
      refused(r.try({ type: "gate", gate: "specs" }), `No gate is reported while question ${r.st.question.id} has no answer`);
      r.answer(r.st.question.id);
    }
    refused(r.try(stageMove("scope", "working")), "No stage moves while specs-1 has no answer: report that gate again", ["gate specs"]);
    assert.equal(r.try({ type: "finish", state: "done" }).ok, false);
    assert.deepEqual(nextMoves(r.flow, r.view(), r.st), ["gate specs"]);
    r.gate("specs"); // replaces it
    refused(r.try(stageMove("scope", "working")), "No stage moves while specs-2 waits for approval");
    r.review("specs-2");
    r.done("scope");
  }
});

test("flow: after finish done a stage taken back to waiting counts its next return (criterion 5)", () => {
  const r = run("feature");
  r.upTo("deliver");
  r.done("deliver");
  r.move({ type: "finish", state: "done" });
  r.working("design"); // takes build back to waiting
  r.move(stageMove("design", "skipped"));
  r.working("build");
  r.done("build");
  r.working("build"); // the one return
  r.done("build");
  assert.equal(r.try(stageMove("build", "working")).ok, false);
});

test("flow header: a misspelled key makes the runbook unusable", () => {
  const read = (line) => () => book(`stages: a, b\n${line}`, ["a", "b"]);
  // Without a flow: one letter off a flow key, so that a runbook with other keys stays usable.
  for (const key of ["evidnce", "retrry", "optionol", "nedes", "Evidnce", "evedince"]) assert.throws(read(`${key}: b commit`), new RegExp(`"${key}" isn't a key of the header`), key);
  assert.equal(read("owner: me\nnotes: x")().flow, null);
  // With one: any key that isn't a header's.
  for (const key of ["evidnce", "owner", "Title"]) assert.throws(read(`retry: b 1\n${key}: b commit`), new RegExp(`"${key}" isn't a key of the header`), key);
  assert.ok(read("retry: b 1\ntitle: T\ndescription: d\nmatch: m\nbranch: fix\ndefault: true")().flow);
});
